<?php
/**
 * ተክሉ ምግብ ቤት (Teklu Restaurant Management)
 * የሽያጭ እና POS አስተዳደር API (Sales & POS API)
 */

declare(strict_types=1);

require_once __DIR__ . '/../config/db.php';
require_once __DIR__ . '/../helpers/response.php';
require_once __DIR__ . '/../helpers/auth.php';
require_once __DIR__ . '/../helpers/accounting.php';
require_once __DIR__ . '/../helpers/audit.php';
require_once __DIR__ . '/../helpers/cards.php';

$user = get_authenticated_user();
$pdo = get_db_connection();
$action = $_GET['action'] ?? 'list';


// 2. አዲስ ሽያጭ መመዝገብ (Process POS Sale)
if ($action === 'create') {
    $data = get_request_data();
    $uuid = $data['uuid'] ?? ('sal-' . bin2hex(random_bytes(8)));
    $customer_id = !empty($data['customer_id']) ? (int)$data['customer_id'] : null;
    // የሽያጭ ቀን ሁልጊዜ የሰርቨር ሰዓት ነው — የደንበኛ sale_date ቢታመን የተዘጋ
    // ቀንን በማለፍ የድሮ ቀን ሂሳብ መቀየር ይቻላል (SEC-5)።
    $sale_date = date('Y-m-d H:i:s');
    $discount = max(0.0, round((float)($data['discount'] ?? 0.0), 2));
    $items = $data['items'] ?? [];
    $payments = $data['payments'] ?? []; // [{'account_id': 1, 'amount': 250}, ...]
    $payment_method = $data['payment_method'] ?? 'cash';

    if (empty($items) || !is_array($items)) {
        send_error('ቢያንስ አንድ የሚሸጥ ዕቃ ያስገቡ');
    }

    // የንዑስ ድምር እና የምርቶች ዝርዝር ማዘጋጀት
    $prodIds = array_map(fn($it) => (int)$it['product_id'], $items);
    $placeholders = implode(',', array_fill(0, count($prodIds), '?'));
    $stmtProd = $pdo->prepare("
        SELECT id, name_am, name_en, unit, selling_price, purchase_cost, production_cost
        FROM products WHERE id IN ($placeholders)
    ");
    $stmtProd->execute($prodIds);
    $dbProducts = [];
    foreach ($stmtProd->fetchAll() as $dp) {
        $dbProducts[$dp['id']] = $dp;
    }

    // -------------------------------------------------------------
    // ወሳኝ እርምጃ 1፡ በቂ የግብዓት ወይም የምርት ክምችት መኖሩን ማረጋገጥ!
    // (Prevent sales if there is insufficient ingredient stock)
    // -------------------------------------------------------------
    $subtotal = 0.0;
    $prepared_items = [];

    // በአንድ ጊዜ በቅርጫቱ ውስጥ አንድ ግብዓት በበርካታ ምግቦች ሊጠየቅ ስለሚችል
    // የክምችት ካርታው ($stockAvail) እቅዱ ሲዘጋጅ እየቀነሰ ይሄዳል (resolve_stock_deduction)

    // ሬሲፒዎችን ማምጣት
    $stmtAllRecipes = $pdo->query("
        SELECT r.*, ing.name_am as ing_name_am, ing.name_en as ing_name_en, ing.unit as ing_unit, ing.purchase_cost
        FROM recipes r
        JOIN products ing ON r.ingredient_product_id = ing.id
    ");
    $recipesByParent = [];
    foreach ($stmtAllRecipes->fetchAll() as $rc) {
        $recipesByParent[$rc['parent_product_id']][] = $rc;
    }

    // የክምችት ካርታ + የወጪ ካርታ (አንድ ጊዜ ብቻ — resolver እነዚህን ይጠቀማል)
    $stockAvail = load_stock_availability_map($pdo);
    $costMap = [];
    $nameMap = [];
    $stmtCost = $pdo->query("SELECT id, name_am, name_en, unit, purchase_cost FROM products");
    foreach ($stmtCost->fetchAll() as $cp) {
        $costMap[(int)$cp['id']] = (float)$cp['purchase_cost'];
        $nameMap[(int)$cp['id']] = $cp;
    }
    $allShortages = []; // [pid => ['required'=>x, 'available'=>y]]

    foreach ($items as $it) {
        $pid = (int)$it['product_id'];
        $qty = (float)($it['quantity'] ?? 0);
        if ($qty <= 0 || !isset($dbProducts[$pid])) {
            send_error('የተመረጠው ምርት ወይም መጠን ትክክል አይደለም');
        }

        $prodInfo = $dbProducts[$pid];
        $u_price = (float)$prodInfo['selling_price']; // ዋጋ ሁልጊዜ ከሰርቨር ዳታቤዝ ነው (ከደንበኛው መሳሪያ አይታመንም)
        $item_total = round($qty * $u_price, 2);
        $subtotal += $item_total;

        // የክምችት ቅነሳ እቅድ: የራሱ ክምችት በመጀመሪያ፣ ቀሪው በግብዓቶች፣
        // ግብዓቱ ክምችት ካልበቃው ወደ ንዑስ-ሬሲፒው (ለምሳሌ እንጀራ 0 -> ጤፍ)
        $resolved = resolve_stock_deduction($recipesByParent, $costMap, $stockAvail, $pid, $qty);
        $calculatedCost = $qty > 0 ? round($resolved['cost'] / $qty, 2) : 0.0;
        foreach ($resolved['shortages'] as $sPid => $sInfo) {
            if (!isset($allShortages[$sPid])) {
                $allShortages[$sPid] = $sInfo;
            } else {
                $allShortages[$sPid]['required'] = round($allShortages[$sPid]['required'] + $sInfo['required'], 3);
            }
        }

        $prepared_items[] = [
            'product_id'     => $pid,
            'quantity'       => $qty,
            'unit_price'     => $u_price,
            'total_price'    => $item_total,
            'unit_cost'      => $calculatedCost,
            'deduction_plan' => $resolved['plan']
        ];
    }

    // በቂ ክምችት መኖሩን ማረጋገጥ (እቅዱ ካልተሟላ ሽያጩ ይቋረጣል)
    foreach ($allShortages as $sPid => $sInfo) {
        $nm = $nameMap[$sPid] ?? ['name_am' => '', 'name_en' => '', 'unit' => ''];
        send_error(sprintf(
            'በቂ ክምችት የለም! %s (%s) የሚያስፈልገው: %s %s፣ በአሁን ሰዓት ያለው: %s %s ብቻ ነው።',
            $nm['name_am'],
            $nm['name_en'],
            $sInfo['required'],
            $nm['unit'],
            $sInfo['available'],
            $nm['unit']
        ));
    }

    if ($discount > $subtotal + 0.005) {
        send_error('ቅናሹ ከንዑስ ድምር መብለጥ የለበትም');
    }
    $subtotal = round($subtotal, 2);
    $grand_total = max(0.0, round($subtotal - $discount, 2));

    // የተከፈለ ድምር
    $total_paid = 0.0;
    foreach ($payments as $pay) {
        $p_amt = (float)($pay['amount'] ?? 0);
        if ($p_amt > 0) {
            $total_paid += $p_amt;
        }
    }

    // ክፍያ መከፋፈል: በብዙ ካርድ (ወይም ካርድ + ጥሬ/ባንክ) — card_payments: [{card_id, card_pin, amount}]
    $cardParts = [];
    $rawParts = $data['card_payments'] ?? [];
    if (is_array($rawParts) && count($rawParts) > 0) {
        $seenCards = [];
        $cardSum = 0.0;
        foreach ($rawParts as $part) {
            $pcId = (int)($part['card_id'] ?? 0);
            $pcPin = trim((string)($part['card_pin'] ?? ''));
            $pcAmt = round((float)($part['amount'] ?? 0), 2);
            if ($pcId <= 0 || $pcPin === '' || $pcAmt <= 0) {
                send_error('እያንዳንዱ ካርድ፣ PIN እና መጠን ያስፈልገዋል');
            }
            if (isset($seenCards[$pcId])) {
                send_error('አንድ ካርድ በአንድ ሽያጭ ከአንድ ጊዜ በላይ መመረጥ የለበትም');
            }
            $seenCards[$pcId] = true;
            $cardSum += $pcAmt;
            $cardParts[] = ['card_id' => $pcId, 'pin' => $pcPin, 'amount' => $pcAmt, 'qr_token' => trim((string)($part['card_qr_token'] ?? ''))];
        }
        if (abs(($cardSum + $total_paid) - $grand_total) > 0.005) {
            send_error('የካርድ እና የጥሬ/ባንክ ክፍያዎች ድምር ከጠቅላላ ድምር ጋር እኩል መሆን አለበት');
        }
        // አንድ ካርድ ብቻ ሙሉውን ከከፈለ ነባሩ prepaid_card ፍሰት፤ ካልሆነ 'split'
        $payment_method = (count($cardParts) === 1 && $total_paid <= 0.005) ? 'prepaid_card' : 'split';
        if ($payment_method === 'prepaid_card') {
            $data['card_id'] = $cardParts[0]['card_id'];
            $data['card_pin'] = $cardParts[0]['pin'];
            $cardParts = [];
        }
    }

    if ($payment_method !== 'prepaid_card' && empty($cardParts) && $total_paid > $grand_total + 0.005) {
        send_error('የተከፈለው ገንዘብ ከጠቅላላ ድምር መብለጥ የለበትም');
    }
    if ($payment_method !== 'prepaid_card' && empty($cardParts) && $total_paid < $grand_total - 0.005) {
        send_error('ሙሉ ክፍያ ያስፈልጋል ወይም የቅድመ-ክፍያ ካርድ ይጠቀሙ');
    }
    $payment_status = 'paid';
    $unpaid_balance = max(0.0, $grand_total - $total_paid);

    $prepaidCard = null;
    $cardId = !empty($data['card_id']) ? (int)$data['card_id'] : 0;
    $cardPin = trim((string)($data['card_pin'] ?? ''));

    // የካርድ ክፍያ ዝርዝር አንድ ላይ: አንድ ካርድ (prepaid) ወይም የተከፋፈለ (split)
    $cardChecks = []; // [{card_id, pin, amount, qr_token}]
    if ($payment_method === 'prepaid_card') {
        if ($cardId <= 0 || $cardPin === '') {
            send_error('በቅድመ-ክፍያ ካርድ ለመክፈል ካርድ እና PIN ያስገቡ');
        }
        $cardChecks[] = ['card_id' => $cardId, 'pin' => $cardPin, 'amount' => $grand_total, 'qr_token' => trim((string)($data['card_qr_token'] ?? ''))];
    }
    foreach ($cardParts as $part) {
        $cardChecks[] = $part;
    }
    foreach ($cardChecks as &$cc) {
        $stmtC = $pdo->prepare("SELECT * FROM customer_cards WHERE id = :id LIMIT 1");
        $stmtC->execute([':id' => $cc['card_id']]);
        $cc['card'] = $stmtC->fetch();
        if (!$cc['card']) {
            send_error('የደንበኛ ካርድ አልተገኘም', 404);
        }
    }
    unset($cc);

    // አይደምፖተንሲ መጀመሪያ: ቀድሞ የተመዘገበ ሽያጭ ድግግሞሽ (retry) የተዘጋ ቀን
    // ቢሆንም መልሱን ያገኛል፤ ግን PIN (እና split ከሆነ QR token) መረጋገጥ አለበት —
    // የተሳሳተ PIN እንደ አዲስ ሙከራ ይቆጠራል (PIN oracle እንዳይሆን, SEC-6/7)።
    // ትክክለኛ retry ተመሳሳይ PIN ስለሚልክ ምንም አይቆጠርበትም።
    $stmtCheck = $pdo->prepare("SELECT id, receipt_number, grand_total FROM sales WHERE uuid = :uuid");
    $stmtCheck->execute([':uuid' => $uuid]);
    if ($existing = $stmtCheck->fetch()) {
        $fpOk = abs((float)$existing['grand_total'] - $grand_total) <= 0.005;
        if ($fpOk && !empty($cardChecks)) {
            $stmtTx = $pdo->prepare("SELECT card_id, amount FROM card_transactions WHERE sale_id = :sid AND tx_type = 'purchase'");
            $stmtTx->execute([':sid' => $existing['id']]);
            $stored = [];
            foreach ($stmtTx->fetchAll() as $tx) $stored[(int)$tx['card_id']] = (float)$tx['amount'];
            if (count($stored) !== count($cardChecks)) $fpOk = false;
            foreach ($cardChecks as $cc) {
                if (!isset($stored[$cc['card_id']]) || abs($stored[$cc['card_id']] - $cc['amount']) > 0.005) $fpOk = false;
            }
        }
        if (!$fpOk) {
            send_error('ይህ የሽያጭ መለያ (uuid) ለሌላ ሽያጭ ተጠቅሟል', 409);
        }
        $wrong = [];
        foreach ($cardChecks as $cc) {
            if (!empty($cardParts) && !hash_equals((string)$cc['card']['qr_token'], (string)$cc['qr_token'])) {
                send_error('ካርዱን እንደገና ይቃኙ (QR token አልተረጋገጠም)', 403);
            }
            if (!verify_card_pin_only($cc['card'], $cc['pin'])) $wrong[] = $cc;
        }
        foreach ($wrong as $cc) {
            record_failed_pin_attempt($pdo, $cc['card'], $user['id']);
        }
        if (!empty($wrong)) {
            send_error('የተሳሳተ PIN', 422);
        }
        send_success('ይህ ሽያጭ ቀድሞ ተመዝግቧል (Idempotent)', [
            'sale_id'        => $existing['id'],
            'receipt_number' => $existing['receipt_number'],
            'uuid'           => $uuid
        ]);
    }

    // አዲስ ሽያጭ: የተዘጋ ቀን ፍተሻ (የሰርቨር ቀን) ከPIN መቁጠር በፊት
    assert_day_not_closed($pdo, $sale_date);

    if (!empty($cardChecks)) {
        // split: እያንዳንዱ ካርድ በQR መቃኘት አለበት (token ማረጋገጫ)
        if (!empty($cardParts)) {
            foreach ($cardChecks as $cc) {
                if (!hash_equals((string)$cc['card']['qr_token'], (string)$cc['qr_token'])) {
                    send_error('ካርድ ' . $cc['card']['card_number'] . ': እባክዎ ካርዱን ይቃኙ (QR token አልተረጋገጠም)', 403);
                }
            }
        }
        // ሁሉንም PIN መጀመሪያ verify-only፤ አንዱ ከተሳሳተ የተሳሳተው ብቻ ይቆጠራል፣
        // ትክክለኞቹ counter አይነካም፣ ምንም ገንዘብ አይቀነስም።
        $wrong = [];
        foreach ($cardChecks as $cc) {
            if ($cc['card']['status'] !== 'active') {
                send_error('ካርድ ' . $cc['card']['card_number'] . ' ታግዷል ወይም አይሰራም', 403);
            }
            if (!verify_card_pin_only($cc['card'], $cc['pin'])) $wrong[] = $cc;
        }
        if (!empty($wrong)) {
            $last = null;
            foreach ($wrong as $cc) {
                $last = record_failed_pin_attempt($pdo, $cc['card'], $user['id']);
            }
            send_error('ካርድ ' . $wrong[0]['card']['card_number'] . ': ' . ($last['error'] ?? 'የተሳሳተ PIN'), !empty($last['blocked']) ? 403 : 422);
        }
        // ሁሉም ትክክል: counter reset + offline hash upgrade
        foreach ($cardChecks as $cc) {
            verify_card_pin_and_track($pdo, $cc['card'], $cc['pin'], $user['id']);
        }
    }

    $splitCards = [];
    if ($payment_method === 'prepaid_card') {
        $prepaidCard = $cardChecks[0]['card'];
        $customer_id = (int)$prepaidCard['customer_id'];
        $payment_status = 'paid';
        $unpaid_balance = 0.0;
        $total_paid = $grand_total;
        $payments = []; // ገንዘቡ አስቀድሞ በTop-up ጊዜ ወደ ፋይናንስ አካውንት ገብቷል
    } elseif (!empty($cardParts)) {
        foreach ($cardChecks as $cc) {
            $splitCards[] = ['card' => $cc['card'], 'amount' => $cc['amount']];
        }
        usort($splitCards, fn($a, $b) => (int)$a['card']['id'] <=> (int)$b['card']['id']);
        $customer_id = (int)$splitCards[0]['card']['customer_id'];
    }

    $receipt_number = 'REC-' . date('Ymd') . '-' . strtoupper(substr(bin2hex(random_bytes(3)), 0, 5));
    $company_loc_id = 1; // ማዕከላዊ የድርጅት ክምችት

    $pdo->beginTransaction();
    try {
        // 1. የሽያጭ ዋና መዝገብ
        $stmtSale = $pdo->prepare("
            INSERT INTO sales (
                uuid, receipt_number, sale_date, customer_id, subtotal,
                discount, grand_total, payment_status, payment_method, status, created_by, created_at
            ) VALUES (
                :uuid, :rec, :sdate, :cust_id, :subtot,
                :disc, :grand, :p_status, :p_method, 'completed', :created_by, NOW()
            )
        ");
        $stmtSale->execute([
            ':uuid'       => $uuid,
            ':rec'        => $receipt_number,
            ':sdate'      => $sale_date,
            ':cust_id'    => $customer_id,
            ':subtot'     => $subtotal,
            ':disc'       => $discount,
            ':grand'      => $grand_total,
            ':p_status'   => $payment_status,
            ':p_method'   => $payment_method,
            ':created_by' => $user['id']
        ]);
        $sale_id = (int)$pdo->lastInsertId();

        // 1.1 የቅድመ-ክፍያ ካርድ ከሆነ ከደንበኛው ዋሌት መቀነስ (PREPAID ONLY)
        $cardPaymentInfo = null;
        if ($payment_method === 'prepaid_card' && $prepaidCard !== null) {
            $cardPaymentInfo = process_prepaid_card_payment(
                $pdo,
                (int)$prepaidCard['id'],
                $grand_total,
                $sale_id,
                $user['id'],
                'ctx-' . $uuid,
                $receipt_number,
                $sale_date
            );
        }

        // 1.2 የተከፋፈለ ክፍያ: እያንዳንዱ ካርድ በየድርሻው (ሁሉም ወይም ምንም — አንድ transaction)
        $splitInfo = [];
        foreach ($splitCards as $sc) {
            $info = process_prepaid_card_payment(
                $pdo,
                (int)$sc['card']['id'],
                (float)$sc['amount'],
                $sale_id,
                $user['id'],
                'ctx-' . $uuid . '-' . (int)$sc['card']['id'],
                $receipt_number,
                $sale_date
            );
            $splitInfo[] = [
                'card_number'   => $sc['card']['card_number'],
                'amount'        => (float)$sc['amount'],
                'balance_after' => $info['balance_after'] ?? null,
            ];
        }

        // 2. የተሸጡ እቃዎች እና የክምችት ቅነሳ
        foreach ($prepared_items as $pItem) {
            $item_uuid = bin2hex(random_bytes(16));
            $stmtItem = $pdo->prepare("
                INSERT INTO sale_items (uuid, sale_id, product_id, quantity, unit_price, total_price, unit_cost)
                VALUES (:uuid, :sale_id, :prod_id, :qty, :u_price, :tot, :u_cost)
            ");
            $stmtItem->execute([
                ':uuid'    => $item_uuid,
                ':sale_id' => $sale_id,
                ':prod_id' => $pItem['product_id'],
                ':qty'     => $pItem['quantity'],
                ':u_price' => $pItem['unit_price'],
                ':tot'     => $pItem['total_price'],
                ':u_cost'  => $pItem['unit_cost']
            ]);

            // በእቅዱ መሠረት ክምችት መቀነስ (የራሱ ክምችት + ግብዓቶች + ንዑስ-ግብዓቶች)
            foreach ($pItem['deduction_plan'] as $dp) {
                deduct_stock_across_locations(
                    $pdo,
                    (int)$dp['product_id'],
                    'sale',
                    (float)$dp['qty'],
                    $company_loc_id,
                    (float)$dp['unit_cost'],
                    $uuid,
                    ((int)$dp['product_id'] === (int)$pItem['product_id']
                        ? 'ቀጥታ ሽያጭ #'
                        : 'የምግብ ዝግጅት ግብዓት ቅነሳ ለሽያጭ #') . $receipt_number,
                    $user['id']
                );
            }
        }

        // 3. ክፍያዎችን መመዝገብ (የፋይናንስ አካውንቶች ሚዛን ይጨምራል)
        foreach ($payments as $pay) {
            $p_amt = (float)($pay['amount'] ?? 0);
            $acc_id = (int)($pay['account_id'] ?? 0);
            if ($p_amt > 0 && $acc_id > 0) {
                record_payment(
                    $pdo,
                    'sale',
                    $uuid,
                    $acc_id,
                    $p_amt,
                    $sale_date,
                    'የሽያጭ ክፍያ ደረሰኝ #' . $receipt_number,
                    $user['id'],
                    true
                );
            }
        }

        $pdo->commit();
        log_audit($user['id'], 'SALE_CREATE', 'sales', (string)$sale_id, null, $data);

        $respData = [
            'sale_id'        => $sale_id,
            'receipt_number' => $receipt_number,
            'uuid'           => $uuid,
            'subtotal'       => $subtotal,
            'discount'       => $discount,
            'grand_total'    => $grand_total,
            'total_paid'     => $total_paid,
            'unpaid_balance' => $unpaid_balance,
            'payment_status' => $payment_status,
            'payment_method' => $payment_method
        ];
        if (!empty($splitInfo)) {
            $respData['card_payments'] = $splitInfo;
        }
        if ($cardPaymentInfo !== null) {
            $respData['card_number'] = $cardPaymentInfo['card_number'] ?? '';
            $respData['card_balance_before'] = $cardPaymentInfo['balance_before'];
            $respData['card_balance_after'] = $cardPaymentInfo['balance_after'];
        }
        send_success('ሽያጩ በተሳካ ሁኔታ ተጠናቋል', $respData, 201);
    } catch (Exception $e) {
        $pdo->rollBack();
        send_error('ሽያጩን ማጠናቀቅ አልተሳካም: ' . $e->getMessage());
    }
}

// 3. ሽያጭ መሰረዝ/መቀልበስ (Cancel or Refund Sale) — Admin ብቻ
if ($action === 'cancel') {
    require_admin($user);
    $data = get_request_data();
    $sale_id = (int)($data['sale_id'] ?? 0);
    $reason = trim($data['reason'] ?? 'የሽያጭ ስረዛ / ተመላሽ');

    if ($sale_id <= 0) {
        send_error('የሽያጭ መለያ አልተገለጸም');
    }

    $stmt = $pdo->prepare("SELECT * FROM sales WHERE id = :id");
    $stmt->execute([':id' => $sale_id]);
    $sale = $stmt->fetch();
    if (!$sale) {
        send_error('ሽያጩ አልተገኘም');
    }

    if ($sale['status'] === 'cancelled') {
        send_error('ይህ ሽያጭ አስቀድሞ ተሰርዟል');
    }
    assert_day_not_closed($pdo, (string)$sale['sale_date']);

    $company_loc_id = 1;

    $pdo->beginTransaction();
    try {
        // ድርብ ስረዛን ለመከላከል ረድፉን ቆልፎ ሁኔታውን እንደገና ማረጋገጥ
        $stmtLock = $pdo->prepare("SELECT status FROM sales WHERE id = :id FOR UPDATE");
        $stmtLock->execute([':id' => $sale_id]);
        if ($stmtLock->fetchColumn() === 'cancelled') {
            $pdo->rollBack();
            send_error('ይህ ሽያጭ አስቀድሞ ተሰርዟል');
        }

        // የሽያጩን እቃዎች ማምጣት
        $stmtItems = $pdo->prepare("SELECT * FROM sale_items WHERE sale_id = :sid");
        $stmtItems->execute([':sid' => $sale_id]);
        $items = $stmtItems->fetchAll();

        // ሬሲፒዎችን ማምጣት
        $stmtAllRecipes = $pdo->query("SELECT * FROM recipes");
        $recipesByParent = [];
        foreach ($stmtAllRecipes->fetchAll() as $rc) {
            $recipesByParent[$rc['parent_product_id']][] = $rc;
        }

        // የተቀነሱትን ክምችቶች ወደ ነበሩበት መመለስ — ሽያጩ ሲፈጸም በተመዘገቡት
        // ትክክለኛ እንቅስቃሴዎች (stock_movements) መሠረት። ይህ የራሱ ክምችት
        // የሸጠ ምግብንም፣ ንዑስ-ሬሲፒ (እንጀራ 0 -> ጤፍ) የተቀነሰበትንም በትክክል ይመልሳል።
        $stmtMov = $pdo->prepare("
            SELECT product_id, from_location_id, quantity, unit_cost
            FROM stock_movements
            WHERE reference_id = :ref AND movement_type = 'sale'
        ");
        $stmtMov->execute([':ref' => $sale['uuid']]);
        $saleMovements = $stmtMov->fetchAll();

        if (!empty($saleMovements)) {
            foreach ($saleMovements as $mv) {
                record_stock_movement(
                    $pdo,
                    (int)$mv['product_id'],
                    'return',
                    (float)$mv['quantity'],
                    null,
                    (int)($mv['from_location_id'] ?? $company_loc_id),
                    (float)$mv['unit_cost'],
                    $sale['uuid'],
                    'የተሰረዘ ሽያጭ ተመላሽ #' . $sale['receipt_number'] . ': ' . $reason,
                    $user['id']
                );
            }
        } else {
            // የድሮ ሽያጭ (እንቅስቃሴ መዝገብ የሌለው) — በሬሲፒ ቀመር መመለስ
            // ክምችት የማይከታተል ምርት (track_stock = 0) ምንም ስላልተቀነሰ ምንም አይመለስም
            load_stock_availability_map($pdo);
            $untrackedSet = untracked_products_set();
            foreach ($items as $item) {
                $pid = (int)$item['product_id'];
                $qty = (float)$item['quantity'];
                if (isset($untrackedSet[$pid])) {
                    continue;
                }

                if (isset($recipesByParent[$pid])) {
                    foreach ($recipesByParent[$pid] as $ing) {
                        $ing_qty = round((float)$ing['quantity_needed'] * $qty, 3);
                        record_stock_movement(
                            $pdo,
                            (int)$ing['ingredient_product_id'],
                            'return',
                            $ing_qty,
                            null,
                            $company_loc_id,
                            0.00,
                            $sale['uuid'],
                            'የተሰረዘ ሽያጭ ግብዓት ተመላሽ #' . $sale['receipt_number'] . ': ' . $reason,
                            $user['id']
                        );
                    }
                } else {
                    record_stock_movement(
                        $pdo,
                        $pid,
                        'return',
                        $qty,
                        null,
                        $company_loc_id,
                        (float)$item['unit_cost'],
                        $sale['uuid'],
                        'የተሰረዘ ሽያጭ እቃ ተመላሽ #' . $sale['receipt_number'] . ': ' . $reason,
                        $user['id']
                    );
                }
            }
        }

        // የተከፈሉ ክፍያዎችን ከአካውንቶች መቀነስ (ተመላሽ)
        $stmtPays = $pdo->prepare("SELECT * FROM payments WHERE reference_id = :ref AND transaction_type = 'sale'");
        $stmtPays->execute([':ref' => $sale['uuid']]);
        $payments = $stmtPays->fetchAll();

        foreach ($payments as $pay) {
            record_payment(
                $pdo,
                'sale',
                $sale['uuid'] . '-rev',
                (int)$pay['account_id'],
                (float)$pay['amount'],
                date('Y-m-d H:i:s'),
                'የተሰረዘ ሽያጭ ክፍያ ተመላሽ #' . $sale['receipt_number'],
                $user['id'],
                false // ወጪ ስለሆነ ይቀንሳል
            );
        }

        // በብድር የነበረ ከሆነ የደንበኛውን ዕዳ መቀነስ
        if ($sale['payment_status'] === 'credit' && !empty($sale['customer_id'])) {
            $total_paid = 0.0;
            foreach ($payments as $p) $total_paid += (float)$p['amount'];
            $debtToReduce = max(0.0, (float)$sale['grand_total'] - $total_paid);
            if ($debtToReduce > 0) {
                $stmtDebt = $pdo->prepare("
                    UPDATE contacts
                    SET outstanding_balance = GREATEST(0, outstanding_balance - :bal), updated_at = NOW()
                    WHERE id = :cid
                ");
                $stmtDebt->execute([':bal' => $debtToReduce, ':cid' => $sale['customer_id']]);
            }
        }

        // በቅድመ-ክፍያ ካርድ(ዎች) የተከፈለ ከሆነ ሁሉንም ወደ የየደንበኛው ዋሌት መመለስ (የተከፋፈለ ክፍያም)
        $stmtCardTx = $pdo->prepare("SELECT * FROM card_transactions WHERE sale_id = :sid AND tx_type = 'purchase' ORDER BY id ASC");
        $stmtCardTx->execute([':sid' => $sale_id]);
        $cardTxs = $stmtCardTx->fetchAll();
        foreach ($cardTxs as $idx => $cTx) {
            $refundAmt = (float)$cTx['amount'];
            $stmtWal = $pdo->prepare("SELECT wallet_balance FROM contacts WHERE id = :cid FOR UPDATE");
            $stmtWal->execute([':cid' => $cTx['customer_id']]);
            $balBefore = (float)$stmtWal->fetchColumn();
            $balAfter = round($balBefore + $refundAmt, 2);

            $pdo->prepare("UPDATE contacts SET wallet_balance = :b, updated_at = NOW() WHERE id = :cid")
                ->execute([':b' => $balAfter, ':cid' => $cTx['customer_id']]);

            $pdo->prepare("
                INSERT INTO card_transactions (
                    uuid, customer_id, card_id, tx_type, amount, balance_before, balance_after,
                    sale_id, account_id, cashier_id, notes, tx_date, created_at
                ) VALUES (
                    :uuid, :cid, :card_id, 'refund', :amt, :bb, :ba,
                    :sale_id, NULL, :cashier_id, :notes, NOW(), NOW()
                )
            ")->execute([
                ':uuid'       => 'ctx-rev-' . $sale['uuid'] . ($idx > 0 ? '-' . $cTx['id'] : ''),
                ':cid'        => $cTx['customer_id'],
                ':card_id'    => $cTx['card_id'],
                ':amt'        => $refundAmt,
                ':bb'         => $balBefore,
                ':ba'         => $balAfter,
                ':sale_id'    => $sale_id,
                ':cashier_id' => $user['id'],
                ':notes'      => 'የተሰረዘ ሽያጭ ተመላሽ #' . $sale['receipt_number']
            ]);
        }

        // የሽያጩን ሁኔታ ወደ cancelled መቀየር
        $pdo->prepare("UPDATE sales SET status = 'cancelled' WHERE id = :id")->execute([':id' => $sale_id]);

        $pdo->commit();
        log_audit($user['id'], 'SALE_CANCEL', 'sales', (string)$sale_id, null, $data);

        send_success('ሽያጩ በተሳካ ሁኔታ ተሰርዟል፤ ሁሉም ግብዓቶችና ክፍያዎች ወደ ነበሩበት ተመልሰዋል');
    } catch (Exception $e) {
        $pdo->rollBack();
        send_error('ሽያጩን መሰረዝ አልተሳካም: ' . $e->getMessage());
    }
}

send_error('ያልታወቀ ክንውን', 404);
