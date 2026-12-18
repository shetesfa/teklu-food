<?php
/**
 * ተክሉ ምግብ ቤት (Teklu Food House)
 * የቅድመ-ክፍያ የደንበኛ ካርድ ስርዓት አውቶሜትድ ፍተሻ (Prepaid Card Security & Wallet Test)
 */

declare(strict_types=1);

// ⚠ CLI ብቻ — በድር አሳሽ ቢጠራ ዳታ ይሰርዛል (web access blocked)
if (PHP_SAPI !== 'cli') { http_response_code(403); exit('Forbidden: CLI only'); }


require_once __DIR__ . '/../config/db.php';
if (!defined('DB_NAME') || stripos(DB_NAME, 'test') === false) {
    fwrite(STDERR, "REFUSED: Test must run against a TEST database (got '" . (defined('DB_NAME') ? DB_NAME : 'none') . "').\n");
    exit(2);
}
require_once __DIR__ . '/../helpers/cards.php';

$pdo = get_db_connection();
$pass = 0;
$fail = 0;

function check_assert(string $title, bool $cond, string $detail = ''): void {
    global $pass, $fail;
    if ($cond) {
        $pass++;
        echo "[PASS] $title" . ($detail ? " — $detail" : "") . "\n";
    } else {
        $fail++;
        echo "[FAIL] $title" . ($detail ? " — $detail" : "") . "\n";
    }
}

$adminId = (int)$pdo->query("SELECT id FROM users WHERE is_active = 1 ORDER BY id ASC LIMIT 1")->fetchColumn();
if ($adminId <= 0) {
    fwrite(STDERR, "No active user found in database.\n");
    exit(1);
}

$testCustId = 0;
$testSaleIds = [];

