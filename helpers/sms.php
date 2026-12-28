<?php
/**
 * ተክሉ ምግብ ቤት — የኤስኤምኤስ ማሳወቂያ (SMS notifications)
 *
 * ንድፍ: የገንዘብ ኮዱን (ሽያጭ፣ ካርድ ክፍያ፣ ብር መሙላት) አይነካም። ከ card_transactions
 * ሠንጠረዥ በማንበብ መልዕክት ያዘጋጃል። ስለዚህ መልዕክት ሽያጭን ሊያቋርጥ አይችልም።
 *
 * መርህ (ባለቤቱ ውሳኔ): መልዕክቱ ትክክል እና ሙሉ መሆን አለበት — ዕቃዎች አይቆረጡም።
 * ከ70 ፊደል ቢበልጥ 2 ክፍል (parts) ይሆናል፤ parts ብዛት በትክክል ይቆጠራል።
 *
 * SMS_PROVIDER (env ወይም config/local.php): 'off' (ነባሪ) = መልዕክት አይላክም፤
 * "ቅድመ-እይታ" ብቻ ይቀመጣል። አቅራቢ በኋላ በ sms_send_via_provider() ይጨመራል።
 */

declare(strict_types=1);

const SMS_SHOP_NAME = 'ተክሉ ምግብ ቤት';
const SMS_MAX_ATTEMPTS = 5;
const SMS_SETTLE_SECONDS = 15;
/** የማስቀመጫ ጊዜ (retention): preview/skipped 90 ቀን፣ sent 180 ቀን። pending/failed አይጠፉም። */
const SMS_RETENTION_PREVIEW_DAYS = 90;
const SMS_RETENTION_SENT_DAYS = 180;

function sms_provider_name(): string {
    $p = getenv('SMS_PROVIDER');
    if ($p === false || trim((string)$p) === '') {
        // Plesk shared hosting: config/local.php ውስጥ 'SMS_PROVIDER' => 'off'
        $p = function_exists('tf_local_cfg') ? tf_local_cfg('SMS_PROVIDER') : null;
    }
    $p = strtolower(trim((string)($p ?: 'off')));
    return $p === '' ? 'off' : $p;
}

/** የአቅራቢ አስማሚ (adapter) ተጽፏል? አሁን የለም → መልዕክት አይላክም። */
function sms_provider_available(): bool {
    return in_array(sms_provider_name(), sms_supported_providers(), true);
}

function sms_supported_providers(): array {
    return []; // በኋላ: ['smsethiopia'] ወይም ['afromessage']
}

