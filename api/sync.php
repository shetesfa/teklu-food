<?php
/**
 * ተክሉ ምግብ ቤት (Teklu Restaurant Management)
 * ከመስመር ውጭ የተከናወኑ ግብይቶችን ማመሳሰያ API (Offline Sync Engine)
 */

declare(strict_types=1);

require_once __DIR__ . '/../config/db.php';
require_once __DIR__ . '/../helpers/response.php';
require_once __DIR__ . '/../helpers/auth.php';
require_once __DIR__ . '/../helpers/accounting.php';
require_once __DIR__ . '/../helpers/audit.php';
require_once __DIR__ . '/../helpers/cards.php';


/**
 * ከመስመር ውጭ የመጣ ሽያጭን ዋጋ/ድምር ከሰርቨር ዳታቤዝ ማስተካከል (የደንበኛው መሳሪያ ዋጋ አይታመንም)
 */
function normalize_sync_sale(PDO $pdo, array &$payload): void {
    $items = $payload['items'] ?? [];
    if (!is_array($items) || count($items) === 0) {
        throw new Exception('የሽያጭ እቃዎች አልተገኙም');
    }
    $subtotal = 0.0;
    foreach ($items as $k => $it) {
        $pid = (int)($it['product_id'] ?? 0);
        $qty = (float)($it['quantity'] ?? 0);
        if ($pid <= 0 || $qty <= 0) {
            throw new Exception('የሽያጭ እቃ ወይም መጠን ትክክል አይደለም');
        }
        $st = $pdo->prepare('SELECT selling_price, purchase_cost FROM products WHERE id = :id');
        $st->execute([':id' => $pid]);
        $p = $st->fetch();
        if (!$p) {
            throw new Exception('ምርቱ አልተገኘም (id ' . $pid . ')');
        }
        $price = (float)$p['selling_price'];
        $stR = $pdo->prepare('SELECT r.quantity_needed, i.purchase_cost FROM recipes r JOIN products i ON i.id = r.ingredient_product_id WHERE r.parent_product_id = :id');
        $stR->execute([':id' => $pid]);
        $rec = $stR->fetchAll();
        if ($rec) {
            $cost = 0.0;
            foreach ($rec as $r) { $cost += (float)$r['quantity_needed'] * (float)$r['purchase_cost']; }
        } else {
            $cost = (float)$p['purchase_cost'];
        }
        $items[$k]['unit_price'] = $price;
        $items[$k]['total_price'] = round($qty * $price, 2);
        $items[$k]['unit_cost'] = round($cost, 2);
        $subtotal += $items[$k]['total_price'];
    }
    $subtotal = round($subtotal, 2);
    $discount = max(0.0, round((float)($payload['discount'] ?? 0.0), 2));
    if ($discount > $subtotal) {
        throw new Exception('ቅናሹ ከንዑስ ድምር በላይ ነው');
    }
    $grand = round($subtotal - $discount, 2);
    $paid = 0.0;
    foreach (($payload['payments'] ?? []) as $pay) {
        $a = (float)($pay['amount'] ?? 0);
        if ($a > 0) { $paid += $a; }
    }
    $isPrepaid = (($payload['payment_method'] ?? '') === 'prepaid_card');
    if (!$isPrepaid && $paid > $grand + 0.005) {
        throw new Exception('የተከፈለው ገንዘብ ከጠቅላላ ድምር በላይ ነው');
    }
    $unpaid = $isPrepaid ? 0.0 : max(0.0, round($grand - $paid, 2));
    $cid = isset($payload['customer_id']) && is_numeric($payload['customer_id']) ? (int)$payload['customer_id'] : 0;
    if ($unpaid > 0) {
        throw new Exception('ሽያጩ ሙሉ ክፍያ ያስፈልገዋል');
    }
    $payload['items'] = $items;
    $payload['subtotal'] = $subtotal;
    $payload['discount'] = $discount;
    $payload['grand_total'] = $grand;
    $payload['unpaid_balance'] = $unpaid;
    $payload['payment_status'] = 'paid';
    $payload['customer_id'] = $cid > 0 ? $cid : null;
}

$user = get_authenticated_user();
$pdo = get_db_connection();

$data = get_request_data();
$device_uuid = trim($data['device_uuid'] ?? '');
$transactions = $data['transactions'] ?? [];

$synced_uuids = [];
$errors = [];
$company_loc_id = 1; // ማዕከላዊ የድርጅት ክምችት

