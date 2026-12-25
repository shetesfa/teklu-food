<?php
/**
 * ተክሉ ምግብ ቤት — የተከፋፈለ የካርድ ክፍያ (split payment) HTTP ፍተሻ
 * ⚠ CLI ብቻ፣ እና ዳታቤዙ ስሙ "test" የያዘ መሆን አለበት (ዳታ ይፈጥራል)።
 * አጠቃቀም: TF_BASE=http://127.0.0.1:8099/api DB_NAME=teklu_test_db php tests/test_http_split.php
 */

declare(strict_types=1);

if (PHP_SAPI !== 'cli') { http_response_code(403); exit('Forbidden: CLI only'); }

require_once __DIR__ . '/../config/db.php';
if (!defined('DB_NAME') || stripos(DB_NAME, 'test') === false) {
    fwrite(STDERR, "REFUSED: Split-payment test must run against a TEST database (got '" . (defined('DB_NAME') ? DB_NAME : 'none') . "').\n");
    exit(1);
}
require_once __DIR__ . '/../helpers/auth.php';

$pdo = get_db_connection();
$base = getenv('TF_BASE') ?: 'http://127.0.0.1:8099/api';

function http_req(string $url, string $method = 'GET', ?array $body = null, ?string $token = null): array {
    $headers = "Content-Type: application/json\r\n";
    if ($token) {
        $headers .= "Authorization: Bearer {$token}\r\n";
    }
    $opts = ['http' => ['method' => $method, 'ignore_errors' => true, 'header' => $headers, 'timeout' => 15]];
    if ($body !== null) {
        $opts['http']['content'] = json_encode($body);
    }
    $raw = @file_get_contents($url, false, stream_context_create($opts));
    if ($raw === false) {
        return ['success' => false, 'error' => 'HTTP request failed'];
    }
    return json_decode($raw, true) ?: ['success' => false, 'raw' => $raw];
}

$pass = 0; $fail = 0;
function ok(string $name, bool $cond, string $msg = ''): void {
    global $pass, $fail;
    if ($cond) { $pass++; echo "[SPLIT PASS] $name\n"; }
    else { $fail++; echo "[SPLIT FAIL] $name ($msg)\n"; }
}

$u = $pdo->query("SELECT id, username, full_name, role FROM users WHERE role IN ('super_admin','admin') AND is_active = 1 ORDER BY id LIMIT 1")->fetch();
$token = generate_token(['user_id' => $u['id'], 'username' => $u['username'], 'full_name' => $u['full_name'], 'role' => $u['role']]);
$accId = (int)$pdo->query("SELECT id FROM financial_accounts WHERE is_active = 1 ORDER BY id LIMIT 1")->fetchColumn();
$prod = $pdo->query("SELECT id, selling_price FROM products WHERE is_active = 1 AND product_kind = 'sale' AND selling_price > 0 ORDER BY id LIMIT 1")->fetch();
$price = (float)$prod['selling_price'];
$qty = 4;
$total = round($price * $qty, 2);

function make_card(string $base, string $token, int $accId, string $name, string $pin, float $topup): array {
    $r = http_req("$base/cards.php?action=create_card", 'POST', [
        'name' => $name, 'phone' => '09' . random_int(10000000, 99999999), 'pin' => $pin,
        'initial_topup' => $topup, 'account_id' => $accId
    ], $token);
    return ['id' => (int)($r['data']['card_id'] ?? 0), 'cust' => (int)($r['data']['customer_id'] ?? 0), 'raw' => $r];
}
function wallet(PDO $pdo, int $custId): float {
    $st = $pdo->prepare("SELECT wallet_balance FROM contacts WHERE id = ?"); $st->execute([$custId]);
    return (float)$st->fetchColumn();
}
function acct(PDO $pdo, int $id): float {
    return (float)$pdo->query("SELECT current_balance FROM financial_accounts WHERE id = $id")->fetchColumn();
}
function sale(string $base, string $token, array $body): array {
    // split parts now require the scanned QR token (SEC-3); fill from DB
    global $pdo;
    if (!empty($body['card_payments'])) {
        foreach ($body['card_payments'] as &$part) {
            if (empty($part['card_qr_token'])) {
                $st = $pdo->prepare("SELECT qr_token FROM customer_cards WHERE id = ?");
                $st->execute([(int)$part['card_id']]);
                $part['card_qr_token'] = (string)$st->fetchColumn();
            }
        }
        unset($part);
    }
    return http_req("$base/sales.php?action=create", 'POST', $body, $token);
}