function sms_tables_ready(PDO $pdo): bool {
    static $ready = null;
    if ($ready === null) {
        try {
            $n = (int)$pdo->query("SELECT COUNT(*) FROM information_schema.tables
                WHERE table_schema = DATABASE() AND table_name IN ('sms_outbox','sms_state')")->fetchColumn();
            $ready = ($n === 2);
        } catch (Throwable $e) {
            $ready = false;
        }
    }
    return $ready;
}

/**
 * ስልክ ቁጥርን ወደ +2519XXXXXXXX (ወይም +2517… Safaricom) ቅርጽ ይቀይራል፤
 * ትክክል ካልሆነ null። የሚቀበላቸው: 09…፣ 9…፣ +2519…፣ 2519…፣ +25109…፣
 * 07…፣ 7…፣ +2517…፣ 2517…፣ +25107…፣ 00251… (ቦታ/ሰረዝ ቢኖርም)።
 */
function sms_normalize_phone(?string $raw): ?string {
    $d = preg_replace('/\D+/', '', (string)$raw);
    if ($d === null || $d === '') return null;
    if (str_starts_with($d, '00251')) $d = substr($d, 2);          // 00251… → 251…
    if (strlen($d) === 13 && str_starts_with($d, '2510')) $d = substr($d, 4); // +25109… → 9…
    elseif (strlen($d) === 12 && str_starts_with($d, '251')) $d = substr($d, 3);
    elseif (strlen($d) === 10 && $d[0] === '0') $d = substr($d, 1);
    if (strlen($d) !== 9 || !in_array($d[0], ['9', '7'], true)) return null;
    return '+251' . $d;
}

function sms_money(float $v): string {
    return number_format($v, abs($v - round($v)) < 0.005 ? 0 : 2, '.', ',');
}

function sms_qty(float $q): string {
    $s = rtrim(rtrim(number_format($q, 3, '.', ''), '0'), '.');
    return $s === '' ? '0' : $s;
}

/** ክፍሎች ብዛት: ላቲን/ASCII ብቻ 160 (ከተከፋፈለ 153)፣ አማርኛ (Unicode) 70 (ከተከፋፈለ 67)። */
function sms_parts(string $msg): int {
    $len = mb_strlen($msg, 'UTF-8');
    if ($len === 0) return 0;
    if (preg_match('/^[\x00-\x7F]*$/', $msg)) {
        return $len <= 160 ? 1 : (int)ceil($len / 153);
    }
    return $len <= 70 ? 1 : (int)ceil($len / 67);
}

/** አንድ ዕቃ: ብዛት 1 ከሆነ ስሙ ብቻ፣ ከ1 በታች ከሆነ «እንጀራ 0.5»፣ በላይ ከሆነ «ፍርፍር×2»። */
function sms_item_label(array $it): string {
    $name = trim((string)$it['name']);
    $q = (float)$it['qty'];
    if (abs($q - 1.0) < 0.0005) return $name;
    if ($q < 1.0) return $name . ' ' . sms_qty($q);
    return $name . '×' . sms_qty($q);
}

/**
 * የአንድ ካርድ እንቅስቃሴ መልዕክት ጽሑፍ። null = መልዕክት አያስፈልግም።
 * ዕቃዎች ሁሉም ይጻፋሉ (አይቆረጡም)። ምንም ጊዜ የካርድ ቁጥር፣ PIN ወይም QR አይገባም።
 * ምሳሌ: «ተክሉ ምግብ ቤት፦ ፍርፍር×2፣ ቡና፣ እንጀራ 0.5 = 285 ብር ተከፍሏል። ቀድሞ 1,335፣ ቀሪ 1,050 ብር።»
 *
 * @param array $tx   card_transactions ረድፍ
 * @param array $ctx  ['items' => [[name, qty], ...], 'sale_total' => float|null, 'other_name' => string|null]
 */
function sms_build_message(array $tx, array $ctx = []): ?string {
    $type = (string)$tx['tx_type'];
    $amt = (float)$tx['amount'];
    $after = sms_money((float)$tx['balance_after']);
    $before = isset($tx['balance_before']) && $tx['balance_before'] !== null
        ? 'ቀድሞ ' . sms_money((float)$tx['balance_before']) . '፣ ' : '';
    $p = SMS_SHOP_NAME . '፦ ';

    if ($type === 'purchase') {
        $items = $ctx['items'] ?? [];
        $list = implode('፣ ', array_map('sms_item_label', $items));
        $saleTotal = $ctx['sale_total'] ?? null;
        $isShare = $saleTotal !== null && ((float)$saleTotal - $amt) > 0.009;
        $head = $list !== '' ? $list : 'ግዢ';
        if ($isShare) {
            return $p . $head . ' (ጠቅላላ ' . sms_money((float)$saleTotal) . ' ብር)። ድርሻዎ '
                . sms_money($amt) . ' ብር ተከፍሏል። ' . $before . 'ቀሪ ' . $after . ' ብር።';
        }
        return $p . $head . ' = ' . sms_money($amt) . ' ብር ተከፍሏል። ' . $before . 'ቀሪ ' . $after . ' ብር።';
    }
    if ($type === 'topup') {
        return $p . sms_money($amt) . ' ብር ወደ ካርድዎ ገብቷል። ' . $before . 'ቀሪ ' . $after . ' ብር።';
    }
    if ($type === 'refund') {
        $items = $ctx['items'] ?? [];
        $list = implode('፣ ', array_map('sms_item_label', $items));
        $head = $list !== '' ? $list . ' = ' : '';
        return $p . $head . sms_money($amt) . ' ብር ወደ ካርድዎ ተመልሷል። ' . $before . 'ቀሪ ' . $after . ' ብር።';
    }
    if ($type === 'transfer_out') {
        $n = trim((string)($ctx['other_name'] ?? ''));
        return $p . sms_money($amt) . ' ብር ' . ($n !== '' ? 'ወደ ' . $n . ' ' : '')
            . 'ከካርድዎ ተልኳል። ' . $before . 'ቀሪ ' . $after . ' ብር።';
    }
    if ($type === 'transfer_in') {
        $n = trim((string)($ctx['other_name'] ?? ''));
        return $p . sms_money($amt) . ' ብር ' . ($n !== '' ? 'ከ' . $n . ' ' : '')
            . 'ተቀብለዋል። ' . $before . 'ቀሪ ' . $after . ' ብር።';
    }
    return null; // adjustment እና ሌሎች: መልዕክት አይላክም
}

function sms_get_state(PDO $pdo, string $k): ?string {
    $st = $pdo->prepare("SELECT v FROM sms_state WHERE k = :k");
    $st->execute([':k' => $k]);
    $v = $st->fetchColumn();
    return $v === false ? null : (string)$v;
}

function sms_set_state(PDO $pdo, string $k, string $v): void {
    $pdo->prepare("INSERT INTO sms_state (k, v) VALUES (:k, :v) ON DUPLICATE KEY UPDATE v = VALUES(v)")
        ->execute([':k' => $k, ':v' => $v]);
}

/** የድሮ መልዕክቶችን ያጠፋል (ስልክ+ቀሪ ብር ለዘላለም አይቀመጥም)። pending/failed/sending አይነኩም። */
function sms_purge_old(PDO $pdo): int {
    $n = 0;
    $n += $pdo->exec("DELETE FROM sms_outbox
        WHERE status IN ('preview','skipped')
          AND created_at < (NOW() - INTERVAL " . SMS_RETENTION_PREVIEW_DAYS . " DAY)");
    $n += $pdo->exec("DELETE FROM sms_outbox
        WHERE status = 'sent'
          AND COALESCE(sent_at, created_at) < (NOW() - INTERVAL " . SMS_RETENTION_SENT_DAYS . " DAY)");
    return (int)$n;
}

/**
 * አዳዲስ የካርድ እንቅስቃሴዎችን ወደ sms_outbox ያዘጋጃል። የተዘጋጁ ብዛት ይመልሳል።
 *
 * መጥፋት እንዳይኖር: watermark ብቻ አይደለም — ከ floor በላይ ያሉ፣ ገና outbox
 * የሌላቸው እንቅስቃሴዎች ሁሉ (anti-join) ይፈለጋሉ። ስለዚህ ዘግይቶ commit የሆነ
 * ወይም created_at NULL የሆነ እንቅስቃሴም አይጠፋም። ድግግሞሽ በ UNIQUE(card_tx_id)
 * + INSERT IGNORE ይከላከላል። አንድ መጥፎ ረድፍ (poison) ሌሎቹን አያቆምም።
 */
function sms_generate(PDO $pdo, int $limit = 100): int {
    if (!sms_tables_ready($pdo)) return 0;
    try {
        $got = (int)$pdo->query("SELECT GET_LOCK('tf_sms_generate', 0)")->fetchColumn();
    } catch (Throwable $e) {
        error_log('sms_generate lock: ' . $e->getMessage());
        return 0;
    }
    if ($got !== 1) return 0;
    $made = 0;
    try {
        // floor ከሌለ (የድሮ migration): ከአሁኑ watermark ጀምሮ ብቻ — የድሮ backlog የለም።
        $floor = sms_get_state($pdo, 'floor_card_tx_id');
        if ($floor === null) {
            $floor = sms_get_state($pdo, 'last_card_tx_id') ?? '0';
            sms_set_state($pdo, 'floor_card_tx_id', $floor);
        }
        // በቀን አንድ ጊዜ የድሮ መልዕክቶችን ማጽዳት
        $today = date('Y-m-d');
        if (sms_get_state($pdo, 'last_purge_date') !== $today) {
            try { sms_purge_old($pdo); } catch (Throwable $e) { error_log('sms purge: ' . $e->getMessage()); }
            sms_set_state($pdo, 'last_purge_date', $today);
        }
        $st = $pdo->prepare("
            SELECT t.*, ct.phone AS customer_phone
            FROM card_transactions t
            LEFT JOIN contacts ct ON ct.id = t.customer_id
            LEFT JOIN sms_outbox o ON o.card_tx_id = t.id
            WHERE t.id > :floor AND o.id IS NULL
              AND (t.created_at IS NULL OR t.created_at <= (NOW() - INTERVAL " . SMS_SETTLE_SECONDS . " SECOND))
            ORDER BY t.id ASC LIMIT " . (int)$limit);
        $st->execute([':floor' => (int)$floor]);
        $provider = sms_provider_name();
        $live = $provider !== 'off' && sms_provider_available();
        $maxId = (int)(sms_get_state($pdo, 'last_card_tx_id') ?? '0');
        foreach ($st->fetchAll() as $tx) {
            $txId = (int)$tx['id'];
            try {
                $ctx = sms_context_for_tx($pdo, $tx);
                $msg = sms_build_message($tx, $ctx);
                $phone = sms_normalize_phone($tx['customer_phone'] ?? null);
                $status = 'skipped';
                $err = null;
                if ($msg === null) {
                    $err = 'የዚህ እንቅስቃሴ መልዕክት አያስፈልግም';
                    $msg = '';
                    $phone = null; // መልዕክት ለሌለው ረድፍ ስልክ አይቀመጥም
                } elseif ($phone === null) {
                    $err = 'ስልክ ቁጥር የለም ወይም ትክክል አይደለም';
                } else {
                    $status = $live ? 'pending' : 'preview';
                }
                sms_insert_outbox($pdo, $tx, $phone, $msg, $status, $provider, $err);
                $made++;
            } catch (Throwable $e) {
                // Poison row: ሌሎቹ እንዳይቆሙ skipped ሆኖ ይመዘገባል፣ ስህተቱ ይጻፋል።
                error_log('sms_generate tx ' . $txId . ': ' . $e->getMessage());
                try {
                    sms_insert_outbox($pdo, $tx, null, '', 'skipped', $provider,
                        'ስህተት: ' . mb_substr($e->getMessage(), 0, 200));
                    $made++;
                } catch (Throwable $e2) {
                    // ይህም ካልተሳካ ረድፉ በሚቀጥለው tick እንደገና ይሞከራል (anti-join)።
                    error_log('sms_generate tx ' . $txId . ' skipped-insert: ' . $e2->getMessage());
                    continue;
                }
            }
            if ($txId > $maxId) $maxId = $txId;
        }
        sms_set_state($pdo, 'last_card_tx_id', (string)$maxId);
    } catch (Throwable $e) {
        error_log('sms_generate: ' . $e->getMessage());
    } finally {
        try { $pdo->query("SELECT RELEASE_LOCK('tf_sms_generate')")->fetchColumn(); } catch (Throwable $e) {}
    }
    return $made;
}

function sms_insert_outbox(PDO $pdo, array $tx, ?string $phone, string $msg, string $status, string $provider, ?string $err): void {
    $pdo->prepare("
        INSERT IGNORE INTO sms_outbox
          (card_tx_id, customer_id, phone, message, parts, status, provider, idempotency_key, last_error, created_at)
        VALUES (:tx, :cid, :ph, :msg, :parts, :st, :prov, :idem, :err, NOW())
    ")->execute([
        ':tx' => (int)$tx['id'],
        ':cid' => isset($tx['customer_id']) && $tx['customer_id'] !== null ? (int)$tx['customer_id'] : null,
        ':ph' => $phone, ':msg' => $msg, ':parts' => sms_parts($msg),
        ':st' => $status, ':prov' => $provider,
        ':idem' => 'tf-sms-' . (int)$tx['id'], ':err' => $err,
    ]);
}

function sms_context_for_tx(PDO $pdo, array $tx): array {
    $ctx = [];
    $type = (string)$tx['tx_type'];
    if (in_array($type, ['purchase', 'refund'], true) && !empty($tx['sale_id'])) {
        $st = $pdo->prepare("SELECT p.name_am AS name, si.quantity AS qty
            FROM sale_items si JOIN products p ON p.id = si.product_id
            WHERE si.sale_id = :s ORDER BY si.id");
        $st->execute([':s' => (int)$tx['sale_id']]);
        $ctx['items'] = array_map(fn($r) => ['name' => $r['name'], 'qty' => (float)$r['qty']], $st->fetchAll());
        $st2 = $pdo->prepare("SELECT grand_total FROM sales WHERE id = :s");
        $st2->execute([':s' => (int)$tx['sale_id']]);
        $gt = $st2->fetchColumn();
        $ctx['sale_total'] = $gt === false ? null : (float)$gt;
    }
    if (in_array($type, ['transfer_out', 'transfer_in'], true)) {
        if (preg_match('/(?:ወደ|ከ)\s+(\S+)/u', (string)($tx['notes'] ?? ''), $m)) {
            $st = $pdo->prepare("SELECT ct.name FROM customer_cards c JOIN contacts ct ON ct.id = c.customer_id
                WHERE c.card_number = :n LIMIT 1");
            $st->execute([':n' => $m[1]]);
            $nm = $st->fetchColumn();
            if ($nm) $ctx['other_name'] = (string)$nm;
        }
    }
    return $ctx;
}

/** በሚቀጥለው ሙከራ ድረስ መጠበቅ (backoff): 1 ደቂቃ፣ 5፣ 15፣ 60፣ 360 ደቂቃ። */
function sms_backoff_seconds(int $attempt): int {
    $steps = [60, 300, 900, 3600, 21600];
    return $steps[min(max($attempt, 1), count($steps)) - 1];
}

/**
 * በአቅራቢው መላክ። ['ok'=>bool,'id'=>?string,'error'=>?string]።
 * $row ውስጥ idempotency_key አለ — አቅራቢው timeout ቢሆንም ድግግሞሽ እንዳይላክ
 * ተመሳሳይ ቁልፍ ለእያንዳንዱ ሙከራ መላክ አለበት። አቅራቢ ሲጨመር እዚህ ይሞላል።
 */
function sms_send_via_provider(array $row): array {
    return ['ok' => false, 'error' => 'አቅራቢ አልተገናኘም'];
}

/**
 * የ pending መልዕክቶችን ይልካል (አቅራቢ ሲኖር ብቻ)። የተላኩ ብዛት ይመልሳል።
 * እያንዳንዱ ረድፍ ከመላኩ በፊት claim ይሆናል (pending → sending) ስለዚህ ሁለት
 * tick በአንድ ጊዜ ቢሮጡም አንድ መልዕክት ሁለት ጊዜ አይላክም። ወድቆ የቀረ
 * 'sending' (10 ደቂቃ በላይ) ወደ pending ይመለሳል — idempotency_key ድግግሞሽን ይከላከላል።
 */
function sms_dispatch(PDO $pdo, int $limit = 20): int {
    if (!sms_tables_ready($pdo) || !sms_provider_available()) return 0;
    try {
        $got = (int)$pdo->query("SELECT GET_LOCK('tf_sms_dispatch', 0)")->fetchColumn();
    } catch (Throwable $e) {
        error_log('sms_dispatch lock: ' . $e->getMessage());
        return 0;
    }
    if ($got !== 1) return 0;
    $sent = 0;
    try {
        $pdo->exec("UPDATE sms_outbox SET status='pending'
            WHERE status='sending' AND next_attempt_at IS NOT NULL
              AND next_attempt_at < (NOW() - INTERVAL 10 MINUTE)");
        $st = $pdo->prepare("SELECT * FROM sms_outbox
            WHERE status = 'pending' AND attempts < :m
              AND (next_attempt_at IS NULL OR next_attempt_at <= NOW())
            ORDER BY id LIMIT " . (int)$limit);
        $st->execute([':m' => SMS_MAX_ATTEMPTS]);
        foreach ($st->fetchAll() as $row) {
            // Claim: አንድ tick ብቻ እንዲልከው
            $claim = $pdo->prepare("UPDATE sms_outbox
                SET status='sending', attempts=attempts+1, next_attempt_at=NOW()
                WHERE id=:id AND status='pending'");
            $claim->execute([':id' => $row['id']]);
            if ($claim->rowCount() !== 1) continue;
            $row['attempts'] = (int)$row['attempts'] + 1;
            if (empty($row['idempotency_key'])) $row['idempotency_key'] = 'tf-sms-' . (int)$row['card_tx_id'];
            try {
                $res = sms_send_via_provider($row);
            } catch (Throwable $e) {
                $res = ['ok' => false, 'error' => $e->getMessage()];
            }
            if (!empty($res['ok'])) {
                $pdo->prepare("UPDATE sms_outbox SET status='sent', sent_at=NOW(), next_attempt_at=NULL, provider_msg_id=:m, last_error=NULL WHERE id=:id AND status='sending'")
                    ->execute([':m' => $res['id'] ?? null, ':id' => $row['id']]);
                $sent++;
            } else {
                $att = (int)$row['attempts'];
                $failed = $att >= SMS_MAX_ATTEMPTS;
                $pdo->prepare("UPDATE sms_outbox SET status=:s,
                        next_attempt_at = :next, last_error=:e
                    WHERE id=:id AND status='sending'")
                    ->execute([
                        ':s' => $failed ? 'failed' : 'pending',
                        ':next' => $failed ? null : date('Y-m-d H:i:s', time() + sms_backoff_seconds($att)),
                        ':e' => mb_substr((string)($res['error'] ?? 'ያልታወቀ ስህተት'), 0, 250),
                        ':id' => $row['id'],
                    ]);
            }
        }
    } catch (Throwable $e) {
        error_log('sms_dispatch: ' . $e->getMessage());
    } finally {
        try { $pdo->query("SELECT RELEASE_LOCK('tf_sms_dispatch')")->fetchColumn(); } catch (Throwable $e) {}
    }
    return $sent;
}
