<?php
/**
 * ተክሉ ምግብ ቤት (Teklu Food House)
 * የHTTP End-to-End ፍተሻ (Apache + MySQL + APIs)
 */

declare(strict_types=1);

// ⚠ CLI ብቻ — በድር አሳሽ ቢጠራ ዳታ ይሰርዛል (web access blocked)
if (PHP_SAPI !== 'cli') { http_response_code(403); exit('Forbidden: CLI only'); }


require_once __DIR__ . '/../config/db.php';
require_once __DIR__ . '/../helpers/auth.php';

$pdo = get_db_connection();
$base = 'http://localhost/teklu-food/api';

function http_req(string $url, string $method = 'GET', ?array $body = null, ?string $token = null): array {
    $headers = "Content-Type: application/json\r\n";
    if ($token) {
        $headers .= "Authorization: Bearer {$token}\r\n";
    }
    $opts = [
        'http' => [
            'method'        => $method,
            'ignore_errors' => true,
            'header'        => $headers,
            'timeout'       => 10,
        ]
    ];
    if ($body !== null) {
        $opts['http']['content'] = json_encode($body);
    }
    $raw = @file_get_contents($url, false, stream_context_create($opts));
    if ($raw === false) {
        return ['success' => false, 'error' => 'HTTP request failed'];
    }
    return json_decode($raw, true) ?: ['success' => false, 'raw' => $raw];
}

$u = $pdo->query("SELECT id, username, full_name, role FROM users WHERE role IN ('super_admin', 'admin') AND is_active = 1 LIMIT 1")->fetch();
if (!$u) {
    fwrite(STDERR, "No active admin/super_admin user found.\n");
    exit(1);
}
$token = generate_token([
    'user_id'   => $u['id'],
    'username'  => $u['username'],
    'full_name' => $u['full_name'],
    'role'      => $u['role']
]);

$accId = (int)$pdo->query("SELECT id FROM financial_accounts WHERE is_active = 1 LIMIT 1")->fetchColumn();
$prod = $pdo->query("SELECT p.id, p.selling_price FROM products p JOIN stock_levels sl ON p.id = sl.product_id WHERE p.is_active = 1 AND p.selling_price > 0 AND sl.quantity >= 5 LIMIT 1")->fetch();

$pass = 0;
$fail = 0;
function ok(string $name, bool $cond, string $msg = ''): void {
    global $pass, $fail;
    if ($cond) {
        $pass++;
        echo "[HTTP PASS] $name\n";
    } else {
        $fail++;
        echo "[HTTP FAIL] $name ($msg)\n";
    }
}

$custId = 0;
$saleId = 0;
$accBalBefore = (float)$pdo->query("SELECT current_balance FROM financial_accounts WHERE id = $accId")->fetchColumn();

