<?php
/** SMS ማሳወቂያ ሙከራ — TEST ዳታቤዝ ላይ ብቻ (ስሙ "test" መያዝ አለበት)። */
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(403); exit('Forbidden: CLI only'); }
require_once __DIR__ . '/../config/db.php';
if (!defined('DB_NAME') || stripos(DB_NAME, 'test') === false) { fwrite(STDERR, "REFUSED: not a test DB\n"); exit(2); }
require_once __DIR__ . '/../helpers/sms.php';
$pdo = get_db_connection();
$pass = 0; $fail = 0;
function t(string $title, bool $ok, string $d = ''): void { global $pass, $fail; if ($ok) { $pass++; echo "[PASS] $title\n"; } else { $fail++; echo "[FAIL] $title $d\n"; } }

// --- ንጹህ ተግባራት ---
t('phone 0911223344', sms_normalize_phone('0911223344') === '+251911223344');
t('phone +251 91 122 3344', sms_normalize_phone('+251 91 122 3344') === '+251911223344');
t('phone 251711223344', sms_normalize_phone('251711223344') === '+251711223344');
t('phone 911223344', sms_normalize_phone('911223344') === '+251911223344');
t('phone bad', sms_normalize_phone('12345') === null && sms_normalize_phone('') === null && sms_normalize_phone(null) === null);
t('money 1050', sms_money(1050.0) === '1,050' && sms_money(12.5) === '12.50');
t('qty', sms_qty(2.0) === '2' && sms_qty(0.5) === '0.5');

$base = ['amount' => 285, 'balance_after' => 1050, 'notes' => ''];
$m = sms_build_message($base + ['tx_type' => 'purchase'], ['items' => [['name' => 'ፍርፍር', 'qty' => 2], ['name' => 'ቡና', 'qty' => 1], ['name' => 'እንጀራ', 'qty' => 0.5]], 'sale_total' => 285.0]);
t('purchase msg', $m !== null && str_contains($m, 'ፍርፍር×2') && str_contains($m, 'እንጀራ×0.5') && str_contains($m, '285 ብር ከካርድዎ ተቆርጧል') && str_contains($m, 'ቀሪ 1,050 ብር'), (string)$m);
$m2 = sms_build_message(['tx_type' => 'purchase', 'amount' => 100, 'balance_after' => 400, 'notes' => ''], ['items' => [['name' => 'ፍርፍር', 'qty' => 2]], 'sale_total' => 240.0]);
t('split share msg', $m2 !== null && str_contains($m2, 'ጠቅላላ 240 ብር') && str_contains($m2, 'ድርሻዎ 100 ብር'), (string)$m2);
$many = array_map(fn($i) => ['name' => "ምግብ$i", 'qty' => 1], range(1, 5));
$m3 = sms_build_message($base + ['tx_type' => 'purchase'], ['items' => $many, 'sale_total' => 285.0]);
t('more than 3 items truncated', $m3 !== null && str_contains($m3, 'እና ሌሎች') && !str_contains($m3, 'ምግብ4'));
t('topup msg', str_contains((string)sms_build_message(['tx_type' => 'topup', 'amount' => 500, 'balance_after' => 1550, 'notes' => '']), '500 ብር ወደ ካርድዎ ገብቷል'));
t('refund msg', str_contains((string)sms_build_message(['tx_type' => 'refund', 'amount' => 285, 'balance_after' => 1335, 'notes' => '']), 'ተመልሷል'));
t('transfer msgs', str_contains((string)sms_build_message(['tx_type' => 'transfer_out', 'amount' => 100, 'balance_after' => 900, 'notes' => ''], ['other_name' => 'ሰላም ኃይሉ']), 'ወደ ሰላም ኃይሉ') && str_contains((string)sms_build_message(['tx_type' => 'transfer_in', 'amount' => 100, 'balance_after' => 900, 'notes' => ''], ['other_name' => 'ዮሐንስ']), 'ከዮሐንስ'));
t('adjustment no msg', sms_build_message(['tx_type' => 'adjustment', 'amount' => 5, 'balance_after' => 5, 'notes' => '']) === null);
t('parts', sms_parts('ሰላም') === 1 && sms_parts(str_repeat('ሀ', 71)) === 2 && sms_parts(str_repeat('a', 161)) === 2);

// --- ከዳታቤዝ ጋር ---
foreach (preg_split('/;\s*\n/', (string)file_get_contents(__DIR__ . '/../database/migrations/007_sms_notifications.sql')) as $stmt) {
    $s = trim(preg_replace('/^--.*$/m', '', $stmt));
    if ($s !== '') $pdo->exec($s);
}
t('tables ready', sms_tables_ready($pdo));
$pdo->exec("DELETE FROM sms_outbox");
sms_set_state($pdo, 'last_card_tx_id', '0');
$pdo->exec("UPDATE card_transactions SET created_at = created_at - INTERVAL 1 DAY");
$total = (int)$pdo->query("SELECT COUNT(*) FROM card_transactions")->fetchColumn();
$made = sms_generate($pdo, 1000);
t("generated $made = card tx count $total", $made === $total && $total > 0);
t('idempotent second run', sms_generate($pdo, 1000) === 0);
$rows = $pdo->query("SELECT * FROM sms_outbox")->fetchAll();
$badLeak = 0;
foreach ($rows as $r) { if (preg_match('/TFHQR|PIN|ፒን|TF-?\d{6}/u', $r['message'])) $badLeak++; }
t('no PIN/QR/card number in messages', $badLeak === 0);
t('provider off → previews only', (int)$pdo->query("SELECT COUNT(*) FROM sms_outbox WHERE status IN ('pending','sent')")->fetchColumn() === 0);
t('dispatch does nothing when provider off', sms_dispatch($pdo) === 0);
// phone የሌለው ደንበኛ
$cid = (int)$pdo->query("SELECT customer_id FROM card_transactions ORDER BY id DESC LIMIT 1")->fetchColumn();
$oldPhone = (string)$pdo->query("SELECT phone FROM contacts WHERE id = $cid")->fetchColumn();
$pdo->exec("UPDATE contacts SET phone = '' WHERE id = $cid");
$pdo->exec("DELETE FROM sms_outbox"); sms_set_state($pdo, 'last_card_tx_id', '0');
sms_generate($pdo, 1000);
$skipped = (int)$pdo->query("SELECT COUNT(*) FROM sms_outbox WHERE customer_id = $cid AND status = 'skipped'")->fetchColumn();
$pdo->prepare("UPDATE contacts SET phone = :p WHERE id = :c")->execute([':p' => $oldPhone, ':c' => $cid]);
t('no phone → skipped, not error', $skipped > 0);
// አዲስ (<15 ሰከንድ) እንቅስቃሴ ይጠበቃል
$lastId = (int)$pdo->query("SELECT MAX(id) FROM card_transactions")->fetchColumn();
$pdo->exec("UPDATE card_transactions SET created_at = NOW() WHERE id = $lastId");
sms_set_state($pdo, 'last_card_tx_id', (string)($lastId - 1));
$pdo->exec("DELETE FROM sms_outbox WHERE card_tx_id = $lastId");
t('fresh tx waits (settle window)', sms_generate($pdo, 1000) === 0);
echo "\n$pass passed, $fail failed\n";
exit($fail ? 1 : 0);
