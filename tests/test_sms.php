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

// --- ንጹህ ተግባራት: ስልክ ---
t('phone 0911223344', sms_normalize_phone('0911223344') === '+251911223344');
t('phone +251 91 122 3344', sms_normalize_phone('+251 91 122 3344') === '+251911223344');
t('phone 251711223344', sms_normalize_phone('251711223344') === '+251711223344');
t('phone 911223344', sms_normalize_phone('911223344') === '+251911223344');
t('phone 0711223344 (Safaricom)', sms_normalize_phone('0711223344') === '+251711223344');
t('phone 711223344', sms_normalize_phone('711223344') === '+251711223344');
t('phone +251711223344', sms_normalize_phone('+251711223344') === '+251711223344');
t('phone +2510911223344 (trunk 0)', sms_normalize_phone('+2510911223344') === '+251911223344');
t('phone +2510711223344 (trunk 0)', sms_normalize_phone('+2510711223344') === '+251711223344');
t('phone 00251911223344', sms_normalize_phone('00251911223344') === '+251911223344');
t('phone bad', sms_normalize_phone('12345') === null && sms_normalize_phone('') === null && sms_normalize_phone(null) === null
    && sms_normalize_phone('0111223344') === null && sms_normalize_phone('abcdefghij') === null
    && sms_normalize_phone('+25191122334') === null && sms_normalize_phone('09112233445') === null);
t('money 1050', sms_money(1050.0) === '1,050' && sms_money(12.5) === '12.50');
t('qty', sms_qty(2.0) === '2' && sms_qty(0.5) === '0.5');
t('backoff grows', sms_backoff_seconds(1) === 60 && sms_backoff_seconds(2) === 300
    && sms_backoff_seconds(3) === 900 && sms_backoff_seconds(4) === 3600 && sms_backoff_seconds(9) === 21600);

// --- መልዕክት ቅርጽ: የባለቤቱ ትክክለኛ ምሳሌ ---
$base = ['amount' => 285, 'balance_before' => 1335, 'balance_after' => 1050, 'notes' => ''];
$m = sms_build_message($base + ['tx_type' => 'purchase'], ['items' => [['name' => 'ፍርፍር', 'qty' => 2], ['name' => 'ቡና', 'qty' => 1], ['name' => 'እንጀራ', 'qty' => 0.5]], 'sale_total' => 285.0]);
t('purchase msg exact Tesfa format', $m === 'ተክሉ ምግብ ቤት፦ ፍርፍር×2፣ ቡና፣ እንጀራ 0.5 = 285 ብር ተከፍሏል። ቀድሞ 1,335፣ ቀሪ 1,050 ብር።', (string)$m);
t('purchase msg parts honest (72 chars = 2)', $m !== null && sms_parts($m) === 2 && mb_strlen($m) === 72);
$m2 = sms_build_message(['tx_type' => 'purchase', 'amount' => 100, 'balance_before' => 500, 'balance_after' => 400, 'notes' => ''], ['items' => [['name' => 'ፍርፍር', 'qty' => 2]], 'sale_total' => 240.0]);
t('split share msg', $m2 !== null && str_contains($m2, 'ጠቅላላ 240 ብር') && str_contains($m2, 'ድርሻዎ 100 ብር ተከፍሏል') && str_contains($m2, 'ቀድሞ 500፣ ቀሪ 400 ብር'), (string)$m2);
// ብዙ ዕቃዎች: አንዳቸውም አይቆረጡም፣ parts በትክክል ይቆጠራል (2 ክፍል ቢሆንም)
$many = array_map(fn($i) => ['name' => "ልዩ ምግብ ቁጥር $i", 'qty' => $i], range(1, 6));
$m3 = sms_build_message($base + ['tx_type' => 'purchase'], ['items' => $many, 'sale_total' => 285.0]);
t('all items kept, none truncated', $m3 !== null && str_contains($m3, 'ልዩ ምግብ ቁጥር 6×6') && !str_contains($m3, 'እና ሌሎች'), (string)$m3);
t('long msg parts honest (144 chars = 3)', $m3 !== null && mb_strlen($m3) === 144 && sms_parts($m3) === 3, (string)mb_strlen((string)$m3));
t('topup msg before/after', sms_build_message(['tx_type' => 'topup', 'amount' => 500, 'balance_before' => 1050, 'balance_after' => 1550, 'notes' => ''])
    === 'ተክሉ ምግብ ቤት፦ 500 ብር ወደ ካርድዎ ገብቷል። ቀድሞ 1,050፣ ቀሪ 1,550 ብር።');
t('refund msg items+before/after', str_contains((string)sms_build_message(
    ['tx_type' => 'refund', 'amount' => 285, 'balance_before' => 1050, 'balance_after' => 1335, 'notes' => ''],
    ['items' => [['name' => 'ፍርፍር', 'qty' => 2]]]), 'ፍርፍር×2 = 285 ብር ወደ ካርድዎ ተመልሷል። ቀድሞ 1,050፣ ቀሪ 1,335 ብር።'));