try {
    // A. Create Card + 1000 ETB initial topup
    $r1 = http_req("$base/cards.php?action=create_card", 'POST', [
        'name'          => 'HTTP Test Cust',
        'phone'         => '0911998877',
        'pin'           => '2580',
        'initial_topup' => 1000,
        'account_id'    => $accId
    ], $token);
    ok('create_card', !empty($r1['success']) && !empty($r1['data']['qr_token']), json_encode($r1));
    $custId = (int)($r1['data']['customer_id'] ?? 0);
    $cardId = (int)($r1['data']['card_id'] ?? 0);
    $qr = $r1['data']['qr_token'] ?? '';

    // B. Public info (no token, no balance leaked)
    $r2 = http_req("$base/cards.php?action=public_card_info&qr_token=" . urlencode($qr));
    ok('public_card_info hides balance & name', !empty($r2['success']) && !isset($r2['data']['wallet_balance']) && !isset($r2['data']['customer_name']), json_encode($r2));

    // C. Public verify PIN
    $r3 = http_req("$base/cards.php?action=public_verify_pin", 'POST', ['qr_token' => $qr, 'pin' => '2580']);
    ok('public_verify_pin returns 1000', !empty($r3['success']) && abs((float)$r3['data']['card']['wallet_balance'] - 1000) < 0.01, json_encode($r3));

    // D. POS lookup_qr
    $r4 = http_req("$base/cards.php?action=lookup_qr&qr_token=" . urlencode($qr), 'GET', null, $token);
    ok('lookup_qr returns card & balance', !empty($r4['success']) && abs((float)$r4['data']['card']['wallet_balance'] - 1000) < 0.01, json_encode($r4));

    // E. POS Sale with prepaid_card (if product with stock exists)
    if ($prod) {
        $r5 = http_req("$base/sales.php?action=create", 'POST', [
            'uuid'           => 'http-sal-' . bin2hex(random_bytes(5)),
            'payment_method' => 'prepaid_card',
            'card_id'        => $cardId,
            'card_pin'       => '2580',
            'items'          => [['product_id' => (int)$prod['id'], 'quantity' => 1]]
        ], $token);
        $expectedRem = 1000 - (float)$prod['selling_price'];
        ok('sales.php prepaid_card deducts balance', !empty($r5['success']) && abs((float)$r5['data']['card_balance_after'] - $expectedRem) < 0.01, json_encode($r5));
        $saleId = (int)($r5['data']['sale_id'] ?? 0);

        if ($saleId > 0) {
            $rCancel = http_req("$base/sales.php?action=cancel", 'POST', ['sale_id' => $saleId, 'reason' => 'HTTP test cleanup'], $token);
            ok('sales.php cancel refunds prepaid wallet', !empty($rCancel['success']), json_encode($rCancel));
        }
    }

    // F. Topup + Block + Unlock + Replace
    $r6 = http_req("$base/cards.php?action=topup", 'POST', ['card_id' => $cardId, 'amount' => 500, 'account_id' => $accId], $token);
    ok('topup adds 500 (1500 total)', !empty($r6['success']) && abs((float)$r6['data']['balance_after'] - 1500) < 0.01, json_encode($r6));

    $r7 = http_req("$base/cards.php?action=block", 'POST', ['card_id' => $cardId, 'reason' => 'Test'], $token);
    ok('block card', !empty($r7['success']), json_encode($r7));

    $r8 = http_req("$base/cards.php?action=unlock", 'POST', ['card_id' => $cardId], $token);
    ok('unlock card', !empty($r8['success']), json_encode($r8));

    $r9 = http_req("$base/cards.php?action=replace", 'POST', ['card_id' => $cardId, 'new_pin' => '9999'], $token);
    ok('replace card', !empty($r9['success']) && !empty($r9['data']['new_card_number']), json_encode($r9));

    // G. Transactions & Offline cache
    $r10 = http_req("$base/cards.php?action=transactions&customer_id=$custId", 'GET', null, $token);
    ok('transactions history', !empty($r10['success']) && count($r10['data']['transactions']) >= 2, json_encode($r10));

    $r11 = http_req("$base/cards.php?action=offline_cache", 'GET', null, $token);
    ok('offline_cache', !empty($r11['success']) && isset($r11['data']['cards']), json_encode($r11));
} finally {
    if ($saleId > 0) {
        $pdo->prepare("DELETE FROM stock_movements WHERE reference_id IN (SELECT uuid FROM sales WHERE id = ?)")->execute([$saleId]);
        $pdo->prepare("DELETE FROM sales WHERE id = ?")->execute([$saleId]);
    }
    if ($custId > 0) {
        $pdo->prepare("DELETE FROM payments WHERE reference_id IN (SELECT uuid FROM card_transactions WHERE customer_id = ?)")->execute([$custId]);
        $pdo->prepare("DELETE FROM contacts WHERE id = ?")->execute([$custId]);
    }
    $pdo->prepare("UPDATE financial_accounts SET current_balance = :b WHERE id = :id")->execute([':b' => $accBalBefore, ':id' => $accId]);
}

echo "\nHTTP Summary: $pass passed, $fail failed.\n";
exit($fail > 0 ? 1 : 0);