try {
    $A = make_card($base, $token, $accId, 'Split A', '1111', 500);
    $B = make_card($base, $token, $accId, 'Split B', '2222', 500);
    $C = make_card($base, $token, $accId, 'Split C', '3333', 500);
    ok('3 cards created', $A['id'] && $B['id'] && $C['id'], json_encode([$A['raw'], $B['raw'], $C['raw']]));

    $items = [['product_id' => (int)$prod['id'], 'quantity' => $qty]];
    $half = round($total / 2, 2);
    $q = round($total / 4, 2);

    // 1. 50% / 25% / 25%
    $uuid1 = 'sal-split-' . bin2hex(random_bytes(4));
    $r = sale($base, $token, ['uuid' => $uuid1, 'items' => $items, 'payments' => [], 'card_payments' => [
        ['card_id' => $A['id'], 'card_pin' => '1111', 'amount' => $half],
        ['card_id' => $B['id'], 'card_pin' => '2222', 'amount' => $q],
        ['card_id' => $C['id'], 'card_pin' => '3333', 'amount' => round($total - $half - $q, 2)],
    ]]);
    ok('50/25/25 split sale ok', !empty($r['success']), json_encode($r));
    ok('wallet A decreased by 50%', abs(wallet($pdo, $A['cust']) - (500 - $half)) < 0.01);
    ok('wallet B decreased by 25%', abs(wallet($pdo, $B['cust']) - (500 - $q)) < 0.01);
    ok('wallet C decreased by remainder', abs(wallet($pdo, $C['cust']) - (500 - ($total - $half - $q))) < 0.01);
    $sid = (int)$pdo->query("SELECT id FROM sales WHERE uuid = '$uuid1'")->fetchColumn();
    $m = $pdo->query("SELECT payment_method FROM sales WHERE id = $sid")->fetchColumn();
    ok('sale method = split', $m === 'split', (string)$m);
    $nTx = (int)$pdo->query("SELECT COUNT(*) FROM card_transactions WHERE sale_id = $sid AND tx_type='purchase'")->fetchColumn();
    ok('3 purchase tx rows', $nTx === 3, (string)$nTx);

    // 2. idempotent replay: no double deduction
    $balA = wallet($pdo, $A['cust']);
    $r = sale($base, $token, ['uuid' => $uuid1, 'items' => $items, 'payments' => [], 'card_payments' => [
        ['card_id' => $A['id'], 'card_pin' => '1111', 'amount' => $half],
        ['card_id' => $B['id'], 'card_pin' => '2222', 'amount' => $q],
        ['card_id' => $C['id'], 'card_pin' => '3333', 'amount' => round($total - $half - $q, 2)],
    ]]);
    ok('replay of same uuid does not deduct again', abs(wallet($pdo, $A['cust']) - $balA) < 0.001, json_encode($r));

    // 3. cancel refunds ALL cards
    $r = http_req("$base/sales.php?action=cancel", 'POST', ['sale_id' => $sid], $token);
    ok('cancel split sale ok', !empty($r['success']), json_encode($r));
    ok('A refunded', abs(wallet($pdo, $A['cust']) - 500) < 0.01);
    ok('B refunded', abs(wallet($pdo, $B['cust']) - 500) < 0.01);
    ok('C refunded', abs(wallet($pdo, $C['cust']) - 500) < 0.01);
    $r = http_req("$base/sales.php?action=cancel", 'POST', ['sale_id' => $sid], $token);
    ok('second cancel rejected', empty($r['success']));
    ok('no double refund', abs(wallet($pdo, $A['cust']) - 500) < 0.01);

    // 4. wrong PIN on one card → nothing deducted anywhere
    $r = sale($base, $token, ['uuid' => 'sal-split-wp-' . bin2hex(random_bytes(3)), 'items' => $items, 'payments' => [], 'card_payments' => [
        ['card_id' => $A['id'], 'card_pin' => '1111', 'amount' => $half],
        ['card_id' => $B['id'], 'card_pin' => '9999', 'amount' => round($total - $half, 2)],
    ]]);
    ok('wrong PIN rejected', empty($r['success']), json_encode($r));
    ok('A untouched after wrong PIN on B', abs(wallet($pdo, $A['cust']) - 500) < 0.01);
    ok('B untouched after wrong PIN', abs(wallet($pdo, $B['cust']) - 500) < 0.01);

    // 5. insufficient balance on one card → all-or-nothing
    $D = make_card($base, $token, $accId, 'Split D', '4444', 5);
    $r = sale($base, $token, ['uuid' => 'sal-split-ins-' . bin2hex(random_bytes(3)), 'items' => $items, 'payments' => [], 'card_payments' => [
        ['card_id' => $A['id'], 'card_pin' => '1111', 'amount' => $half],
        ['card_id' => $D['id'], 'card_pin' => '4444', 'amount' => round($total - $half, 2)],
    ]]);
    ok('insufficient card rejected', empty($r['success']), json_encode($r));
    ok('A untouched after D insufficient (rolled back)', abs(wallet($pdo, $A['cust']) - 500) < 0.01, (string)wallet($pdo, $A['cust']));
    ok('D untouched', abs(wallet($pdo, $D['cust']) - 5) < 0.01);

    // 6. duplicate card / sum mismatch
    $r = sale($base, $token, ['uuid' => 'sal-split-dup-' . bin2hex(random_bytes(3)), 'items' => $items, 'payments' => [], 'card_payments' => [
        ['card_id' => $A['id'], 'card_pin' => '1111', 'amount' => $half],
        ['card_id' => $A['id'], 'card_pin' => '1111', 'amount' => round($total - $half, 2)],
    ]]);
    ok('same card twice rejected', empty($r['success']));
    $r = sale($base, $token, ['uuid' => 'sal-split-sum-' . bin2hex(random_bytes(3)), 'items' => $items, 'payments' => [], 'card_payments' => [
        ['card_id' => $A['id'], 'card_pin' => '1111', 'amount' => 1],
        ['card_id' => $B['id'], 'card_pin' => '2222', 'amount' => 1],
    ]]);
    ok('sum mismatch rejected', empty($r['success']));
    $r = sale($base, $token, ['uuid' => 'sal-split-neg-' . bin2hex(random_bytes(3)), 'items' => $items, 'payments' => [], 'card_payments' => [
        ['card_id' => $A['id'], 'card_pin' => '1111', 'amount' => $total + 50],
        ['card_id' => $B['id'], 'card_pin' => '2222', 'amount' => -50],
    ]]);
    ok('negative part rejected', empty($r['success']));
    ok('wallets still intact', abs(wallet($pdo, $A['cust']) - 500) < 0.01 && abs(wallet($pdo, $B['cust']) - 500) < 0.01);

    // 7. card + cash split
    $cashBefore = acct($pdo, $accId);
    $cardPart = round($total * 0.6, 2);
    $cashPart = round($total - $cardPart, 2);
    $uuid7 = 'sal-split-cash-' . bin2hex(random_bytes(3));
    $r = sale($base, $token, ['uuid' => $uuid7, 'items' => $items,
        'payments' => [['account_id' => $accId, 'amount' => $cashPart]],
        'card_payments' => [['card_id' => $A['id'], 'card_pin' => '1111', 'amount' => $cardPart]]]);
    ok('card + cash split ok', !empty($r['success']), json_encode($r));
    ok('cash account increased by cash part only', abs(acct($pdo, $accId) - ($cashBefore + $cashPart)) < 0.01);
    ok('card decreased by card part only', abs(wallet($pdo, $A['cust']) - (500 - $cardPart)) < 0.01);
    $sid7 = (int)$pdo->query("SELECT id FROM sales WHERE uuid = '$uuid7'")->fetchColumn();
    $r = http_req("$base/sales.php?action=cancel", 'POST', ['sale_id' => $sid7], $token);
    ok('cancel card+cash split ok', !empty($r['success']));
    ok('cash reversed', abs(acct($pdo, $accId) - $cashBefore) < 0.01);
    ok('card restored', abs(wallet($pdo, $A['cust']) - 500) < 0.01);

    // 8. single card full amount via card_payments still works (legacy equivalent)
    $r = sale($base, $token, ['uuid' => 'sal-split-one-' . bin2hex(random_bytes(3)), 'items' => $items, 'payments' => [],
        'card_payments' => [['card_id' => $B['id'], 'card_pin' => '2222', 'amount' => $total]]]);
    ok('single card via card_payments ok', !empty($r['success']), json_encode($r));
    ok('B decreased by total', abs(wallet($pdo, $B['cust']) - (500 - $total)) < 0.01);

    // 9. ካርድ ወደ ካርድ ማስተላለፍ
    $E = make_card($base, $token, $accId, 'Xfer E', '5555', 300);
    $F = make_card($base, $token, $accId, 'Xfer F', '6666', 50);
    $xu = 'xfer-test-' . bin2hex(random_bytes(4));
    // SEC-3: transfer requires sender possession proof (scanned qr_token)
    $eQr = (string)$pdo->query("SELECT qr_token FROM customer_cards WHERE id = " . (int)$E['id'])->fetchColumn();
    $r = http_req("$base/cards.php?action=transfer", 'POST', ['from_card_id' => $E['id'], 'from_qr_token' => $eQr, 'to_card_id' => $F['id'], 'pin' => '5555', 'amount' => 120, 'uuid' => $xu], $token);
    ok('transfer ok', !empty($r['success']), json_encode($r));
    ok('sender -120', abs(wallet($pdo, $E['cust']) - 180) < 0.01);
    ok('receiver +120', abs(wallet($pdo, $F['cust']) - 170) < 0.01);
    $r = http_req("$base/cards.php?action=transfer", 'POST', ['from_card_id' => $E['id'], 'from_qr_token' => $eQr, 'to_card_id' => $F['id'], 'pin' => '5555', 'amount' => 120, 'uuid' => $xu], $token);
    ok('transfer replay idempotent', abs(wallet($pdo, $E['cust']) - 180) < 0.01 && abs(wallet($pdo, $F['cust']) - 170) < 0.01, json_encode($r));
    $r = http_req("$base/cards.php?action=transfer", 'POST', ['from_card_id' => $E['id'], 'from_qr_token' => $eQr, 'to_card_id' => $F['id'], 'pin' => '0000', 'amount' => 10], $token);
    ok('transfer wrong PIN rejected', empty($r['success']));
    $r = http_req("$base/cards.php?action=transfer", 'POST', ['from_card_id' => $E['id'], 'from_qr_token' => $eQr, 'to_card_id' => $F['id'], 'pin' => '5555', 'amount' => 9999], $token);
    ok('transfer more than balance rejected', empty($r['success']));
    $r = http_req("$base/cards.php?action=transfer", 'POST', ['from_card_id' => $E['id'], 'from_qr_token' => $eQr, 'to_card_id' => $E['id'], 'pin' => '5555', 'amount' => 5], $token);
    ok('transfer to self rejected', empty($r['success']));
    $r = http_req("$base/cards.php?action=transfer", 'POST', ['from_card_id' => $E['id'], 'from_qr_token' => $eQr, 'to_card_id' => $F['id'], 'pin' => '5555', 'amount' => -5], $token);
    ok('negative transfer rejected', empty($r['success']));
    ok('money conserved', abs((wallet($pdo, $E['cust']) + wallet($pdo, $F['cust'])) - 350) < 0.01);
    $nT = (int)$pdo->query("SELECT COUNT(*) FROM card_transactions WHERE uuid LIKE '" . $xu . "-%'")->fetchColumn();
    ok('exactly 2 tx rows (out + in)', $nT === 2, (string)$nT);
    // receiver can spend transferred money
    $r = sale($base, $token, ['uuid' => 'sal-xfer-sp-' . bin2hex(random_bytes(3)), 'items' => $items, 'payments' => [],
        'card_payments' => [['card_id' => $F['id'], 'card_pin' => '6666', 'amount' => $total]]]);
    ok('receiver spends transferred balance', !empty($r['success']) && abs(wallet($pdo, $F['cust']) - (170 - $total)) < 0.01, json_encode($r));
} catch (Throwable $e) {
    $fail++;
    echo "[SPLIT FAIL] exception: " . $e->getMessage() . "\n";
}

echo "\nSplit Summary: $pass passed, $fail failed.\n";
exit($fail > 0 ? 1 : 0);