t('transfer msgs before/after', str_contains((string)sms_build_message(
        ['tx_type' => 'transfer_out', 'amount' => 100, 'balance_before' => 1000, 'balance_after' => 900, 'notes' => ''], ['other_name' => 'ሰላም ኃይሉ']),
        'ወደ ሰላም ኃይሉ ከካርድዎ ተልኳል። ቀድሞ 1,000፣ ቀሪ 900 ብር።')
    && str_contains((string)sms_build_message(
        ['tx_type' => 'transfer_in', 'amount' => 100, 'balance_before' => 800, 'balance_after' => 900, 'notes' => ''], ['other_name' => 'ዮሐንስ']),
        'ከዮሐንስ ተቀብለዋል። ቀድሞ 800፣ ቀሪ 900 ብር።'));
t('adjustment no msg', sms_build_message(['tx_type' => 'adjustment', 'amount' => 5, 'balance_before' => 0, 'balance_after' => 5, 'notes' => '']) === null);
t('parts', sms_parts('ሰላም') === 1 && sms_parts(str_repeat('ሀ', 70)) === 1 && sms_parts(str_repeat('ሀ', 71)) === 2
    && sms_parts(str_repeat('ሀ', 134)) === 2 && sms_parts(str_repeat('ሀ', 135)) === 3
    && sms_parts(str_repeat('a', 160)) === 1 && sms_parts(str_repeat('a', 161)) === 2 && sms_parts('') === 0);

// --- ከዳታቤዝ ጋር: migration ሁለት ጊዜ ---
$pdo->exec("DROP TABLE IF EXISTS sms_outbox");
$pdo->exec("DROP TABLE IF EXISTS sms_state");
$runMigration = function () use ($pdo): void {
    foreach (preg_split('/;\s*\n/', (string)file_get_contents(__DIR__ . '/../database/migrations/007_sms_notifications.sql')) as $stmt) {
        $s = trim(preg_replace('/^--.*$/m', '', $stmt));
        if ($s !== '') $pdo->exec($s);
    }
};
$runMigration();
$maxTx = (int)$pdo->query("SELECT MAX(id) FROM card_transactions")->fetchColumn();
$seed1 = sms_get_state($pdo, 'last_card_tx_id');
$floor1 = sms_get_state($pdo, 'floor_card_tx_id');
$runMigration(); // rerun: ምንም መቀየር የለበትም
t('migration twice, watermark+floor seeded & unchanged',
    sms_tables_ready($pdo) && $seed1 === (string)$maxTx && $floor1 === (string)$maxTx
    && sms_get_state($pdo, 'last_card_tx_id') === $seed1 && sms_get_state($pdo, 'floor_card_tx_id') === $floor1);
t('seeded floor: old tx produce nothing', sms_generate($pdo, 1000) === 0
    && (int)$pdo->query("SELECT COUNT(*) FROM sms_outbox")->fetchColumn() === 0);
$cols = $pdo->query("SELECT COLUMN_NAME FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'sms_outbox'")->fetchAll(PDO::FETCH_COLUMN);
t('outbox has idempotency_key + next_attempt_at', in_array('idempotency_key', $cols, true) && in_array('next_attempt_at', $cols, true));

