<?php
/**
 * ተክሉ ምግብ ቤት (Teklu Restaurant Management)
 * አቅራቢዎች፣ ደንበኞች እና የአቅራቢ ሂሳብ መግለጫ API
 */

declare(strict_types=1);

require_once __DIR__ . '/../config/db.php';
require_once __DIR__ . '/../helpers/response.php';
require_once __DIR__ . '/../helpers/auth.php';
require_once __DIR__ . '/../helpers/accounting.php';
require_once __DIR__ . '/../helpers/audit.php';

$user = get_authenticated_user();
$pdo = get_db_connection();
$action = $_GET['action'] ?? 'list';

// 1. የእውቂያዎች ዝርዝር (አቅራቢዎች እና ደንበኞች)
// worker + admin_worker: የተጠየቀውን type ያገኛሉ (receiving የሚያስፈልገው
// የአቅራቢ ስሞች ጨምሮ) — ግን outstanding_balance አያዩም።
// super_admin + admin: ሙሉ ዝርዝር ከ balance ጋር።
if ($action === 'list') {
    $role = normalize_role($user['role'] ?? '');
    $stripBalance = in_array($role, ['worker', 'admin_worker'], true);
    $type = $_GET['type'] ?? null;
    $sql = "SELECT * FROM contacts WHERE 1=1";
    $params = [];
    if ($type && in_array($type, ['customer', 'supplier'], true)) {
        $sql .= " AND type = :type";
        $params[':type'] = $type;
    }
    $sql .= " ORDER BY name ASC";
    $stmt = $pdo->prepare($sql);
    $stmt->execute($params);
    $contacts = $stmt->fetchAll();
    foreach ($contacts as &$c) {
        if ($stripBalance) {
            unset($c['outstanding_balance']);
        } else {
            $c['outstanding_balance'] = (float)$c['outstanding_balance'];
        }
    }

    send_success('የእውቂያዎች ዝርዝር', ['contacts' => $contacts]);
}

