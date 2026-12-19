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

// 1. የሽያጮች ዝርዝር
if ($action === 'list') {
    $date = $_GET['date'] ?? null;
    $start_date = $_GET['start_date'] ?? null;
    $end_date = $_GET['end_date'] ?? null;

    $sql = "
        SELECT 
            s.*,
            c.name as customer_name,
            u.full_name as seller_name
        FROM sales s
        LEFT JOIN contacts c ON s.customer_id = c.id
        JOIN users u ON s.created_by = u.id
        WHERE 1=1
    ";
    $params = [];

    if ($date) {
        $sql .= " AND DATE(s.sale_date) = :d";
        $params[':d'] = $date;
    } elseif ($start_date && $end_date) {
        $sql .= " AND DATE(s.sale_date) BETWEEN :sd AND :ed";
        $params[':sd'] = $start_date;
        $params[':ed'] = $end_date;
    }

    $sql .= " ORDER BY s.sale_date DESC, s.id DESC LIMIT 100";
    $stmt = $pdo->prepare($sql);
    $stmt->execute($params);
    $sales = $stmt->fetchAll();

    // እቃዎች
    $saleIds = array_column($sales, 'id');
    $itemsBySale = [];
    $paysByRef = [];

    if (!empty($saleIds)) {
        $placeholders = implode(',', array_fill(0, count($saleIds), '?'));
        $stmtItems = $pdo->prepare("
            SELECT si.*, pr.name_am as product_name_am, pr.name_en as product_name_en, pr.unit
            FROM sale_items si
            JOIN products pr ON si.product_id = pr.id
            WHERE si.sale_id IN ($placeholders)
        ");
        $stmtItems->execute($saleIds);
        foreach ($stmtItems->fetchAll() as $it) {
            $it['quantity'] = (float)$it['quantity'];
            $it['unit_price'] = (float)$it['unit_price'];
            $it['total_price'] = (float)$it['total_price'];
            $it['unit_cost'] = (float)$it['unit_cost'];
            $itemsBySale[$it['sale_id']][] = $it;
        }

        // ክፍያዎች
        $uuids = array_column($sales, 'uuid');
        $uuidPlaceholders = implode(',', array_fill(0, count($uuids), '?'));
        $stmtPay = $pdo->prepare("
            SELECT p.*, fa.code as account_code, fa.name_am as account_name_am
            FROM payments p
            JOIN financial_accounts fa ON p.account_id = fa.id
            WHERE p.reference_id IN ($uuidPlaceholders)
        ");
        $stmtPay->execute($uuids);
        foreach ($stmtPay->fetchAll() as $py) {
            $py['amount'] = (float)$py['amount'];
            $paysByRef[$py['reference_id']][] = $py;
        }
    }

    foreach ($sales as &$s) {
        $s['subtotal'] = (float)$s['subtotal'];
        $s['discount'] = (float)$s['discount'];
        $s['grand_total'] = (float)$s['grand_total'];
        $s['items'] = $itemsBySale[$s['id']] ?? [];
        $s['payments'] = $paysByRef[$s['uuid']] ?? [];
    }

    send_success('የሽያጮች ዝርዝር', ['sales' => $sales]);
}

// 2. አዲስ ሽያጭ መመዝገብ (Process POS Sale)
if ($action === 'create') {
    $data = get_request_data();
    $uuid = $data['uuid'] ?? ('sal-' . bin2hex(random_bytes(8)));
    $customer_id = !empty($data['customer_id']) ? (int)$data['customer_id'] : null;
    $sale_date = $data['sale_date'] ?? date('Y-m-d H:i:s');
    assert_day_not_closed($pdo, $sale_date);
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

    // በአንድ ጊዜ በቅርጫቱ ውስጥ አንድ ግብዓት በበርካታ ምግቦች ሊጠየቅ ስለሚችል ድምር ፍላጎት እናሰላለን
    $aggregatedIngredientDemand = []; // [ing_id => ['required' => x, 'name' => y, 'unit' => z]]
    $directProductDemand = [];        // [prod_id => ['required' => x, 'name' => y, 'unit' => z]]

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

    $resolveRecipe = function (int $targetPid, float $targetQty, array $visited = []) use ($pdo, $recipesByParent, &$aggregatedIngredientDemand, &$resolveRecipe): array {
        $plan = [];
        $totalCost = 0.0;
        foreach ($recipesByParent[$targetPid] ?? [] as $rcIng) {
            $ing_id = (int)$rcIng['ingredient_product_id'];
            $neededPerUnit = (float)$rcIng['quantity_needed'];
            $totalIngNeeded = round($neededPerUnit * $targetQty, 3);

            $stmtIngSt = $pdo->prepare("SELECT COALESCE(SUM(quantity), 0) FROM stock_levels WHERE product_id = :id");
            $stmtIngSt->execute([':id' => $ing_id]);
            $ingAvail = (float)$stmtIngSt->fetchColumn();

            if ($ingAvail <= 0.0001 && isset($recipesByParent[$ing_id]) && !in_array($ing_id, $visited, true)) {
                $sub = $resolveRecipe($ing_id, $totalIngNeeded, array_merge($visited, [$targetPid]));
                $totalCost += $sub['cost'];
                foreach ($sub['plan'] as $sp) {
                    $plan[] = $sp;
                }
            } else {
                $ingUnitCost = (float)$rcIng['purchase_cost'];
                $totalCost += round($totalIngNeeded * $ingUnitCost, 2);
                if (!isset($aggregatedIngredientDemand[$ing_id])) {
                    $aggregatedIngredientDemand[$ing_id] = [
                        'required' => 0.0,
                        'name_am'  => $rcIng['ing_name_am'],
                        'name_en'  => $rcIng['ing_name_en'],
                        'unit'     => $rcIng['ing_unit'] ?: $rcIng['unit']
                    ];
                }
                $aggregatedIngredientDemand[$ing_id]['required'] += $totalIngNeeded;
                $plan[] = [
                    'ingredient_product_id' => $ing_id,
                    'qty'                   => $totalIngNeeded,
                    'purchase_cost'         => $ingUnitCost,
                ];
            }
        }
        return ['plan' => $plan, 'cost' => $totalCost];
    };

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

        // የምርቱ ራሱ ክምችት ካለው (ለምሳሌ የተጋገረ ወይም ከውጭ የተገዛ እንጀራ) ከራሱ ክምችት ይቀንሳል፤
        // ክምችቱ 0 ከሆነ እና ሬሲፒ ካለው (ለምሳሌ ፍርፍር) ግብዓቶቹን ይቀንሳል።
        $stmtOwn = $pdo->prepare("SELECT COALESCE(SUM(quantity), 0) FROM stock_levels WHERE product_id = :id");
        $stmtOwn->execute([':id' => $pid]);
        $ownStock = (float)$stmtOwn->fetchColumn();
        $useOwnStock = !isset($recipesByParent[$pid]) || ($ownStock > 0.0001);

        $deductionPlan = [];
        if (!$useOwnStock) {
            $resolved = $resolveRecipe($pid, $qty, [$pid]);
            $deductionPlan = $resolved['plan'];
            $calculatedCost = $qty > 0 ? round($resolved['cost'] / $qty, 2) : 0.0;
        } else {
            // ቀጥታ ምርት (ወይም በቅድሚያ የተጋገረ/የተገዛ ሬሲፒ ያለው ምርት)
            $calculatedCost = (float)$prodInfo['purchase_cost'];
            if ($calculatedCost <= 0 && isset($recipesByParent[$pid])) {
                foreach ($recipesByParent[$pid] as $rcIng) {
                    $calculatedCost += round((float)$rcIng['quantity_needed'] * (float)$rcIng['purchase_cost'], 2);
                }
            }
            if (!isset($directProductDemand[$pid])) {
                $directProductDemand[$pid] = [
                    'required' => 0.0,
                    'name_am'  => $prodInfo['name_am'],
                    'name_en'  => $prodInfo['name_en'],
                    'unit'     => $prodInfo['unit']
                ];
            }
            $directProductDemand[$pid]['required'] += $qty;
        }

        $prepared_items[] = [
            'product_id'     => $pid,
            'quantity'       => $qty,
            'unit_price'     => $u_price,
            'total_price'    => $item_total,
            'unit_cost'      => $calculatedCost,
            'use_own_stock'  => $useOwnStock,
            'deduction_plan' => $deductionPlan
        ];
    }

    // የግብዓቶችን ክምችት ማረጋገጥ
    foreach ($aggregatedIngredientDemand as $ing_id => $dem) {
        $stmtSt = $pdo->prepare("SELECT COALESCE(SUM(quantity), 0) FROM stock_levels WHERE product_id = :id");
        $stmtSt->execute([':id' => $ing_id]);
        $avail = (float)$stmtSt->fetchColumn();
        if ($avail < $dem['required']) {
            send_error(sprintf(
                'በቂ የግብዓት ክምችት የለም! %s (%s) የሚያስፈልገው: %s %s፣ በአሁን ሰዓት ያለው: %s %s ብቻ ነው።',
                $dem['name_am'],
                $dem['name_en'],
                $dem['required'],
                $dem['unit'],
                $avail,
                $dem['unit']
            ));
        }
    }

    // የቀጥታ ምርቶችን ክምችት ማረጋገጥ
    foreach ($directProductDemand as $dir_id => $dem) {
        $stmtSt = $pdo->prepare("SELECT COALESCE(SUM(quantity), 0) FROM stock_levels WHERE product_id = :id");
        $stmtSt->execute([':id' => $dir_id]);
        $avail = (float)$stmtSt->fetchColumn();
        if ($avail < $dem['required']) {
            send_error(sprintf(
                'በቂ ክምችት የለም! %s (%s) የሚያስፈልገው: %s %s፣ በአሁን ሰዓት ያለው: %s %s ብቻ ነው።',
                $dem['name_am'],
                $dem['name_en'],
                $dem['required'],
                $dem['unit'],
                $avail,
                $dem['unit']
            ));
        }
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

    if ($payment_method !== 'prepaid_card' && $total_paid > $grand_total + 0.005) {
        send_error('የተከፈለው ገንዘብ ከጠቅላላ ድምር መብለጥ የለበትም');
    }
    if ($payment_method !== 'prepaid_card' && $total_paid < $grand_total - 0.005) {
        send_error('ሙሉ ክፍያ ያስፈልጋል ወይም የቅድመ-ክፍያ ካርድ ይጠቀሙ');
    }
    $payment_status = 'paid';
    $unpaid_balance = max(0.0, $grand_total - $total_paid);

    $prepaidCard = null;
    $cardId = !empty($data['card_id']) ? (int)$data['card_id'] : 0;
    $cardPin = trim((string)($data['card_pin'] ?? ''));

    if ($payment_method === 'prepaid_card') {
        if ($cardId <= 0 || $cardPin === '') {
            send_error('በቅድመ-ክፍያ ካርድ ለመክፈል ካርድ እና PIN ያስገቡ');
        }
        $stmtC = $pdo->prepare("SELECT * FROM customer_cards WHERE id = :id LIMIT 1");
        $stmtC->execute([':id' => $cardId]);
        $prepaidCard = $stmtC->fetch();
        if (!$prepaidCard) {
            send_error('የደንበኛ ካርድ አልተገኘም', 404);
        }
        // PIN ማረጋገጥ (10 ጊዜ ከተሳሳተ ካርዱ ከዚህ Transaction ውጭ በራስ-ሰር ይታገዳል)
        $pinCheck = verify_card_pin_and_track($pdo, $prepaidCard, $cardPin, $user['id']);
        if (!$pinCheck['ok']) {
            send_error($pinCheck['error'], $pinCheck['blocked'] ? 403 : 422);
        }

        $customer_id = (int)$prepaidCard['customer_id'];
        $payment_status = 'paid';
        $unpaid_balance = 0.0;
        $total_paid = $grand_total;
        $payments = []; // ገንዘቡ አስቀድሞ በTop-up ጊዜ ወደ ፋይናንስ አካውንት ገብቷል
    }

    // አይደምፖተንሲ ምርመራ
    $stmtCheck = $pdo->prepare("SELECT id, receipt_number FROM sales WHERE uuid = :uuid");
    $stmtCheck->execute([':uuid' => $uuid]);
    if ($existing = $stmtCheck->fetch()) {
        send_success('ይህ ሽያጭ ቀድሞ ተመዝግቧል (Idempotent)', [
            'sale_id'        => $existing['id'],
            'receipt_number' => $existing['receipt_number'],
            'uuid'           => $uuid
        ]);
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

            // ምግብ ከሆነ (Recipe ያለው እና የራሱ ክምችት ካልነበረው) -> ግብዓቶችን ከክምችት መቀነስ
            if (empty($pItem['use_own_stock']) && !empty($pItem['deduction_plan'])) {
                foreach ($pItem['deduction_plan'] as $dp) {
                    deduct_stock_across_locations(
                        $pdo,
                        (int)$dp['ingredient_product_id'],
                        'sale',
                        (float)$dp['qty'],
                        $company_loc_id,
                        (float)$dp['purchase_cost'],
                        $uuid,
                        'የምግብ ዝግጅት ግብዓት ቅነሳ ለሽያጭ #' . $receipt_number,
                        $user['id']
                    );
                }
            } else {
                // ተራ ምርት ከሆነ -> ምርቱን ራሱን ከክምችት መቀነስ
                deduct_stock_across_locations(
                    $pdo,
                    $pItem['product_id'],
                    'sale',
                    $pItem['quantity'],
                    $company_loc_id,
                    $pItem['unit_cost'],
                    $uuid,
                    'ቀጥታ ሽያጭ #' . $receipt_number,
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

        // የተቀነሱትን ግብዓቶች ወይም እቃዎች ወደ ክምችት መመለስ (Restore stock accurately)
        foreach ($items as $item) {
            $pid = (int)$item['product_id'];
            $qty = (float)$item['quantity'];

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

        // በቅድመ-ክፍያ ካርድ የተከፈለ ከሆነ ወደ ደንበኛው ዋሌት መመለስ
        $stmtCardTx = $pdo->prepare("SELECT * FROM card_transactions WHERE sale_id = :sid AND tx_type = 'purchase' LIMIT 1");
        $stmtCardTx->execute([':sid' => $sale_id]);
        if ($cTx = $stmtCardTx->fetch()) {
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
                ':uuid'       => 'ctx-rev-' . $sale['uuid'],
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