// ሙሉ generation (floor=0)
sms_set_state($pdo, 'floor_card_tx_id', '0');
sms_set_state($pdo, 'last_card_tx_id', '0');
$pdo->exec("UPDATE card_transactions SET created_at = NOW() - INTERVAL 1 DAY");
$total = (int)$pdo->query("SELECT COUNT(*) FROM card_transactions")->fetchColumn();
$made = sms_generate($pdo, 1000);
t("generated $made = card tx count $total", $made === $total && $total > 0);
t('idempotent second run', sms_generate($pdo, 1000) === 0);
$rows = $pdo->query("SELECT * FROM sms_outbox")->fetchAll();
$badLeak = 0;
foreach ($rows as $r) { if (preg_match('/TFHQR|PIN|ፒን|TF-?\d{6}/u', $r['message'])) $badLeak++; }
t('no PIN/QR/card number in messages', $badLeak === 0);
t('provider off → previews only', (int)$pdo->query("SELECT COUNT(*) FROM sms_outbox WHERE status IN ('pending','sent','sending')")->fetchColumn() === 0);
t('dispatch does nothing when provider off', sms_dispatch($pdo) === 0);
t('idempotency keys set & unique', (int)$pdo->query("SELECT COUNT(*) FROM sms_outbox WHERE idempotency_key IS NULL OR idempotency_key = ''")->fetchColumn() === 0);
t('adjustment row stores no phone', (int)$pdo->query(
    "SELECT COUNT(*) FROM sms_outbox o JOIN card_transactions t ON t.id = o.card_tx_id
     WHERE t.tx_type = 'adjustment' AND o.phone IS NOT NULL")->fetchColumn() === 0);

// ዘግይቶ commit / created_at NULL: watermark አልፎም መልዕክቱ አይጠፋም
$victim = (int)$pdo->query("SELECT id FROM card_transactions WHERE tx_type='purchase' ORDER BY id LIMIT 1")->fetchColumn();
$pdo->exec("DELETE FROM sms_outbox WHERE card_tx_id = $victim");
$pdo->exec("UPDATE card_transactions SET created_at = NULL WHERE id = $victim");
sms_set_state($pdo, 'last_card_tx_id', (string)($maxTx + 100)); // watermark አልፏል
t('late-commit/NULL created_at recovered by rescan', sms_generate($pdo, 1000) === 1
    && (int)$pdo->query("SELECT COUNT(*) FROM sms_outbox WHERE card_tx_id = $victim")->fetchColumn() === 1);
t('rescan makes no duplicates', sms_generate($pdo, 1000) === 0
    && (int)$pdo->query("SELECT COUNT(*) FROM sms_outbox")->fetchColumn() === $total);
$pdo->exec("UPDATE card_transactions SET created_at = NOW() - INTERVAL 1 DAY WHERE id = $victim");

// Poison row: አንድ ረድፍ insert ቢወድቅም ሌሎቹ አይቆሙም፣ በሚቀጥለው tick ይሞከራል
$pdo->exec("DELETE FROM sms_outbox");
$pdo->exec("DROP TRIGGER IF EXISTS sms_test_poison");
$pdo->exec("CREATE TRIGGER sms_test_poison BEFORE INSERT ON sms_outbox
    FOR EACH ROW BEGIN
        IF NEW.card_tx_id = $victim THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'test poison';
        END IF;
    END");
$madePoison = sms_generate($pdo, 1000);
$others = (int)$pdo->query("SELECT COUNT(*) FROM sms_outbox WHERE card_tx_id <> $victim")->fetchColumn();
t('poison row does not block others', $others === $total - 1 && $madePoison === $total - 1, "made=$madePoison others=$others");
$pdo->exec("DROP TRIGGER IF EXISTS sms_test_poison");
t('poison row retried next tick after fix', sms_generate($pdo, 1000) === 1
    && (int)$pdo->query("SELECT COUNT(*) FROM sms_outbox")->fetchColumn() === $total);

// phone የሌለው ደንበኛ
$cid = (int)$pdo->query("SELECT customer_id FROM card_transactions ORDER BY id DESC LIMIT 1")->fetchColumn();
$oldPhone = (string)$pdo->query("SELECT phone FROM contacts WHERE id = $cid")->fetchColumn();
$pdo->exec("UPDATE contacts SET phone = '' WHERE id = $cid");
$pdo->exec("DELETE FROM sms_outbox");
sms_generate($pdo, 1000);
$skipped = (int)$pdo->query("SELECT COUNT(*) FROM sms_outbox WHERE customer_id = $cid AND status = 'skipped' AND phone IS NULL")->fetchColumn();
$pdo->prepare("UPDATE contacts SET phone = :p WHERE id = :c")->execute([':p' => $oldPhone, ':c' => $cid]);
t('no phone → skipped, not error', $skipped > 0);

// አዲስ (<15 ሰከንድ) እንቅስቃሴ ይጠበቃል
$lastId = (int)$pdo->query("SELECT MAX(id) FROM card_transactions")->fetchColumn();
$pdo->exec("UPDATE card_transactions SET created_at = NOW() WHERE id = $lastId");
$pdo->exec("DELETE FROM sms_outbox WHERE card_tx_id = $lastId");
t('fresh tx waits (settle window)', sms_generate($pdo, 1000) === 0);
$pdo->exec("UPDATE card_transactions SET created_at = NOW() - INTERVAL 1 DAY WHERE id = $lastId");
t('settled tx then generated', sms_generate($pdo, 1000) === 1);

// Retention purge: የድሮ preview/skipped/sent ይጠፋሉ፣ pending/failed አይነኩም
$pdo->exec("UPDATE sms_outbox SET status='preview', created_at = NOW() - INTERVAL 100 DAY WHERE card_tx_id = $victim");
$pdo->exec("INSERT INTO sms_outbox (card_tx_id, message, parts, status, provider, idempotency_key, created_at, sent_at)
    VALUES (900001, 'old sent', 1, 'sent', 'off', 'tf-sms-900001', NOW() - INTERVAL 200 DAY, NOW() - INTERVAL 200 DAY),
           (900002, 'old pending', 1, 'pending', 'off', 'tf-sms-900002', NOW() - INTERVAL 200 DAY, NULL),
           (900003, 'old failed', 1, 'failed', 'off', 'tf-sms-900003', NOW() - INTERVAL 200 DAY, NULL)
    ON DUPLICATE KEY UPDATE status = VALUES(status), created_at = VALUES(created_at)");
sms_purge_old($pdo);
$left = $pdo->query("SELECT card_tx_id FROM sms_outbox WHERE card_tx_id IN ($victim, 900001, 900002, 900003) ORDER BY card_tx_id")
    ->fetchAll(PDO::FETCH_COLUMN);
t('purge old preview+sent, keeps pending+failed', array_map('intval', $left) === [900002, 900003], implode(',', $left));
$pdo->exec("DELETE FROM sms_outbox WHERE card_tx_id IN (900001, 900002, 900003)");

echo "\n$pass passed, $fail failed\n";
exit($fail ? 1 : 0);