try {
    // 1. የሙከራ ደንበኛ እና ካርድ መፍጠር
    $pdo->prepare("
        INSERT INTO contacts (uuid, type, name, phone, wallet_balance, outstanding_balance, created_at)
        VALUES (:u, 'customer', 'Test Prepaid Customer', '0999000001', 0.00, 0.00, NOW())
    ")->execute([':u' => 'test-cnt-' . bin2hex(random_bytes(4))]);
    $testCustId = (int)$pdo->lastInsertId();

    $cardNumber = generate_card_number($pdo);
    $qrToken = generate_qr_token($pdo);
    $pin = '4829';
    $pinData = hash_card_pin($pin);

    $pdo->prepare("
        INSERT INTO customer_cards (
            uuid, customer_id, card_number, qr_token, pin_hash, pin_salt, pin_offline_hash,
            status, failed_pin_attempts, issued_by, created_at
        ) VALUES (
            :u, :cid, :cnum, :qt, :ph, :ps, :poh, 'active', 0, :uid, NOW()
        )
    ")->execute([
        ':u'    => 'test-crd-' . bin2hex(random_bytes(4)),
        ':cid'  => $testCustId,
        ':cnum' => $cardNumber,
        ':qt'   => $qrToken,
        ':ph'   => $pinData['pin_hash'],
        ':ps'   => $pinData['pin_salt'],
        ':poh'  => $pinData['pin_offline_hash'],
        ':uid'  => $adminId
    ]);
    $cardId = (int)$pdo->lastInsertId();

    check_assert('QR token does not contain PIN or balance', !str_contains($qrToken, $pin) && str_starts_with($qrToken, 'TFHQR_'), $qrToken);

    // 2. 1,000 ብር መሙላት (Top-up)
    $pdo->prepare("UPDATE contacts SET wallet_balance = 1000.00 WHERE id = :id")->execute([':id' => $testCustId]);
    $bal = (float)$pdo->query("SELECT wallet_balance FROM contacts WHERE id = $testCustId")->fetchColumn();
    check_assert('Top-up 1,000 ETB sets wallet balance', abs($bal - 1000.00) < 0.01, "Balance: $bal");

    // የሙከራ ሽያጭ ረድፍ መፍጠር
    $pdo->prepare("
        INSERT INTO sales (uuid, receipt_number, sale_date, customer_id, subtotal, discount, grand_total, payment_status, payment_method, status, created_by, created_at)
        VALUES (:u, :r, NOW(), :cid, 200.00, 0.00, 200.00, 'paid', 'prepaid_card', 'completed', :uid, NOW())
    ")->execute([':u' => 'test-sal-' . bin2hex(random_bytes(4)), ':r' => 'TEST-REC-' . random_int(10000, 99999), ':cid' => $testCustId, ':uid' => $adminId]);
    $saleId = (int)$pdo->lastInsertId();
    $testSaleIds[] = $saleId;

    // 3. 200 ብር ግዢ (Prepaid deduction -> 800 remaining)
    $txUuid = 'test-ctx-' . bin2hex(random_bytes(6));
    $pdo->beginTransaction();
    $resPay = process_prepaid_card_payment($pdo, $cardId, 200.00, $saleId, $adminId, $txUuid, 'TEST-REC-1', date('Y-m-d H:i:s'));
    $pdo->commit();
    check_assert('Purchase 200 ETB leaves 800 ETB remaining', abs($resPay['balance_after'] - 800.00) < 0.01, "Remaining: {$resPay['balance_after']}");

    // 4. ድርብ ቅነሳ መከላከያ (Idempotency)
    $pdo->beginTransaction();
    $resDup = process_prepaid_card_payment($pdo, $cardId, 200.00, $saleId, $adminId, $txUuid, 'TEST-REC-1', date('Y-m-d H:i:s'));
    $pdo->commit();
    $balAfterDup = (float)$pdo->query("SELECT wallet_balance FROM contacts WHERE id = $testCustId")->fetchColumn();
    check_assert('Idempotency prevents duplicate deduction', $resDup['idempotent'] === true && abs($balAfterDup - 800.00) < 0.01, "Balance: $balAfterDup");

    // 5. በቂ ሂሳብ ከሌለ መከልከል (900 > 800 -> PREPAID ONLY)
    $insufficientBlocked = false;
    try {
        $pdo->beginTransaction();
        process_prepaid_card_payment($pdo, $cardId, 900.00, $saleId, $adminId, 'test-ctx-insuff-' . bin2hex(random_bytes(4)), 'TEST-REC-2', date('Y-m-d H:i:s'));
        $pdo->commit();
    } catch (Exception $ex) {
        $pdo->rollBack();
        $insufficientBlocked = str_contains($ex->getMessage(), 'PREPAID ONLY');
    }
    $balAfterInsuff = (float)$pdo->query("SELECT wallet_balance FROM contacts WHERE id = $testCustId")->fetchColumn();
    check_assert('Insufficient balance (900 > 800) rejected without debt', $insufficientBlocked && abs($balAfterInsuff - 800.00) < 0.01);

    // 6. ትክክለኛ PIN ማረጋገጫ
    $cardRow = $pdo->query("SELECT * FROM customer_cards WHERE id = $cardId")->fetch();
    $okPin = verify_card_pin_and_track($pdo, $cardRow, $pin, $adminId);
    check_assert('Valid PIN passes verification', $okPin['ok'] === true);

    // 7. 10 ጊዜ የተሳሳተ PIN -> ካርድ መታገድ + Admin Alert
    $lockedAt10 = false;
    for ($i = 1; $i <= 10; $i++) {
        $cardRow = $pdo->query("SELECT * FROM customer_cards WHERE id = $cardId")->fetch();
        $tryRes = verify_card_pin_and_track($pdo, $cardRow, '0000', $adminId);
        if ($i === 10) {
            $lockedAt10 = ($tryRes['ok'] === false && $tryRes['blocked'] === true);
        }
    }
    $cardAfterLock = $pdo->query("SELECT status, failed_pin_attempts FROM customer_cards WHERE id = $cardId")->fetch();
    $alertCnt = (int)$pdo->query("SELECT COUNT(*) FROM card_security_alerts WHERE card_id = $cardId AND is_resolved = 0")->fetchColumn();
    check_assert('10 wrong PIN attempts auto-blocks card and creates alert', $lockedAt10 && $cardAfterLock['status'] === 'blocked' && (int)$cardAfterLock['failed_pin_attempts'] === 10 && $alertCnt >= 1);

    // 8. የታገደ ካርድ ላይ ግዢ መከልከል
    $blockedPurchaseRejected = false;
    try {
        $pdo->beginTransaction();
        process_prepaid_card_payment($pdo, $cardId, 50.00, $saleId, $adminId, 'test-ctx-blk-' . bin2hex(random_bytes(4)), 'TEST-REC-3', date('Y-m-d H:i:s'));
        $pdo->commit();
    } catch (Exception $ex) {
        $pdo->rollBack();
        $blockedPurchaseRejected = true;
    }
    check_assert('Blocked card cannot make purchases', $blockedPurchaseRejected);

} finally {
    // የሙከራ ዳታ ማጽዳት
    foreach ($testSaleIds as $sid) {
        $pdo->prepare("DELETE FROM sales WHERE id = :id")->execute([':id' => $sid]);
    }
    if ($testCustId > 0) {
        $pdo->prepare("DELETE FROM contacts WHERE id = :id")->execute([':id' => $testCustId]);
    }
}

echo "\nSummary: $pass passed, $fail failed.\n";
exit($fail > 0 ? 1 : 0);