$pdo->beginTransaction();
try {
    foreach ($transactions as $tx) {
        $tx_type = $tx['type'] ?? '';
        $tx_uuid = $tx['uuid'] ?? '';
        $payload = $tx['payload'] ?? [];

        if (empty($tx_uuid) || empty($tx_type)) {
            continue;
        }

        // ከመስመር ውጭ የተቀመጠ ግብይት የዚህ ተጠቃሚ role የሚፈቅደው መሆን አለበት፤
        // ካልሆነ እንደ ስህተት ይመዘገባል (የአካባቢው ረድፍ ይቀራል፣ server ላይ አይገባም)
        $syncPermissions = [
            'create_recipe'       => 'food_manage',
            'purchase'            => 'receiving',
            'supplier_payment'    => 'contacts_manage',
            'expense'             => 'expenses_add',
            'withdrawal'          => 'withdrawals',
            'create_customer'     => 'contacts_manage',
            'create_product'      => 'products_create',
            'receive_stock'       => 'receiving',
        ];
        if (isset($syncPermissions[$tx_type]) && !check_permission($user, $syncPermissions[$tx_type])) {
            $errors[] = ['uuid' => $tx_uuid, 'error' => 'ይህን ግብይት ለማመሳሰል ፈቃድ የለዎትም (' . $tx_type . ')'];
            continue;
        }

        // የተዘጋ ቀን መከላከያ (Daily Closing Lock): ኦንላይን መንገዶቹ (sales/
        // purchases/expenses/withdrawals) እንደሚከለክሉት ሁሉ፣ ከመስመር ውጭ
        // የተመዘገበ ግብይትም ወደ ተዘጋ ቀን መግባት የለበትም። ግብይቱ በሰርቨር
        // አይቀመጥም፤ በመሳሪያው ወረፋ ውስጥ ይቀራል፤ ሂሳቡ ዳግም ከተከፈተ በኋላ
        // በሚቀጥለው sync ይገባል። ፍተሻው ከ PIN ማረጋገጫ በፊት ነው (የተከለከለ
        // ሽያጭ የ PIN ሙከራ ቆጠራን አይጨምርም)። supplier_paymentም ኦንላይን
        // (contacts.php) እና እዚህ sync ላይ ተከልክሏል (ሁለቱም በአንድ ጊዜ)።
        $syncDayFields = [
            'sale'             => 'sale_date',
            'purchase'         => 'purchase_date',
            'expense'          => 'expense_date',
            'withdrawal'       => 'withdrawal_date',
            'supplier_payment' => 'payment_date',
        ];
        if (isset($syncDayFields[$tx_type])) {
            // ቀድሞ የተመዘገበ ሽያጭ ድግግሞሽ (retry) የተዘጋ ቀን ቢሆንም synced ይመለሳል
            $alreadySynced = false;
            if ($tx_type === 'sale') {
                $stmtEx = $pdo->prepare("SELECT id FROM sales WHERE uuid = :uuid");
                $stmtEx->execute([':uuid' => $tx_uuid]);
                $alreadySynced = (bool)$stmtEx->fetch();
            }
            if (!$alreadySynced) {
                $rawDate = trim((string)($payload[$syncDayFields[$tx_type]] ?? ''));
                $txDate = $rawDate !== '' ? $rawDate : date('Y-m-d H:i:s');
                // SEC-5: የተከሰተበት ቀን ይጠበቃል ግን ወሰን አለው — የተሳሳተ ቅርጸት፣
                // ከ15 ደቂቃ በላይ የወደፊት፣ ወይም ከ30 ቀን በላይ የቆየ ግብይት
                // አይገባም፤ በመሳሪያው ወረፋ ውስጥ ይቀራል (አይጠፋም)።
                $parsed = DateTimeImmutable::createFromFormat('Y-m-d H:i:s', $txDate)
                    ?: DateTimeImmutable::createFromFormat('Y-m-d', $txDate);
                if ($parsed === false) {
                    $errors[] = ['uuid' => $tx_uuid, 'error' => 'የግብይቱ ቀን ትክክል አይደለም', 'code' => 'BAD_DATE'];
                    continue;
                }
                $nowTs = time();
                if ($parsed->getTimestamp() > $nowTs + 900) {
                    $errors[] = ['uuid' => $tx_uuid, 'error' => 'የግብይቱ ቀን ወደፊት ነው', 'code' => 'FUTURE_DATE'];
                    continue;
                }
                if ($parsed->getTimestamp() < $nowTs - 30 * 86400) {
                    $errors[] = ['uuid' => $tx_uuid, 'error' => 'ግብይቱ ከ30 ቀን በላይ ቆይቷል፤ አስተዳዳሪውን ያነጋግሩ', 'code' => 'TOO_OLD'];
                    continue;
                }
                $txDate = $parsed->format('Y-m-d H:i:s');
                $payload[$syncDayFields[$tx_type]] = $txDate;
                if (is_day_closed($pdo, $txDate)) {
                    $errors[] = ['uuid' => $tx_uuid, 'error' => day_closed_message(day_closed_day($txDate)), 'code' => 'DAY_CLOSED'];
                    continue;
                }
            }
        }

        // Prepaid sync trust model (verified BEFORE the savepoint below so
        // failed-PIN attempt increments survive a sale rollback):
        // card_id + amount alone must NEVER drain a wallet. The payload
        // must carry the card PIN entered offline; it is verified here
        // server-side (attempts count toward the 10x lockout, like online).
        // Customer is forced to the card owner, total recomputed from
        // items, payments[]/unpaid_balance ignored (no wallet+account+debt).
        if ($tx_type === 'sale') {
            try {
                normalize_sync_sale($pdo, $payload);
            } catch (Exception $nEx) {
                $errors[] = ['uuid' => $tx_uuid, 'error' => $nEx->getMessage()];
                continue;
            }
        }

        $syncPrepaid = null;
        if ($tx_type === 'sale' && (($payload['payment_method'] ?? '') === 'prepaid_card')) {
            $stmtExist = $pdo->prepare("SELECT id FROM sales WHERE uuid = :uuid");
            $stmtExist->execute([':uuid' => $tx_uuid]);
            if (!$stmtExist->fetch()) {
                $syncCardId = (int)($payload['card_id'] ?? 0);
                $syncCardPin = trim((string)($payload['card_pin'] ?? ''));
                if ($syncCardId <= 0 || $syncCardPin === '') {
                    $errors[] = ['uuid' => $tx_uuid, 'error' => 'የቅድመ-ክፍያ ሽያጭ ለማመሳሰል የካርድ PIN ያስፈልጋል'];
                    continue;
                }
                $stmtSyncCard = $pdo->prepare("SELECT * FROM customer_cards WHERE id = :id");
                $stmtSyncCard->execute([':id' => $syncCardId]);
                $syncCard = $stmtSyncCard->fetch();
                if (!$syncCard) {
                    $errors[] = ['uuid' => $tx_uuid, 'error' => 'የደንበኛ ካርድ አልተገኘም'];
                    continue;
                }
                $pinCheck = verify_card_pin_and_track($pdo, $syncCard, $syncCardPin, $user['id']);
                if (!$pinCheck['ok']) {
                    $errors[] = ['uuid' => $tx_uuid, 'error' => $pinCheck['error']];
                    continue;
                }
                $recomputed = 0.0;
                foreach (($payload['items'] ?? []) as $syncIt) {
                    $recomputed += round((float)($syncIt['quantity'] ?? 0) * (float)($syncIt['unit_price'] ?? 0), 2);
                }
                $syncPrepaid = [
                    'card_id'     => $syncCardId,
                    'customer_id' => (int)$syncCard['customer_id'],
                    'subtotal'    => round($recomputed, 2),
                    'grand_total' => max(0.0, round($recomputed - (float)($payload['discount'] ?? 0.0), 2)),
                ];
            }
        }

        // Per-transaction SAVEPOINT: a failed item (e.g. insufficient
        // prepaid balance) rolls back ONLY its own writes instead of
        // committing a sale without its wallet deduction. The item is
        // reported as an error and NOT marked synced, so a retry
        // re-runs it fully instead of skipping on the existing uuid.
        $pdo->exec('SAVEPOINT sync_tx');
        try {
            // 1. ሽያጭ (Sale Sync)
            if ($tx_type === 'sale') {
                // የተከፋፈለ የካርድ ክፍያ ከመስመር ውጭ አይፈቀድም (ድርብ ወጪ ስለሚያስከትል)፤ ሽያጩ አይጠፋም — ስህተት ሆኖ ይታያል
                if (!empty($payload['card_payments'])) {
                    throw new Exception('የተከፋፈለ የካርድ ክፍያ ከመስመር ውጭ አይፈቀድም');
                }
                $stmtCheck = $pdo->prepare("SELECT id FROM sales WHERE uuid = :uuid");
                $stmtCheck->execute([':uuid' => $tx_uuid]);
                if (!$stmtCheck->fetch()) {
                    $receipt_num = $payload['receipt_number'] ?? ('REC-' . date('Ymd') . '-' . strtoupper(substr(bin2hex(random_bytes(3)), 0, 5)));
                    $p_method = $payload['payment_method'] ?? 'cash';

                    if ($p_method === 'prepaid_card') {
                        if ($syncPrepaid === null) {
                            throw new Exception('የቅድመ-ክፍያ ሽያጭ PIN አልተረጋገጠም');
                        }
                        $payload['card_id'] = $syncPrepaid['card_id'];
                        $payload['customer_id'] = $syncPrepaid['customer_id'];
                        $payload['subtotal'] = $syncPrepaid['subtotal'];
                        $payload['grand_total'] = $syncPrepaid['grand_total'];
                        $payload['payments'] = [];
                        $payload['unpaid_balance'] = 0;
                    }
                    $stmtSale = $pdo->prepare("
                        INSERT INTO sales (uuid, receipt_number, sale_date, customer_id, subtotal, discount, grand_total, payment_status, payment_method, status, created_by, created_at)
                        VALUES (:uuid, :rec, :sdate, :cust_id, :subtot, :disc, :grand, :p_status, :p_method, 'completed', :created_by, NOW())
                    ");
                    $stmtSale->execute([
                        ':uuid'       => $tx_uuid,
                        ':rec'        => $receipt_num,
                        ':sdate'      => $payload['sale_date'] ?? date('Y-m-d H:i:s'),
                        ':cust_id'    => $payload['customer_id'] ?? null,
                        ':subtot'     => $payload['subtotal'] ?? 0.0,
                        ':disc'       => $payload['discount'] ?? 0.0,
                        ':grand'      => $payload['grand_total'] ?? 0.0,
                        ':p_status'   => ($p_method === 'prepaid_card') ? 'paid' : ($payload['payment_status'] ?? 'paid'),
                        ':p_method'   => $p_method,
                        ':created_by' => $user['id']
                    ]);
                    $sale_id = (int)$pdo->lastInsertId();

                    // የቅድመ-ክፍያ ካርድ ሽያጭ ከሆነ ከደንበኛው ዋሌት መቀነስ
                    if ($p_method === 'prepaid_card' && !empty($payload['card_id'])) {
                        process_prepaid_card_payment(
                            $pdo,
                            (int)$payload['card_id'],
                            (float)($payload['grand_total'] ?? 0.0),
                            $sale_id,
                            $user['id'],
                            'ctx-' . $tx_uuid,
                            $receipt_num,
                            $payload['sale_date'] ?? date('Y-m-d H:i:s')
                        );
                    }

                    // ሬሲፒዎችን + የክምችት/ወጪ ካርታዎችን መመርመር — ከመስመር ውጭ ሽያጭም
                    // እንደ ኦንላይን ሽያጭ የራሱ ክምችት በመጀመሪያ፣ ቀሪው በግብዓቶች፣
                    // ግብዓቱ ካልበቃ ወደ ንዑስ-ሬሲፒ ይወርዳል (እንጀራ 0 -> ጤፍ)
                    $stmtAllRecipes = $pdo->query("SELECT * FROM recipes");
                    $recipesByParent = [];
                    foreach ($stmtAllRecipes->fetchAll() as $rc) {
                        $recipesByParent[$rc['parent_product_id']][] = $rc;
                    }
                    $stockAvail = load_stock_availability_map($pdo);
                    $costMap = [];
                    $stmtCost = $pdo->query("SELECT id, purchase_cost FROM products");
                    foreach ($stmtCost->fetchAll() as $cp) {
                        $costMap[(int)$cp['id']] = (float)$cp['purchase_cost'];
                    }

                    foreach ($payload['items'] as $it) {
                        $it_uuid = bin2hex(random_bytes(16));
                        $pid = (int)$it['product_id'];
                        $qty = (float)$it['quantity'];

                        $stmtItem = $pdo->prepare("
                            INSERT INTO sale_items (uuid, sale_id, product_id, quantity, unit_price, total_price, unit_cost)
                            VALUES (:uuid, :sale_id, :prod_id, :qty, :u_price, :tot, :u_cost)
                        ");
                        $stmtItem->execute([
                            ':uuid'    => $it_uuid,
                            ':sale_id' => $sale_id,
                            ':prod_id' => $pid,
                            ':qty'     => $qty,
                            ':u_price' => $it['unit_price'] ?? 0.0,
                            ':tot'     => $it['total_price'] ?? round($qty * (float)($it['unit_price'] ?? 0.0), 2),
                            ':u_cost'  => $it['unit_cost'] ?? 0.0
                        ]);

                        $resolved = resolve_stock_deduction($recipesByParent, $costMap, $stockAvail, $pid, $qty);
                        foreach ($resolved['plan'] as $dp) {
                            record_stock_movement(
                                $pdo,
                                (int)$dp['product_id'],
                                'sale',
                                (float)$dp['qty'],
                                $company_loc_id,
                                null,
                                (float)$dp['unit_cost'],
                                $tx_uuid,
                                ((int)$dp['product_id'] === $pid
                                    ? 'የተመሳሰለ ቀጥታ ሽያጭ #'
                                    : 'የተመሳሰለ ሽያጭ ግብዓት ቅነሳ #') . $receipt_num,
                                $user['id']
                            );
                        }
                    }

                    // ክፍያዎች
                    if (!empty($payload['payments']) && is_array($payload['payments'])) {
                        foreach ($payload['payments'] as $pay) {
                            $pay_amt = (float)($pay['amount'] ?? 0);
                            $acc_id = (int)($pay['account_id'] ?? 0);
                            if ($pay_amt > 0 && $acc_id > 0) {
                                record_payment(
                                    $pdo,
                                    'sale',
                                    $tx_uuid,
                                    $acc_id,
                                    $pay_amt,
                                    $payload['sale_date'] ?? date('Y-m-d H:i:s'),
                                    'የተመሳሰለ ሽያጭ ክፍያ #' . $receipt_num,
                                    $user['id'],
                                    true
                                );
                            }
                        }
                    }

                }
                $synced_uuids[] = $tx_uuid;
            }

            // 1c. ከመስመር ውጭ 10 ጊዜ የተሳሳተ PIN ሲገባ ማሳወቂያ (Offline PIN Lockout Sync)
            // Trust model: a sync payload is NOT proof of 10 failures, so
            // this records a security ALERT for admin review only — it never
            // blocks the card or changes its attempt counter. The device
            // still enforces the lockout locally offline; the server-side
            // block happens through online PIN verification attempts, or
            // an admin blocks the card after seeing the alert.
            elseif ($tx_type === 'card_pin_lock') {
                $cardId = (int)($payload['card_id'] ?? 0);
                if ($cardId > 0) {
                    $stmtCard = $pdo->prepare("SELECT * FROM customer_cards WHERE id = :id");
                    $stmtCard->execute([':id' => $cardId]);
                    $c = $stmtCard->fetch();
                    if ($c) {
                        $alertUuid = 'alt-' . $tx_uuid;
                        $stmtChkAlt = $pdo->prepare("SELECT id FROM card_security_alerts WHERE uuid = :u");
                        $stmtChkAlt->execute([':u' => $alertUuid]);
                        if (!$stmtChkAlt->fetch()) {
                            $pdo->prepare("
                                INSERT INTO card_security_alerts (uuid, card_id, customer_id, alert_type, message, triggered_by_user_id, created_at)
                                VALUES (:uuid, :card_id, :cust_id, 'pin_lockout', :msg, :uid, NOW())
                            ")->execute([
                                ':uuid'    => $alertUuid,
                                ':card_id' => $cardId,
                                ':cust_id' => $c['customer_id'],
                                ':msg'     => 'ካርድ ' . $c['card_number'] . ' (Offline) 10 ጊዜ የተሳሳተ PIN እንደገባ መሳሪያው ሪፖርት አድርጓል — እባክዎ ይገምግሙ (device-reported, not server-verified; card NOT auto-blocked)',
                                ':uid'     => $user['id']
                            ]);
                        }
                    }
                }
                $synced_uuids[] = $tx_uuid;
            }

            // 1b. አዲስ ምግብ/ሬሲፒ መፍጠር (Food / Recipe Creation Sync)
            // ከመስመር ውጭ የተፈጠረ ምግብ — recipes.php save_recipe የሚያደርገውን
            // ተመሳሳይ ስራ እዚህ ይደገማል (አዲስ ምግብ INSERT ወይም ነባር UPDATE)።
            // እንደገና መላክ ቢሆንም (retry) ምግቡ/ሬሲፒው እንዳይደገም UUID
            // ይረጋገጣል፤ ሬሲፒዎቹ ከመግባታቸው በፊት ይሰረዛሉ።
            elseif ($tx_type === 'create_recipe') {
                $errBefore = count($errors);
                $food_uuid = trim($payload['uuid'] ?? '');
                $food_id = !empty($payload['food_id']) ? (int)$payload['food_id'] : 0;
                $name_am = trim($payload['name_am'] ?? '');
                $name_en = trim($payload['name_en'] ?? '');
                if (empty($name_en)) {
                    $name_en = $name_am;
                }
                $selling_price = (float)($payload['selling_price'] ?? 0.0);
                $product_kind = in_array($payload['product_kind'] ?? '', ['sale', 'ingredient'], true)
                    ? $payload['product_kind']
                    : ($selling_price > 0 ? 'sale' : 'ingredient');
                if ($product_kind === 'ingredient') {
                    $selling_price = 0.0;
                }
                $unit = trim($payload['unit'] ?? 'plate');
                $category_id = !empty($payload['category_id']) ? (int)$payload['category_id'] : 4;
                $ingredients = $payload['ingredients'] ?? [];

                if (!empty($name_am) && is_array($ingredients) && count($ingredients) > 0) {
                    // የግብዓቶችን ትክክለኛነት ማጣራት + የምርት ወጪ መቁጠር
                    $cleanIngredients = [];
                    $total_production_cost = 0.0;
                    $valid = true;
                    foreach ($ingredients as $ing) {
                        $ing_id = (int)($ing['ingredient_product_id'] ?? 0);
                        $qty = (float)($ing['quantity_needed'] ?? 0);
                        if ($ing_id <= 0 || $qty <= 0) {
                            $valid = false;
                            break;
                        }
                        $stmtCost = $pdo->prepare("SELECT purchase_cost, unit FROM products WHERE id = :id");
                        $stmtCost->execute([':id' => $ing_id]);
                        $costRow = $stmtCost->fetch();
                        if (!$costRow) {
                            $valid = false;
                            break;
                        }
                        $total_production_cost += round($qty * (float)($costRow['purchase_cost'] ?? 0.0), 2);
                        $cleanIngredients[] = [
                            'ingredient_product_id' => $ing_id,
                            'quantity_needed'       => $qty,
                            'unit'                  => trim($ing['unit'] ?? '') ?: ($costRow['unit'] ?? 'kg')
                        ];
                    }

                    if ($valid && $product_kind === 'sale' && $selling_price <= 0) {
                        $valid = false;
                        $errors[] = ['uuid' => $tx_uuid, 'error' => 'የሽያጭ ምርት የመሸጫ ዋጋ ማስገባት አለበት'];
                    }

                    if ($valid) {
                        if ($food_id > 0) {
                            // ነባር ምግብን ማደስ (እንደገና መላክ ቢሆንም ተመሳሳይ ውጤት ነው)
                            $stmtChk = $pdo->prepare("SELECT id FROM products WHERE id = :id");
                            $stmtChk->execute([':id' => $food_id]);
                            if ($stmtChk->fetch()) {
                                $pdo->prepare("
                                    UPDATE products
                                    SET name_am = :name_am, name_en = :name_en, selling_price = :sprice,
                                        product_kind = :kind,
                                        production_cost = :prod_cost, unit = :unit, category_id = :cat_id, updated_at = NOW()
                                    WHERE id = :id
                                ")->execute([
                                    ':name_am'   => $name_am,
                                    ':name_en'   => $name_en,
                                    ':sprice'    => $selling_price,
                                    ':kind'      => $product_kind,
                                    ':prod_cost' => round($total_production_cost, 2),
                                    ':unit'      => $unit,
                                    ':cat_id'    => $category_id,
                                    ':id'        => $food_id
                                ]);
                                $parent_id = $food_id;
                            } else {
                                $parent_id = 0;
                            }
                        } else {
                            // አዲስ ምግብ — UUID ሲደገም (እንደገና መላክ) እንዳይደገም መከላከል
                            $parent_id = 0;
                            if (!empty($food_uuid)) {
                                $stmtChk = $pdo->prepare("SELECT id FROM products WHERE uuid = :uuid");
                                $stmtChk->execute([':uuid' => $food_uuid]);
                                $row = $stmtChk->fetch();
                                if ($row) {
                                    $parent_id = (int)$row['id'];
                                    $pdo->prepare("UPDATE products SET selling_price = :sprice, product_kind = :kind, production_cost = :prod_cost, updated_at = NOW() WHERE id = :id")
                                        ->execute([':sprice' => $selling_price, ':kind' => $product_kind, ':prod_cost' => round($total_production_cost, 2), ':id' => $parent_id]);
                                }
                            }
                            if ($parent_id === 0) {
                                $new_uuid = !empty($food_uuid) ? $food_uuid : ('food-' . bin2hex(random_bytes(8)));
                                $pdo->prepare("
                                    INSERT INTO products (
                                        uuid, name_en, name_am, category_id, unit, purchase_cost, production_cost,
                                        selling_price, product_kind, min_stock_level, source, has_expiry, is_active, created_at
                                    ) VALUES (
                                        :uuid, :name_en, :name_am, :cat_id, :unit, 0.00, :prod_cost,
                                        :sprice, :kind, 0.00, 'company', 0, 1, NOW()
                                    )
                                ")->execute([
                                    ':uuid'      => $new_uuid,
                                    ':name_en'   => $name_en,
                                    ':name_am'   => $name_am,
                                    ':cat_id'    => $category_id,
                                    ':unit'      => $unit,
                                    ':prod_cost' => round($total_production_cost, 2),
                                    ':sprice'    => $selling_price,
                                    ':kind'      => $product_kind
                                ]);
                                $parent_id = (int)$pdo->lastInsertId();
                            }
                        }

                        if ($parent_id > 0) {
                            // የድሮ ሬሲፒ ረድፎችን ማስወገድ (ለማደስም ሆነ ለ retry መደጋገም መከላከያ)
                            $pdo->prepare("DELETE FROM recipes WHERE parent_product_id = :pid")->execute([':pid' => $parent_id]);
                            $stmtRcp = $pdo->prepare("
                                INSERT INTO recipes (uuid, parent_product_id, ingredient_product_id, quantity_needed, unit, created_at)
                                VALUES (:uuid, :p_id, :ing_id, :qty, :unit, NOW())
                            ");
                            foreach ($cleanIngredients as $cleanIng) {
                                $rcp_uuid = 'rcp-' . bin2hex(random_bytes(8));
                                $stmtRcp->execute([
                                    ':uuid'   => $rcp_uuid,
                                    ':p_id'   => $parent_id,
                                    ':ing_id' => $cleanIng['ingredient_product_id'],
                                    ':qty'    => $cleanIng['quantity_needed'],
                                    ':unit'   => $cleanIng['unit']
                                ]);
                            }
                            log_audit($user['id'], 'RECIPE_SAVE', 'recipes', (string)$parent_id, null, $payload);
                        }
                    } elseif (count($errors) === $errBefore) {
                        $errors[] = ['uuid' => $tx_uuid, 'error' => 'የምግብ ዝግጅቱ ግብዓቶች ትክክል አይደሉም'];
                    }
                } else {
                    $errors[] = ['uuid' => $tx_uuid, 'error' => 'የምግብ ስም ወይም ግብዓቶች አልተገኙም'];
                }
                if (count($errors) === $errBefore) {
                    $synced_uuids[] = $tx_uuid;
                }
            }

            // 2. እቃ መረከቢያ (Goods Receiving / Purchase Sync)
            elseif ($tx_type === 'purchase') {
                $stmtCheck = $pdo->prepare("SELECT id FROM purchases WHERE uuid = :uuid");
                $stmtCheck->execute([':uuid' => $tx_uuid]);
                if (!$stmtCheck->fetch()) {
                    $pItems = $payload['items'] ?? [];
                    if (!is_array($pItems) || count($pItems) === 0) {
                        throw new Exception('የርክክብ እቃዎች አልተገኙም');
                    }
                    $pTotal = 0.0;
                    foreach ($pItems as $pi) {
                        $pq = (float)($pi['quantity'] ?? 0);
                        $pp = (float)($pi['unit_price'] ?? 0);
                        if ((int)($pi['product_id'] ?? 0) <= 0 || $pq <= 0 || $pp < 0) {
                            throw new Exception('የርክክብ እቃ መጠን ወይም ዋጋ ትክክል አይደለም');
                        }
                        $pTotal += round($pq * $pp, 2);
                    }
                    $pAdd = max(0.0, (float)($payload['additional_cost'] ?? 0.0));
                    $pGrand = round($pTotal + $pAdd, 2);
                    $pPaid = max(0.0, (float)($payload['paid_amount'] ?? 0.0));
                    if ($pPaid > $pGrand + 0.005) {
                        throw new Exception('የተከፈለው ገንዘብ ከጠቅላላ የግዢ ዋጋ በላይ ነው');
                    }
                    $pUnpaid = max(0.0, round($pGrand - $pPaid, 2));
                    if (empty($payload['supplier_id']) && !empty($payload['new_supplier_name'])) {
                        $pdo->prepare("INSERT INTO contacts (uuid, type, name, phone, address, outstanding_balance, created_at) VALUES (:uuid, 'supplier', :name, :phone, :addr, 0, NOW())")
                            ->execute([
                                ':uuid'  => 'sup-' . bin2hex(random_bytes(8)),
                                ':name'  => trim((string)$payload['new_supplier_name']),
                                ':phone' => trim((string)($payload['new_supplier_phone'] ?? '')),
                                ':addr'  => trim((string)($payload['new_supplier_address'] ?? ''))
                            ]);
                        $payload['supplier_id'] = (int)$pdo->lastInsertId();
                    }
                    if ($pUnpaid > 0 && empty($payload['supplier_id'])) {
                        throw new Exception('ያልተከፈለ ዕዳ ላለው ርክክብ አቅራቢ ያስፈልጋል');
                    }
                    if ($pPaid > 0 && empty($payload['payment_account_id'])) {
                        throw new Exception('የተከፈለበት አካውንት አልተገለጸም');
                    }
                    $payload['total_amount'] = round($pTotal, 2);
                    $payload['additional_cost'] = $pAdd;
                    $payload['grand_total'] = $pGrand;
                    $payload['paid_amount'] = $pPaid;
                    $payload['unpaid_balance'] = $pUnpaid;
                    $payload['payment_status'] = $pUnpaid <= 0 ? 'paid' : ($pPaid > 0 ? 'partial' : 'credit');
                    $stmtPur = $pdo->prepare("
                        INSERT INTO purchases (uuid, supplier_id, purchase_date, total_amount, additional_cost, grand_total, paid_amount, unpaid_balance, payment_status, payment_account_id, notes, created_by, created_at)
                        VALUES (:uuid, :sup_id, :pdate, :tot, :add_cost, :grand, :paid, :unpaid, :p_status, :acc_id, :notes, :created_by, NOW())
                    ");
                    $stmtPur->execute([
                        ':uuid'       => $tx_uuid,
                        ':sup_id'     => $payload['supplier_id'] ?? null,
                        ':pdate'      => $payload['purchase_date'] ?? date('Y-m-d H:i:s'),
                        ':tot'        => $payload['total_amount'] ?? 0.0,
                        ':add_cost'   => $payload['additional_cost'] ?? 0.0,
                        ':grand'      => $payload['grand_total'] ?? 0.0,
                        ':paid'       => $payload['paid_amount'] ?? 0.0,
                        ':unpaid'     => $payload['unpaid_balance'] ?? 0.0,
                        ':p_status'   => $payload['payment_status'] ?? 'paid',
                        ':acc_id'     => $payload['payment_account_id'] ?? null,
                        ':notes'      => $payload['notes'] ?? '',
                        ':created_by' => $user['id']
                    ]);
                    $purchase_id = (int)$pdo->lastInsertId();

                    foreach ($payload['items'] as $it) {
                        $it_uuid = bin2hex(random_bytes(16));
                        $stmtItem = $pdo->prepare("
                            INSERT INTO purchase_items (uuid, purchase_id, product_id, location_id, quantity, unit, unit_price, total_price, expiry_date)
                            VALUES (:uuid, :p_id, :prod_id, :loc_id, :qty, :unit, :u_price, :tot, :exp)
                        ");
                        $stmtItem->execute([
                            ':uuid'    => $it_uuid,
                            ':p_id'    => $purchase_id,
                            ':prod_id' => $it['product_id'],
                            ':loc_id'  => $company_loc_id,
                            ':qty'     => $it['quantity'],
                            ':unit'    => $it['unit'] ?? 'piece',
                            ':u_price' => $it['unit_price'] ?? 0.0,
                            ':tot'     => $it['total_price'] ?? round((float)($it['quantity'] ?? 0.0) * (float)($it['unit_price'] ?? 0.0), 2),
                            ':exp'     => $it['expiry_date'] ?? null
                        ]);

                        record_stock_movement(
                            $pdo,
                            (int)$it['product_id'],
                            'purchase',
                            (float)$it['quantity'],
                            null,
                            $company_loc_id,
                            (float)$it['unit_price'],
                            $tx_uuid,
                            'የተመሳሰለ እቃ ርክክብ',
                            $user['id']
                        );
                        update_weighted_average_cost($pdo, (int)$it['product_id'], (float)$it['quantity'], (float)$it['unit_price']);
                    }

                    $paid = (float)($payload['paid_amount'] ?? 0.0);
                    $acc_id = (int)($payload['payment_account_id'] ?? 0);
                    if ($paid > 0 && $acc_id > 0) {
                        record_payment(
                            $pdo,
                            'purchase',
                            $tx_uuid,
                            $acc_id,
                            $paid,
                            $payload['purchase_date'] ?? date('Y-m-d H:i:s'),
                            'የተመሳሰለ እቃ ርክክብ ክፍያ',
                            $user['id'],
                            false
                        );
                    }

                    // የአቅራቢ እዳ
                    $unpaid = (float)($payload['unpaid_balance'] ?? 0.0);
                    if ($unpaid > 0 && !empty($payload['supplier_id'])) {
                        $pdo->prepare("UPDATE contacts SET outstanding_balance = outstanding_balance + :bal WHERE id = :sid")
                            ->execute([':bal' => $unpaid, ':sid' => (int)$payload['supplier_id']]);
                    }
                }
                $synced_uuids[] = $tx_uuid;
            }

            // 3. ለአቅራቢ የተፈጸመ ክፍያ (Supplier Debt Payment Sync)
            elseif ($tx_type === 'supplier_payment') {
                $stmtCheck = $pdo->prepare("SELECT id FROM payments WHERE reference_id = :ref");
                $stmtCheck->execute([':ref' => $tx_uuid]);
                if (!$stmtCheck->fetch()) {
                    $sup_id = (int)($payload['supplier_id'] ?? 0);
                    $acc_id = (int)($payload['account_id'] ?? 0);
                    $amt = (float)($payload['amount'] ?? 0.0);
                    $pdate = $payload['payment_date'] ?? date('Y-m-d H:i:s');
                    $notes = trim($payload['notes'] ?? '');

                    if ($sup_id > 0 && $acc_id > 0 && $amt > 0) {
                        $stmtSup = $pdo->prepare("SELECT outstanding_balance FROM contacts WHERE id = :id AND type = 'supplier' FOR UPDATE");
                        $stmtSup->execute([':id' => $sup_id]);
                        $supDebt = $stmtSup->fetchColumn();
                        if ($supDebt === false) {
                            throw new Exception('አቅራቢው አልተገኘም');
                        }
                        if ((float)$supDebt <= 0 || $amt > (float)$supDebt + 0.005) {
                            throw new Exception('የሚከፈለው መጠን ከአቅራቢው ቀሪ ዕዳ ይበልጣል');
                        }
                        $stmtAcc = $pdo->prepare("SELECT current_balance FROM financial_accounts WHERE id = :id FOR UPDATE");
                        $stmtAcc->execute([':id' => $acc_id]);
                        $accBal = $stmtAcc->fetchColumn();
                        if ($accBal === false || (float)$accBal < $amt) {
                            throw new Exception('በተመረጠው አካውንት ውስጥ በቂ ሂሳብ የለም');
                        }
                        record_payment(
                            $pdo,
                            'supplier_debt_settlement',
                            $tx_uuid,
                            $acc_id,
                            $amt,
                            $pdate,
                            'የተመሳሰለ ለአቅራቢ የተከፈለ ዕዳ: ' . $notes,
                            $user['id'],
                            false
                        );

                        $pdo->prepare("
                            UPDATE contacts
                            SET outstanding_balance = GREATEST(0, ROUND(outstanding_balance - :amt, 2)), updated_at = NOW()
                            WHERE id = :sid
                        ")->execute([':amt' => $amt, ':sid' => $sup_id]);

                        apply_supplier_payment_to_purchases($pdo, $sup_id, $amt);
                    }
                }
                $synced_uuids[] = $tx_uuid;
            }

            // 4. የስራ ማስኬጃ ወጪ (Operating Expense Sync)
            elseif ($tx_type === 'expense') {
                $stmtCheck = $pdo->prepare("SELECT id FROM expenses WHERE uuid = :uuid");
                $stmtCheck->execute([':uuid' => $tx_uuid]);
                if (!$stmtCheck->fetch()) {
                    if ((float)($payload['amount'] ?? 0) <= 0 || (int)($payload['category_id'] ?? 0) <= 0 || (int)($payload['account_id'] ?? 0) <= 0) {
                        throw new Exception('የወጪ መጠን፣ ምድብ ወይም አካውንት ትክክል አይደለም');
                    }
                    $stmtExp = $pdo->prepare("
                        INSERT INTO expenses (uuid, category_id, account_id, amount, expense_date, department, description, created_by, created_at)
                        VALUES (:uuid, :cat_id, :acc_id, :amt, :edate, 'general', :desc, :created_by, NOW())
                    ");
                    $stmtExp->execute([
                        ':uuid'       => $tx_uuid,
                        ':cat_id'     => $payload['category_id'],
                        ':acc_id'     => $payload['account_id'],
                        ':amt'        => $payload['amount'],
                        ':edate'      => $payload['expense_date'] ?? date('Y-m-d H:i:s'),
                        ':desc'       => $payload['description'] ?? '',
                        ':created_by' => $user['id']
                    ]);
                    record_payment(
                        $pdo,
                        'expense',
                        $tx_uuid,
                        (int)$payload['account_id'],
                        (float)$payload['amount'],
                        $payload['expense_date'] ?? date('Y-m-d H:i:s'),
                        'የተመሳሰለ ወጪ: ' . ($payload['description'] ?? ''),
                        $user['id'],
                        false
                    );
                }
                $synced_uuids[] = $tx_uuid;
            }

            // 5. ገንዘብ መውጣት (Withdrawal Sync)
            elseif ($tx_type === 'withdrawal') {
                $stmtCheck = $pdo->prepare("SELECT id FROM withdrawals WHERE uuid = :uuid");
                $stmtCheck->execute([':uuid' => $tx_uuid]);
                if (!$stmtCheck->fetch()) {
                    if ((float)($payload['amount'] ?? 0) <= 0 || (int)($payload['account_id'] ?? 0) <= 0) {
                        throw new Exception('የመውጣት መጠን ወይም አካውንት ትክክል አይደለም');
                    }
                    $stmtWth = $pdo->prepare("
                        INSERT INTO withdrawals (uuid, account_id, amount, withdrawal_date, reason, recipient_name, notes, created_by, created_at)
                        VALUES (:uuid, :acc_id, :amt, :wdate, :reason, :rec, :notes, :created_by, NOW())
                    ");
                    $stmtWth->execute([
                        ':uuid'       => $tx_uuid,
                        ':acc_id'     => $payload['account_id'],
                        ':amt'        => $payload['amount'],
                        ':wdate'      => $payload['withdrawal_date'] ?? date('Y-m-d H:i:s'),
                        ':reason'     => $payload['reason'] ?? '',
                        ':rec'        => $payload['recipient_name'] ?? '',
                        ':notes'      => $payload['notes'] ?? '',
                        ':created_by' => $user['id']
                    ]);
                    record_payment(
                        $pdo,
                        'withdrawal',
                        $tx_uuid,
                        (int)$payload['account_id'],
                        (float)$payload['amount'],
                        $payload['withdrawal_date'] ?? date('Y-m-d H:i:s'),
                        'የተመሳሰለ ገንዘብ መውጣት ለ ' . ($payload['recipient_name'] ?? ''),
                        $user['id'],
                        false
                    );
                }
                $synced_uuids[] = $tx_uuid;
            }

            // 7. አዲስ ደንበኛ መመዝገብ (Customer Creation Sync)

            // አዲስ ምርት/ግብዓት (ከመስመር ውጭ የተፈጠረ)
            elseif ($tx_type === 'create_product') {
                $name_am = trim((string)($payload['name_am'] ?? ''));
                $name_en = trim((string)($payload['name_en'] ?? '')) ?: $name_am;
                $category_id = (int)($payload['category_id'] ?? 0);
                $kind = in_array($payload['product_kind'] ?? '', ['sale', 'ingredient'], true) ? $payload['product_kind'] : 'ingredient';
                $sprice = $kind === 'sale' ? (float)($payload['selling_price'] ?? 0) : 0.0;
                if ($name_am === '' || $category_id <= 0) {
                    throw new Exception('የምርት ስም ወይም ምድብ አልተገኘም');
                }
                if ($kind === 'sale' && $sprice <= 0) {
                    throw new Exception('የሽያጭ ምርት የመሸጫ ዋጋ ማስገባት አለበት');
                }
                // ቀድሞ ካለ (ድግግሞሽ ወይም ሌላ ሰው ፈጥሮታል) — synced ይቆጠራል፣ ወረፋው ይጸዳል
                $dup = $pdo->prepare("SELECT id FROM products WHERE (uuid = :uuid) OR (name_am = :n AND product_kind = :k AND is_active = 1) LIMIT 1");
                $dup->execute([':uuid' => $tx_uuid, ':n' => $name_am, ':k' => $kind]);
                if (!$dup->fetch()) {
                    $pdo->prepare("
                        INSERT INTO products (uuid, name_en, name_am, category_id, unit, purchase_cost, production_cost,
                            selling_price, product_kind, track_stock, min_stock_level, source, has_expiry, is_active, created_at)
                        VALUES (:uuid, :name_en, :name_am, :cat_id, :unit, :pcost, 0.00,
                            :sprice, :kind, :track, :min_stock, 'company', 0, 1, NOW())
                    ")->execute([
                        ':uuid' => $tx_uuid, ':name_en' => $name_en, ':name_am' => $name_am,
                        ':cat_id' => $category_id, ':unit' => trim((string)($payload['unit'] ?? 'piece')) ?: 'piece',
                        ':pcost' => (float)($payload['purchase_cost'] ?? 0), ':sprice' => $sprice, ':kind' => $kind,
                        ':track' => !empty($payload['track_stock']) ? 1 : 0,
                        ':min_stock' => (float)($payload['min_stock_level'] ?? 0)
                    ]);
                    $new_id = (int)$pdo->lastInsertId();
                    $opening = (float)($payload['opening_stock'] ?? 0);
                    if ($opening > 0) {
                        record_stock_movement($pdo, $new_id, 'opening', $opening, null, $company_loc_id,
                            (float)($payload['purchase_cost'] ?? 0), null, 'የመክፈቻ ክምችት (ከመስመር ውጭ)', $user['id']);
                    }
                    log_audit($user['id'], 'PRODUCT_CREATE', 'products', (string)$new_id, null, $payload);
                }
                $synced_uuids[] = $tx_uuid;
            }

            // እቃ ማስገባት (ከመስመር ውጭ Receive Stock)
            elseif ($tx_type === 'receive_stock') {
                $stmtIdem = $pdo->prepare("SELECT id FROM stock_movements WHERE reference_id = :ref AND movement_type = 'purchase' LIMIT 1");
                $stmtIdem->execute([':ref' => $tx_uuid]);
                if (!$stmtIdem->fetch()) {
                    $product_id = (int)($payload['product_id'] ?? 0);
                    $quantity = round((float)($payload['quantity'] ?? 0), 3);
                    $unit_cost = round((float)($payload['unit_cost'] ?? 0), 2);
                    $mode = in_array($payload['payment_mode'] ?? '', ['paid', 'credit', 'stock_only'], true) ? $payload['payment_mode'] : 'stock_only';
                    $account_id = (int)($payload['account_id'] ?? 0);
                    $supplier_id = !empty($payload['supplier_id']) ? (int)$payload['supplier_id'] : null;
                    $notes = trim((string)($payload['notes'] ?? ''));
                    $receive_date = trim((string)($payload['receive_date'] ?? '')) ?: date('Y-m-d H:i:s');
                    if ($product_id <= 0 || $quantity <= 0) {
                        throw new Exception('ምርት ወይም ብዛት ትክክል አይደለም');
                    }
                    if ($mode !== 'stock_only' && is_day_closed($pdo, $receive_date)) {
                        throw new Exception(day_closed_message(day_closed_day($receive_date)));
                    }
                    $stmtProd = $pdo->prepare("SELECT id, name_am, unit, purchase_cost FROM products WHERE id = :id AND is_active = 1");
                    $stmtProd->execute([':id' => $product_id]);
                    $prod = $stmtProd->fetch();
                    if (!$prod) {
                        throw new Exception('ምርቱ አልተገኘም (id ' . $product_id . ')');
                    }
                    if ($unit_cost <= 0) {
                        $unit_cost = (float)$prod['purchase_cost'];
                    }
                    $total_cost = round($quantity * $unit_cost, 2);
                    if ($mode === 'paid' && ($total_cost <= 0 || $account_id <= 0)) {
                        throw new Exception('በጥሬ/ባንክ ለመግዛት ዋጋ እና አካውንት ያስፈልጋል');
                    }
                    if ($mode === 'credit' && ($total_cost <= 0 || !$supplier_id)) {
                        throw new Exception('በዱቤ ለመቀበል ዋጋ እና አቅራቢ ያስፈልጋል');
                    }
                    if ($mode === 'paid' || $mode === 'credit') {
                        if ($mode === 'paid') {
                            $stmtAcc = $pdo->prepare("SELECT current_balance, name_am FROM financial_accounts WHERE id = :id FOR UPDATE");
                            $stmtAcc->execute([':id' => $account_id]);
                            $accRow = $stmtAcc->fetch();
                            if (!$accRow) {
                                throw new Exception('የክፍያ አካውንቱ አልተገኘም');
                            }
                            if ((float)$accRow['current_balance'] < $total_cost) {
                                throw new Exception('በ ' . ($accRow['name_am'] ?? 'አካውንት') . ' ውስጥ በቂ ሂሳብ የለም');
                            }
                        }
                        $pdo->prepare("
                            INSERT INTO purchases (uuid, supplier_id, purchase_date, total_amount, additional_cost,
                                grand_total, paid_amount, unpaid_balance, payment_status, payment_account_id, notes, created_by, created_at)
                            VALUES (:uuid, :sup_id, :pdate, :tot, 0.00, :gtot, :paid, :unpaid, :pstatus, :acc_id, :notes, :uid, NOW())
                        ")->execute([
                            ':uuid' => $tx_uuid, ':sup_id' => $supplier_id, ':pdate' => $receive_date,
                            ':tot' => $total_cost, ':gtot' => $total_cost,
                            ':paid' => $mode === 'paid' ? $total_cost : 0.0,
                            ':unpaid' => $mode === 'credit' ? $total_cost : 0.0,
                            ':pstatus' => $mode === 'paid' ? 'paid' : 'credit',
                            ':acc_id' => $mode === 'paid' ? $account_id : null,
                            ':notes' => $notes !== '' ? $notes : ('እቃ አስገብተዋል: ' . $prod['name_am']),
                            ':uid' => $user['id']
                        ]);
                        $purchase_id = (int)$pdo->lastInsertId();
                        $pdo->prepare("
                            INSERT INTO purchase_items (uuid, purchase_id, product_id, location_id, quantity, unit, unit_price, total_price)
                            VALUES (:uuid, :pid, :prod_id, :loc, :qty, :unit, :uprice, :tprice)
                        ")->execute([
                            ':uuid' => 'pi-' . bin2hex(random_bytes(8)), ':pid' => $purchase_id,
                            ':prod_id' => $product_id, ':loc' => $company_loc_id, ':qty' => $quantity,
                            ':unit' => $prod['unit'] ?? 'piece', ':uprice' => $unit_cost, ':tprice' => $total_cost
                        ]);
                        if ($mode === 'paid') {
                            record_payment($pdo, 'purchase', $tx_uuid, $account_id, $total_cost, $receive_date,
                                'የእቃ ግዢ ክፍያ: ' . $prod['name_am'], $user['id'], false);
                        } else {
                            $pdo->prepare("UPDATE contacts SET outstanding_balance = outstanding_balance + :amt, updated_at = NOW() WHERE id = :id")
                                ->execute([':amt' => $total_cost, ':id' => $supplier_id]);
                        }
                    }
                    record_stock_movement($pdo, $product_id, 'purchase', $quantity, null, $company_loc_id,
                        $unit_cost, $tx_uuid, $notes !== '' ? $notes : 'እቃ አስገብተዋል (ከመስመር ውጭ)', $user['id']);
                    if ($unit_cost > 0) {
                        update_weighted_average_cost($pdo, $product_id, $quantity, $unit_cost);
                    }
                }
                $synced_uuids[] = $tx_uuid;
            }

            elseif ($tx_type === 'create_customer') {
                $name = trim($payload['name'] ?? '');
                $phone = trim($payload['phone'] ?? '');
                $address = trim($payload['address'] ?? '');
                if (!empty($name)) {
                    $stmtCheck = $pdo->prepare("SELECT id FROM contacts WHERE name = :name AND type = 'customer'");
                    $stmtCheck->execute([':name' => $name]);
                    if (!$stmtCheck->fetch()) {
                        $pdo->prepare("INSERT INTO contacts (uuid, type, name, phone, address, outstanding_balance, created_at) VALUES (:uuid, 'customer', :name, :phone, :addr, 0, NOW())")
                            ->execute([':uuid' => $tx_uuid, ':name' => $name, ':phone' => $phone, ':addr' => $address]);
                    }
                }
                $synced_uuids[] = $tx_uuid;
            }
            else {
                throw new Exception('ያልታወቀ የግብይት ዓይነት: ' . $tx_type);
            }
            $pdo->exec('RELEASE SAVEPOINT sync_tx');
        } catch (Exception $txEx) {
            try {
                $pdo->exec('ROLLBACK TO SAVEPOINT sync_tx');
                $pdo->exec('RELEASE SAVEPOINT sync_tx');
            } catch (Exception $spEx) {
                error_log('Sync savepoint rollback failed: ' . $spEx->getMessage());
            }
            $errors[] = ['uuid' => $tx_uuid, 'error' => $txEx->getMessage()];
        }
    }

    if (!empty($device_uuid)) {
        $pdo->prepare("UPDATE devices SET last_sync_at = NOW() WHERE device_uuid = :duuid")->execute([':duuid' => $device_uuid]);
    }

    $pdo->commit();
} catch (Exception $e) {
    $pdo->rollBack();
    send_error('ማመሳሰል አልተሳካም: ' . $e->getMessage());
}

// ወቅታዊ መረጃዎችን ማምጣት
$latest_products = $pdo->query("
    SELECT p.*, COALESCE((SELECT SUM(sl.quantity) FROM stock_levels sl WHERE sl.product_id = p.id), 0) as total_stock
    FROM products p
    WHERE p.is_active = 1
")->fetchAll();

$latest_accounts = $pdo->query("SELECT * FROM financial_accounts WHERE is_active = 1")->fetchAll();
$latest_contacts = $pdo->query("SELECT * FROM contacts")->fetchAll();

send_success('የማመሳሰል ሂደት ተጠናቋል', [
    'synced_uuids' => $synced_uuids,
    'errors'       => $errors,
    'server_state' => [
        'products'  => $latest_products,
        'accounts'  => $latest_accounts,
        'contacts'  => $latest_contacts,
        'synced_at' => date('Y-m-d H:i:s')
    ]
]);
