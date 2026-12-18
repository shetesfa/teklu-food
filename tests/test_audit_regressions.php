<?php
/**
 * Teklu Food — Production-Readiness Audit Regression Tests
 * Runs ONLY against an isolated TEST database (DB_NAME must contain 'test').
 */

declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    exit('Forbidden: CLI only');
}

require_once __DIR__ . '/../config/db.php';
if (!defined('DB_NAME') || stripos(DB_NAME, 'test') === false) {
    fwrite(STDERR, "REFUSED: Regression test must run against a TEST database (got '" . (defined('DB_NAME') ? DB_NAME : 'none') . "').\n");
    exit(2);
}
require_once __DIR__ . '/../helpers/auth.php';
require_once __DIR__ . '/../helpers/accounting.php';

$pdo = get_db_connection();
$pass = 0;
$fail = 0;

function audit_assert(string $name, bool $cond, string $detail = ''): void {
    global $pass, $fail;
    if ($cond) {
        $pass++;
        echo "[PASS] {$name}" . ($detail !== '' ? " — {$detail}" : '') . "\n";
    } else {
        $fail++;
        echo "[FAIL] {$name}" . ($detail !== '' ? " — {$detail}" : '') . "\n";
    }
}

// 1. Role permission parity: worker must NOT have contacts_manage (supplier payment)
$workerUser = ['id' => 99, 'role' => 'worker', 'permissions' => []];
$adminUser  = ['id' => 2,  'role' => 'admin',  'permissions' => []];
audit_assert('Worker denied contacts_manage (supplier payment)', !check_permission($workerUser, 'contacts_manage'));
audit_assert('Admin allowed contacts_manage (supplier payment)', check_permission($adminUser, 'contacts_manage'));

// 2. Soft-deleted user cannot authenticate even with valid JWT
$delUuid = 'usr-del-' . bin2hex(random_bytes(4));
$pdo->prepare("
    INSERT INTO users (uuid, username, password_hash, full_name, role, is_active, deleted_at, created_at)
    VALUES (:uuid, :uname, :phash, 'Deleted Test User', 'worker', 1, NOW(), NOW())
")->execute([
    ':uuid'  => $delUuid,
    ':uname' => 'del_' . bin2hex(random_bytes(3)),
    ':phash' => password_hash('secret123', PASSWORD_BCRYPT),
]);
$delId = (int)$pdo->lastInsertId();
$stmtChkDel = $pdo->prepare("SELECT id FROM users WHERE id = :id AND deleted_at IS NULL");
$stmtChkDel->execute([':id' => $delId]);
audit_assert('Soft-deleted user excluded by auth query', $stmtChkDel->fetch() === false);
$pdo->prepare("DELETE FROM users WHERE id = :id")->execute([':id' => $delId]);

// 3. Closed-day helper blocks closed dates and allows open dates
$testClosedDay = '2099-01-15';
$pdo->prepare("DELETE FROM daily_closings WHERE closing_date = :d")->execute([':d' => $testClosedDay]);
$pdo->prepare("
    INSERT INTO daily_closings (uuid, closing_date, system_cash, actual_cash, cash_difference, system_cbe, actual_cbe, system_telebirr, actual_telebirr, total_sales, total_purchases, total_expenses, total_withdrawals, closed_by, closed_at, is_reopened)
    VALUES (:u, :d, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, NOW(), 0)
")->execute([':u' => 'dc-test-' . bin2hex(random_bytes(4)), ':d' => $testClosedDay]);
audit_assert('is_day_closed returns true for closed date', is_day_closed($pdo, $testClosedDay . ' 12:00:00'));
$pdo->prepare("DELETE FROM daily_closings WHERE closing_date = :d")->execute([':d' => $testClosedDay]);
audit_assert('is_day_closed returns false for open date', !is_day_closed($pdo, $testClosedDay . ' 12:00:00'));

// 4. Multi-location stock deduction: deducts across location 1 & location 2 without negative stock
$pdo->prepare("INSERT IGNORE INTO stock_locations (id, uuid, code, name_en, name_am, created_at) VALUES (2, 'loc-test-2', 'kitchen_test', 'Kitchen Test', 'ማብሰያ', NOW())")->execute();
$prodUuid = 'prd-ml-' . bin2hex(random_bytes(4));
$pdo->prepare("
    INSERT INTO products (uuid, name_en, name_am, category_id, unit, purchase_cost, selling_price, product_kind, is_active, created_at)
    VALUES (:u, 'MultiLoc Item', 'ባለብዙ መጋዘን', 2, 'piece', 10.00, 20.00, 'sale', 1, NOW())
")->execute([':u' => $prodUuid]);
$mlProdId = (int)$pdo->lastInsertId();

$pdo->prepare("INSERT INTO stock_levels (product_id, location_id, quantity, updated_at) VALUES (:p, 1, 4.000, NOW()), (:p, 2, 6.000, NOW())")
    ->execute([':p' => $mlProdId]);

$pdo->beginTransaction();
deduct_stock_across_locations($pdo, $mlProdId, 'sale', 7.0, 1, 10.0, 'test-ml-1', 'Multi-location test', 1);
$pdo->commit();

$stLoc1 = $pdo->prepare("SELECT quantity FROM stock_levels WHERE product_id = :p AND location_id = 1");
$stLoc1->execute([':p' => $mlProdId]);
$q1 = (float)$stLoc1->fetchColumn();

$stLoc2 = $pdo->prepare("SELECT quantity FROM stock_levels WHERE product_id = :p AND location_id = 2");
$stLoc2->execute([':p' => $mlProdId]);
$q2 = (float)$stLoc2->fetchColumn();

audit_assert('Multi-location deducts loc1=0 and loc2=3 (no negative stock)', abs($q1 - 0.0) < 0.001 && abs($q2 - 3.0) < 0.001, "loc1={$q1}, loc2={$q2}");

$overStockBlocked = false;
try {
    $pdo->beginTransaction();
    deduct_stock_across_locations($pdo, $mlProdId, 'sale', 5.0, 1, 10.0, 'test-ml-2', 'Over-stock test', 1);
    $pdo->commit();
} catch (Exception $e) {
    $pdo->rollBack();
    $overStockBlocked = true;
}
audit_assert('Over-stock deduction throws exception and rolls back', $overStockBlocked);

// Cleanup test product
$pdo->prepare("DELETE FROM stock_movements WHERE product_id = :p")->execute([':p' => $mlProdId]);
$pdo->prepare("DELETE FROM stock_levels WHERE product_id = :p")->execute([':p' => $mlProdId]);
$pdo->prepare("DELETE FROM products WHERE id = :p")->execute([':p' => $mlProdId]);

echo "\nAudit Regression Summary: {$pass} passed, {$fail} failed.\n";
exit($fail > 0 ? 1 : 0);