// 2. የአቅራቢ ሙሉ የሂሳብ ዝርዝር እና ታሪክ (Supplier Account Details & History / Statement)
// — super_admin + admin ብቻ
if ($action === 'supplier_statement') {
    require_admin($user);
    $supplier_id = (int)($_GET['supplier_id'] ?? 0);
    if ($supplier_id <= 0) {
        send_error('የአቅራቢ መለያ አልተገለጸም');
    }

    // የአቅራቢ መረጃ
    $stmtSup = $pdo->prepare("SELECT * FROM contacts WHERE id = :id AND type = 'supplier'");
    $stmtSup->execute([':id' => $supplier_id]);
    $supplier = $stmtSup->fetch();
    if (!$supplier) {
        send_error('አቅራቢው አልተገኘም');
    }
    $supplier['outstanding_balance'] = (float)$supplier['outstanding_balance'];

    // 1. ሁሉም የእቃ ርክክቦች (Purchases / Goods Receipts)
    $stmtPurchases = $pdo->prepare("
        SELECT 
            p.*,
            u.full_name as receiver_name,
            fa.name_am as payment_account_name_am
        FROM purchases p
        LEFT JOIN financial_accounts fa ON p.payment_account_id = fa.id
        JOIN users u ON p.created_by = u.id
        WHERE p.supplier_id = :sid
        ORDER BY p.purchase_date DESC, p.id DESC
    ");
    $stmtPurchases->execute([':sid' => $supplier_id]);
    $purchases = $stmtPurchases->fetchAll();

    // የእያንዳንዱ ርክክብ እቃዎች
    $purchaseIds = array_column($purchases, 'id');
    $itemsByPurchase = [];
    $totalGoodsUnitsReceived = 0.0;
    $totalPurchaseAmount = 0.0;

    if (!empty($purchaseIds)) {
        $placeholders = implode(',', array_fill(0, count($purchaseIds), '?'));
        $stmtItems = $pdo->prepare("
            SELECT pi.*, pr.name_am as product_name_am, pr.name_en as product_name_en
            FROM purchase_items pi
            JOIN products pr ON pi.product_id = pr.id
            WHERE pi.purchase_id IN ($placeholders)
            ORDER BY pi.id ASC
        ");
        $stmtItems->execute($purchaseIds);
        foreach ($stmtItems->fetchAll() as $it) {
            $it['quantity'] = (float)$it['quantity'];
            $it['unit_price'] = (float)$it['unit_price'];
            $it['total_price'] = (float)$it['total_price'];
            $itemsByPurchase[$it['purchase_id']][] = $it;
            $totalGoodsUnitsReceived += $it['quantity'];
        }
    }

    foreach ($purchases as &$p) {
        $p['total_amount'] = (float)$p['total_amount'];
        $p['additional_cost'] = (float)$p['additional_cost'];
        $p['grand_total'] = (float)$p['grand_total'];
        $p['paid_amount'] = (float)$p['paid_amount'];
        $p['unpaid_balance'] = (float)$p['unpaid_balance'];
        $p['items'] = $itemsByPurchase[$p['id']] ?? [];
        $totalPurchaseAmount += $p['grand_total'];
    }

    // 2. ሁሉም የክፍያ ግብይቶች (Payments)
    // ሀ. በርክክብ ወቅት የተከፈሉ ክፍያዎች
    // ለ. በኋላ ላይ የተፈጸሙ የተናጠል ክፍያዎች (supplier_debt_settlement)
    $stmtPayments = $pdo->prepare("
        SELECT 
            p.*,
            fa.name_am as account_name_am,
            fa.code as account_code,
            u.full_name as paid_by_name
        FROM payments p
        JOIN financial_accounts fa ON p.account_id = fa.id
        JOIN users u ON p.created_by = u.id
        WHERE (
            (p.transaction_type = 'purchase' AND p.reference_id IN (
                SELECT uuid FROM purchases WHERE supplier_id = :sid1
            ))
            OR 
            (p.transaction_type = 'supplier_debt_settlement' AND p.reference_id LIKE :ref_prefix)
        )
        ORDER BY p.payment_date DESC, p.id DESC
    ");
    $stmtPayments->execute([
        ':sid1'       => $supplier_id,
        ':ref_prefix' => 'sup-pay-' . $supplier_id . '-%'
    ]);
    $payments = $stmtPayments->fetchAll();

    $totalPaymentsMade = 0.0;
    foreach ($payments as &$py) {
        $py['amount'] = (float)$py['amount'];
        $totalPaymentsMade += $py['amount'];
    }

    send_success('የአቅራቢ ሙሉ የሂሳብ ዝርዝር', [
        'supplier' => $supplier,
        'summary'  => [
            'total_goods_received_units' => $totalGoodsUnitsReceived,
            'total_purchase_amount'      => round($totalPurchaseAmount, 2),
            'total_payments_made'        => round($totalPaymentsMade, 2),
            'outstanding_balance'        => $supplier['outstanding_balance'],
            'total_deliveries_count'     => count($purchases),
            'total_payments_count'       => count($payments)
        ],
        'purchases' => $purchases,
        'payments'  => $payments
    ]);
}

// 3. ለአቅራቢ የተናጠል ክፍያ መፈጸም (Make Payment against Supplier Account) — Admin ብቻ
if ($action === 'make_payment') {
    require_admin($user);
    $data = get_request_data();
    $supplier_id = (int)($data['supplier_id'] ?? 0);
    $account_id = (int)($data['account_id'] ?? 0);
    $amount = (float)($data['amount'] ?? 0.0);
    $payment_date = $data['payment_date'] ?? date('Y-m-d H:i:s');
    $notes = trim($data['notes'] ?? '');

    if ($supplier_id <= 0 || $account_id <= 0 || $amount <= 0) {
        send_error('እባክዎ አቅራቢ፣ የክፍያ አካውንት እና ትክክለኛ የገንዘብ መጠን ያስገቡ');
    }
    assert_day_not_closed($pdo, $payment_date);

    $ref_id = 'sup-pay-' . $supplier_id . '-' . bin2hex(random_bytes(6));

    $pdo->beginTransaction();
    try {
        $stmt = $pdo->prepare("SELECT * FROM contacts WHERE id = :id AND type = 'supplier' FOR UPDATE");
        $stmt->execute([':id' => $supplier_id]);
        $supplier = $stmt->fetch();
        if (!$supplier) {
            throw new Exception('አቅራቢው አልተገኘም');
        }

        $currentDebt = (float)$supplier['outstanding_balance'];
        if ($currentDebt <= 0) {
            throw new Exception('ይህ አቅራቢ ምንም ያልተከፈለ ዕዳ የለበትም');
        }

        if ($amount > $currentDebt + 0.005) {
            throw new Exception('የሚከፈለው መጠን ከቀሪው ዕዳ (' . number_format($currentDebt, 2) . ' ETB) መብለጥ የለበትም');
        }

        $stmtBal = $pdo->prepare("SELECT current_balance, name_am FROM financial_accounts WHERE id = :id FOR UPDATE");
        $stmtBal->execute([':id' => $account_id]);
        $accRow = $stmtBal->fetch();
        if (!$accRow) {
            throw new Exception('የክፍያ አካውንቱ አልተገኘም');
        }
        $accBal = (float)$accRow['current_balance'];
        if ($accBal < $amount) {
            throw new Exception(sprintf('በተመረጠው %s አካውንት ውስጥ በቂ ሂሳብ የለም! ያለው: %s ETB ብቻ ነው', $accRow['name_am'] ?? 'አካውንት', $accBal));
        }

        // 1. ክፍያውን መመዝገብ (ከፋይናንስ አካውንት ይቀንሳል)
        record_payment(
            $pdo,
            'supplier_debt_settlement',
            $ref_id,
            $account_id,
            $amount,
            $payment_date,
            'ለአቅራቢ ' . $supplier['name'] . ' የተከፈለ ዕዳ: ' . $notes,
            $user['id'],
            false // ወጪ ስለሆነ የፋይናንስ አካውንቱ ይቀንሳል
        );

        // 2. የአቅራቢውን ዕዳ መቀነስ (New balance = Outstanding - Paid)
        $newDebt = max(0.0, round($currentDebt - $amount, 2));
        $stmtDebt = $pdo->prepare("
            UPDATE contacts
            SET outstanding_balance = :new_debt, updated_at = NOW()
            WHERE id = :id
        ");
        $stmtDebt->execute([
            ':new_debt' => $newDebt,
            ':id'       => $supplier_id
        ]);

        // 3. በርክክቦች (purchases) ላይ ያልተከፈለ ዕዳን በFIFO መቀነስ
        apply_supplier_payment_to_purchases($pdo, $supplier_id, $amount);

        $pdo->commit();
        log_audit($user['id'], 'SUPPLIER_PAYMENT', 'contacts', (string)$supplier_id, null, $data);

        send_success('ለአቅራቢው ክፍያው በተሳካ ሁኔታ ተፈጽሟል', [
            'supplier_id'         => $supplier_id,
            'supplier_name'       => $supplier['name'],
            'previous_balance'    => $currentDebt,
            'amount_paid'         => $amount,
            'new_balance'         => $newDebt,
            'payment_reference'   => $ref_id
        ]);
    } catch (Exception $e) {
        $pdo->rollBack();
        send_error('ክፍያውን መመዝገብ አልተሳካም: ' . $e->getMessage());
    }
}

// 4. አዲስ እውቂያ መመዝገብ — Admin ብቻ (admin_worker ማየት ብቻ ነው)
if ($action === 'create') {
    if (!check_permission($user, 'contacts_manage')) {
        send_error('አቅራቢ ወይም ደንበኛ ለመመዝገብ ፈቃድ የለዎትም', 403);
    }
    $data = get_request_data();
    $name = trim($data['name'] ?? '');
    $type = $data['type'] ?? 'supplier';
    $phone = trim($data['phone'] ?? '');
    $address = trim($data['address'] ?? '');
    $notes = trim($data['notes'] ?? '');

    if (empty($name) || !in_array($type, ['customer', 'supplier'], true)) {
        send_error('ስም እና ዓይነት (ደንበኛ ወይም አቅራቢ) መምረጥ ግዴታ ነው');
    }

    $uuid = 'cnt-' . bin2hex(random_bytes(8));
    $stmt = $pdo->prepare("
        INSERT INTO contacts (uuid, type, name, phone, address, notes, outstanding_balance, created_at)
        VALUES (:uuid, :type, :name, :phone, :address, :notes, 0.00, NOW())
    ");
    $stmt->execute([
        ':uuid'    => $uuid,
        ':type'    => $type,
        ':name'    => $name,
        ':phone'   => $phone,
        ':address' => $address,
        ':notes'   => $notes
    ]);

    $new_id = (int)$pdo->lastInsertId();
    log_audit($user['id'], 'CONTACT_CREATE', 'contacts', (string)$new_id, null, $data);

    send_success('እውቂያው በተሳካ ሁኔታ ተመዝግቧል', ['contact_id' => $new_id, 'uuid' => $uuid], 201);
}


// 5. እውቂያ ማስተካከል (Update Contact) — Admin ብቻ
if ($action === 'update') {
    if (!check_permission($user, 'contacts_manage')) {
        send_error('እውቂያ ለማስተካከል ፈቃድ የለዎትም', 403);
    }
    $data = get_request_data();
    $id = (int)($data['id'] ?? 0);
    $name = trim($data['name'] ?? '');
    $phone = trim($data['phone'] ?? '');
    $address = trim($data['address'] ?? '');
    $notes = trim($data['notes'] ?? '');
    if ($id <= 0 || $name === '') {
        send_error('ትክክለኛ መለያ እና ስም ያስገቡ');
    }
    $stmtOld = $pdo->prepare("SELECT * FROM contacts WHERE id = :id");
    $stmtOld->execute([':id' => $id]);
    $old = $stmtOld->fetch();
    if (!$old) {
        send_error('እውቂያው አልተገኘም', 404);
    }
    $stmt = $pdo->prepare("UPDATE contacts SET name = :name, phone = :phone, address = :addr, notes = :notes, updated_at = NOW() WHERE id = :id");
    $stmt->execute([':name' => $name, ':phone' => $phone, ':addr' => $address, ':notes' => $notes, ':id' => $id]);
    log_audit($user['id'], 'CONTACT_UPDATE', 'contacts', (string)$id, $old, $data);
    send_success('መረጃው ተስተካክሏል');
}

send_error('ያልታወቀ ክንውን', 404);

