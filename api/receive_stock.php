<?php
/**
 * ተክሉ ምግብ ቤት — አዲስ እቃ መቀበያ / ግዢ API (Receive Stock & Purchase)
 * አዲስ ዕቃ (መጠጥ፣ ምርት፣ ግብዓት) ሲመጣ፡
 *   - 'paid': ከጥሬ ገንዘብ/ባንክ ተከፍሎ ስቶክ ይጨምራል (ያለ Double-Counting)
 *   - 'credit': በዱቤ ከአቅራቢ ዕዳ ጨምሮ ስቶክ ይጨምራል
 *   - 'stock_only': ገንዘብ ሳይነካ ስቶክ ብቻ ይጨምራል
 */

declare(strict_types=1);

require_once __DIR__ . '/../config/db.php';
require_once __DIR__ . '/../helpers/response.php';
require_once __DIR__ . '/../helpers/auth.php';
require_once __DIR__ . '/../helpers/accounting.php';
require_once __DIR__ . '/../helpers/audit.php';
require_once __DIR__ . '/../helpers/ethiopian_date.php';

$user = get_authenticated_user();
$pdo = get_db_connection();
$action = $_GET['action'] ?? ($_SERVER['REQUEST_METHOD'] === 'POST' ? 'create' : 'list');

if ($action === 'list') {
    if (!check_permission($user, 'stock_view')) {
        send_error('የክምችት ገቢ ዝርዝር ለማየት ፈቃድ የለዎትም', 403);
    }
    $stmt = $pdo->query("
        SELECT sm.id, sm.uuid, sm.product_id, sm.quantity, sm.unit_cost, sm.total_cost,
               sm.reason, sm.created_at, p.name_am AS product_name, p.unit,
               u.full_name AS staff_name
        FROM stock_movements sm
        JOIN products p ON p.id = sm.product_id
        LEFT JOIN users u ON u.id = sm.authorized_by
        WHERE sm.movement_type IN ('purchase', 'opening')
        ORDER BY sm.created_at DESC, sm.id DESC
        LIMIT 30
    ");
    $rows = $stmt->fetchAll();
    foreach ($rows as &$r) {
        $r['quantity']   = (float)$r['quantity'];
        $r['unit_cost']  = (float)$r['unit_cost'];
        $r['total_cost'] = (float)$r['total_cost'];
        $r['eth_date']   = get_ethiopian_date($r['created_at'])['formatted'];
    }
    send_success('የቅርብ ጊዜ የገቡ እቃዎች', ['receives' => $rows]);
}

if ($action === 'create') {
    if (!check_permission($user, 'receiving')) {
        send_error('አዲስ እቃ ለመቀበል ፈቃድ የለዎትም', 403);
    }
    $data = get_request_data();
    $uuid         = $data['uuid'] ?? ('rcv-' . bin2hex(random_bytes(8)));
    $product_id   = (int)($data['product_id'] ?? 0);
    $quantity     = round((float)($data['quantity'] ?? 0.0), 3);
    $unit_cost    = round((float)($data['unit_cost'] ?? 0.0), 2);
    $payment_mode = $data['payment_mode'] ?? 'stock_only'; // 'paid' | 'credit' | 'stock_only'
    $account_id   = !empty($data['account_id']) ? (int)$data['account_id'] : 0;
    $supplier_id  = !empty($data['supplier_id']) ? (int)$data['supplier_id'] : null;
    $notes        = trim((string)($data['notes'] ?? ''));

    if ($product_id <= 0 || $quantity <= 0) {
        send_error('እባክዎ ምርት እና ከ 0 የሚበልጥ ብዛት ያስገቡ');
    }
    if ($unit_cost < 0) {
        send_error('የአንዱ ዋጋ ከ 0 ማነስ የለበትም');
    }
    if (!in_array($payment_mode, ['paid', 'credit', 'stock_only'], true)) {
        send_error('የክፍያ አይነት ትክክል አይደለም');
    }

    $total_cost = round($quantity * $unit_cost, 2);
    if ($payment_mode === 'paid') {
        if ($total_cost <= 0 || $account_id <= 0) {
            send_error('በጥሬ/ባንክ ለመግዛት የአንዱ ዋጋ (> 0) እና የክፍያ አካውንት መምረጥ ግዴታ ነው');
        }
    } elseif ($payment_mode === 'credit') {
        if ($total_cost <= 0 || !$supplier_id) {
            send_error('በዱቤ ለመቀበል የአንዱ ዋጋ (> 0) እና አቅራቢ መምረጥ ግዴታ ነው');
        }
    }

    $receive_date = date('Y-m-d H:i:s');
    if ($payment_mode !== 'stock_only') {
        assert_day_not_closed($pdo, $receive_date);
    }

    // Idempotency check
    $stmtIdem = $pdo->prepare("SELECT id FROM stock_movements WHERE reference_id = :ref AND movement_type = 'purchase' LIMIT 1");
    $stmtIdem->execute([':ref' => $uuid]);
    if ($stmtIdem->fetch()) {
        send_success('ይህ የእቃ ገቢ ቀድሞ ተመዝግቧል (Idempotent)', ['uuid' => $uuid]);
    }

    // Fetch product
    $stmtProd = $pdo->prepare("SELECT id, name_am, unit, purchase_cost FROM products WHERE id = :id AND is_active = 1");
    $stmtProd->execute([':id' => $product_id]);
    $prod = $stmtProd->fetch();
    if (!$prod) {
        send_error('ምርቱ አልተገኘም', 404);
    }
    if ($unit_cost <= 0) {
        $unit_cost = (float)$prod['purchase_cost'];
        $total_cost = round($quantity * $unit_cost, 2);
    }

    $loc_id = 1;
    $pdo->beginTransaction();
    try {
        $purchase_uuid = $uuid;
        if ($payment_mode === 'paid' || $payment_mode === 'credit') {
            $paid_amount = ($payment_mode === 'paid') ? $total_cost : 0.00;
            $unpaid_bal  = ($payment_mode === 'credit') ? $total_cost : 0.00;
            $p_status    = ($payment_mode === 'paid') ? 'paid' : 'credit';

            if ($payment_mode === 'paid') {
                $stmtAcc = $pdo->prepare("SELECT current_balance, name_am FROM financial_accounts WHERE id = :id FOR UPDATE");
                $stmtAcc->execute([':id' => $account_id]);
                $accRow = $stmtAcc->fetch();
                if (!$accRow) {
                    throw new Exception('የክፍያ አካውንቱ አልተገኘም');
                }
                if ((float)$accRow['current_balance'] < $total_cost) {
                    throw new Exception(sprintf(
                        'በ %s አካውንት ውስጥ በቂ ሂሳብ የለም! ያለው: %.2f ETB',
                        $accRow['name_am'] ?? 'አካውንት',
                        (float)$accRow['current_balance']
                    ));
                }
            } else {
                $stmtSup = $pdo->prepare("SELECT id FROM contacts WHERE id = :id AND type = 'supplier' FOR UPDATE");
                $stmtSup->execute([':id' => $supplier_id]);
                if (!$stmtSup->fetch()) {
                    throw new Exception('የተመረጠው አቅራቢ አልተገኘም');
                }
            }

            $stmtPur = $pdo->prepare("
                INSERT INTO purchases (
                    uuid, supplier_id, purchase_date, total_amount, additional_cost,
                    grand_total, paid_amount, unpaid_balance, payment_status,
                    payment_account_id, notes, created_by, created_at
                ) VALUES (
                    :uuid, :sup_id, :pdate, :tot, 0.00,
                    :gtot, :paid, :unpaid, :pstatus,
                    :acc_id, :notes, :uid, NOW()
                )
            ");
            $stmtPur->execute([
                ':uuid'    => $purchase_uuid,
                ':sup_id'  => $supplier_id,
                ':pdate'   => $receive_date,
                ':tot'     => $total_cost,
                ':gtot'    => $total_cost,
                ':paid'    => $paid_amount,
                ':unpaid'  => $unpaid_bal,
                ':pstatus' => $p_status,
                ':acc_id'  => $payment_mode === 'paid' ? $account_id : null,
                ':notes'   => $notes !== '' ? $notes : ('እቃ ገባ: ' . $prod['name_am']),
                ':uid'     => $user['id'],
            ]);
            $purchase_id = (int)$pdo->lastInsertId();

            $stmtPi = $pdo->prepare("
                INSERT INTO purchase_items (uuid, purchase_id, product_id, location_id, quantity, unit, unit_price, total_price)
                VALUES (:uuid, :pid, :prod_id, :loc, :qty, :unit, :uprice, :tprice)
            ");
            $stmtPi->execute([
                ':uuid'    => 'pi-' . bin2hex(random_bytes(8)),
                ':pid'     => $purchase_id,
                ':prod_id' => $product_id,
                ':loc'     => $loc_id,
                ':qty'     => $quantity,
                ':unit'    => $prod['unit'] ?? 'piece',
                ':uprice'  => $unit_cost,
                ':tprice'  => $total_cost,
            ]);

            if ($payment_mode === 'paid') {
                record_payment(
                    $pdo,
                    'purchase',
                    $purchase_uuid,
                    $account_id,
                    $total_cost,
                    $receive_date,
                    'የእቃ ግዢ ክፍያ: ' . $prod['name_am'] . ' (' . $quantity . ')',
                    $user['id'],
                    false
                );
            } else {
                $stmtDebt = $pdo->prepare("UPDATE contacts SET outstanding_balance = outstanding_balance + :amt, updated_at = NOW() WHERE id = :id");
                $stmtDebt->execute([':amt' => $total_cost, ':id' => $supplier_id]);
            }
        }

        $reasonLabel = $notes !== '' ? $notes : ('አዲስ እቃ ገባ (' . $payment_mode . ')');
        record_stock_movement(
            $pdo,
            $product_id,
            'purchase',
            $quantity,
            null,
            $loc_id,
            $unit_cost,
            $purchase_uuid,
            $reasonLabel,
            $user['id']
        );

        if ($unit_cost > 0) {
            update_weighted_average_cost($pdo, $product_id, $quantity, $unit_cost);
        }

        $pdo->commit();
        log_audit($user['id'], 'STOCK_RECEIVE', 'products', (string)$product_id, null, [
            'product_name' => $prod['name_am'],
            'quantity'     => $quantity,
            'unit_cost'    => $unit_cost,
            'total_cost'   => $total_cost,
            'payment_mode' => $payment_mode,
        ]);

        send_success('አዲሱ እቃ በተሳካ ሁኔታ ገብቷል', [
            'uuid'       => $purchase_uuid,
            'quantity'   => $quantity,
            'total_cost' => $total_cost,
        ], 201);
    } catch (Exception $e) {
        $pdo->rollBack();
        send_error('እቃውን መመዝገብ አልተሳካም: ' . $e->getMessage());
    }
}

send_error('ያልታወቀ ክንውን', 404);
