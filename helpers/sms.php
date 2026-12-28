<?php
/**
 * ተክሉ ምግብ ቤት — የኤስኤምኤስ ማሳወቂያ (SMS notifications)
 *
 * ንድፍ: የገንዘብ ኮዱን (ሽያጭ፣ ካርድ ክፍያ፣ ብር መሙላት) አይነካም። ከ card_transactions
 * ሠንጠረዥ በማንበብ መልዕክት ያዘጋጃል። ስለዚህ መልዕክት ሽያጭን ሊያቋርጥ አይችልም።
 *
 * SMS_PROVIDER (env): 'off' (ነባሪ) = መልዕክት አይላክም፤ "ቅድመ-እይታ" ብቻ ይቀመጣል።
 * የኤፒአይ አቅራቢ በኋላ በ sms_send_via_provider() ውስጥ ይጨመራል።
 */

declare(strict_types=1);

const SMS_SHOP_NAME = 'ተክሉ ምግብ ቤት';
const SMS_MAX_ATTEMPTS = 5;
const SMS_SETTLE_SECONDS = 15;

function sms_provider_name(): string {
    $p = strtolower(trim((string)(getenv('SMS_PROVIDER') ?: 'off')));
    return $p === '' ? 'off' : $p;
}

/** የአቅራቢ አስማሚ (adapter) ተጽፏል? አሁን የለም → መልዕክት አይላክም። */
function sms_provider_available(): bool {
    return in_array(sms_provider_name(), sms_supported_providers(), true);
}

function sms_supported_providers(): array {
    return []; // በኋላ: ['smshub'] ወይም ['afromessage']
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

/** ስልክ ቁጥርን ወደ +2519XXXXXXXX (ወይም +2517…) ቅርጽ ይቀይራል፤ ትክክል ካልሆነ null። */
function sms_normalize_phone(?string $raw): ?string {
    $d = preg_replace('/\D+/', '', (string)$raw);
    if ($d === null || $d === '') return null;
    if (strlen($d) === 12 && str_starts_with($d, '251')) $d = substr($d, 3);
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

/** ክፍሎች ብዛት: ላቲን/ASCII ብቻ 160፣ አማርኛ (Unicode) 70 (ከተከፋፈለ 67)። */
function sms_parts(string $msg): int {
    $len = mb_strlen($msg, 'UTF-8');
    if (preg_match('/^[\x00-\x7F]*$/', $msg)) {
        return $len <= 160 ? 1 : (int)ceil($len / 153);
    }
    return $len <= 70 ? 1 : (int)ceil($len / 67);
}

/**
 * የአንድ ካርድ እንቅስቃሴ መልዕክት ጽሑፍ። null = መልዕክት አያስፈልግም።
 * ምንም ጊዜ የካርድ ቁጥር፣ PIN ወይም QR አይገባም።
 *
 * @param array $tx   card_transactions ረድፍ
 * @param array $ctx  ['items' => [[name, qty], ...], 'sale_total' => float|null, 'other_name' => string|null]
 */
function sms_build_message(array $tx, array $ctx = []): ?string {
    $type = (string)$tx['tx_type'];
    $amt = (float)$tx['amount'];
    $after = sms_money((float)$tx['balance_after']);
    $p = SMS_SHOP_NAME . '፦ ';

    if ($type === 'purchase') {
        $items = $ctx['items'] ?? [];
        $parts = [];
        foreach (array_slice($items, 0, 3) as $it) {
            $parts[] = $it['name'] . '×' . sms_qty((float)$it['qty']);
        }
        $list = implode('፣ ', $parts);
        if (count($items) > 3) $list .= ' እና ሌሎች';
        $saleTotal = $ctx['sale_total'] ?? null;
        $isShare = $saleTotal !== null && ((float)$saleTotal - $amt) > 0.009;
        $head = $list !== '' ? $list : 'ግዢ';
        if ($isShare) {
            return $p . $head . ' (ጠቅላላ ' . sms_money((float)$saleTotal) . ' ብር)። ድርሻዎ ' . sms_money($amt)
                . ' ብር ከካርድዎ ተቆርጧል። ቀሪ ' . $after . ' ብር።';
        }
        return $p . $head . ' = ' . sms_money($amt) . ' ብር ከካርድዎ ተቆርጧል። ቀሪ ' . $after . ' ብር።';
    }
    if ($type === 'topup') {
        return $p . sms_money($amt) . ' ብር ወደ ካርድዎ ገብቷል። ቀሪ ' . $after . ' ብር።';
    }
    if ($type === 'refund') {
        return $p . sms_money($amt) . ' ብር ወደ ካርድዎ ተመልሷል። ቀሪ ' . $after . ' ብር።';
    }
    if ($type === 'transfer_out') {
        $n = trim((string)($ctx['other_name'] ?? ''));
        return $p . sms_money($amt) . ' ብር ' . ($n !== '' ? 'ወደ ' . $n . ' ' : '') . 'ከካርድዎ ተልኳል። ቀሪ ' . $after . ' ብር።';
    }
    if ($type === 'transfer_in') {
        $n = trim((string)($ctx['other_name'] ?? ''));
        return $p . sms_money($amt) . ' ብር ' . ($n !== '' ? 'ከ' . $n . ' ' : '') . 'ተቀብለዋል። ቀሪ ' . $after . ' ብር።';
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

/** አዳዲስ የካርድ እንቅስቃሴዎችን ወደ sms_outbox ያዘጋጃል። የተዘጋጁ ብዛት ይመልሳል። */
function sms_generate(PDO $pdo, int $limit = 100): int {
    if (!sms_tables_ready($pdo)) return 0;
    $got = (int)$pdo->query("SELECT GET_LOCK('tf_sms_generate', 0)")->fetchColumn();
    if ($got !== 1) return 0;
    $made = 0;
    try {
        $last = (int)(sms_get_state($pdo, 'last_card_tx_id') ?? '0');
        // የቅርብ ጊዜ (<15 ሰከንድ) እንቅስቃሴዎች ገና commit ላይደርሱ ስለሚችሉ ይጠበቃሉ።
        $st = $pdo->prepare("
            SELECT t.*, ct.phone AS customer_phone
            FROM card_transactions t
            LEFT JOIN contacts ct ON ct.id = t.customer_id
            WHERE t.id > :last AND t.created_at <= (NOW() - INTERVAL " . SMS_SETTLE_SECONDS . " SECOND)
            ORDER BY t.id ASC LIMIT " . (int)$limit);
        $st->execute([':last' => $last]);
        $provider = sms_provider_name();
        $live = $provider !== 'off' && sms_provider_available();
        foreach ($st->fetchAll() as $tx) {
            $ctx = sms_context_for_tx($pdo, $tx);
            $msg = sms_build_message($tx, $ctx);
            $phone = sms_normalize_phone($tx['customer_phone'] ?? null);
            $status = 'skipped';
            $err = null;
            if ($msg === null) {
                $err = 'የዚህ እንቅስቃሴ መልዕክት አያስፈልግም';
                $msg = '';
            } elseif ($phone === null) {
                $err = 'ስልክ ቁጥር የለም ወይም ትክክል አይደለም';
            } else {
                $status = $live ? 'pending' : 'preview';
            }
            $pdo->prepare("
                INSERT IGNORE INTO sms_outbox
                  (card_tx_id, customer_id, phone, message, parts, status, provider, last_error, created_at)
                VALUES (:tx, :cid, :ph, :msg, :parts, :st, :prov, :err, NOW())
            ")->execute([
                ':tx' => (int)$tx['id'], ':cid' => $tx['customer_id'] !== null ? (int)$tx['customer_id'] : null,
                ':ph' => $phone, ':msg' => $msg, ':parts' => $msg === '' ? 0 : sms_parts($msg),
                ':st' => $status, ':prov' => $provider, ':err' => $err,
            ]);
            sms_set_state($pdo, 'last_card_tx_id', (string)(int)$tx['id']);
            $made++;
        }
    } finally {
        $pdo->query("SELECT RELEASE_LOCK('tf_sms_generate')")->fetchColumn();
    }
    return $made;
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

/** በአቅራቢው መላክ። ['ok'=>bool,'id'=>?string,'error'=>?string]። አቅራቢ ሲጨመር እዚህ ይሞላል። */
function sms_send_via_provider(array $row): array {
    return ['ok' => false, 'error' => 'አቅራቢ አልተገናኘም'];
}

/** የ pending መልዕክቶችን ይልካል (አቅራቢ ሲኖር ብቻ)። የተላኩ ብዛት ይመልሳል። */
function sms_dispatch(PDO $pdo, int $limit = 20): int {
    if (!sms_tables_ready($pdo) || !sms_provider_available()) return 0;
    $got = (int)$pdo->query("SELECT GET_LOCK('tf_sms_dispatch', 0)")->fetchColumn();
    if ($got !== 1) return 0;
    $sent = 0;
    try {
        $st = $pdo->prepare("SELECT * FROM sms_outbox WHERE status = 'pending' AND attempts < :m ORDER BY id LIMIT " . (int)$limit);
        $st->execute([':m' => SMS_MAX_ATTEMPTS]);
        foreach ($st->fetchAll() as $row) {
            $res = sms_send_via_provider($row);
            if (!empty($res['ok'])) {
                $pdo->prepare("UPDATE sms_outbox SET status='sent', sent_at=NOW(), attempts=attempts+1, provider_msg_id=:m, last_error=NULL WHERE id=:id")
                    ->execute([':m' => $res['id'] ?? null, ':id' => $row['id']]);
                $sent++;
            } else {
                $att = (int)$row['attempts'] + 1;
                $pdo->prepare("UPDATE sms_outbox SET attempts=:a, status=:s, last_error=:e WHERE id=:id")
                    ->execute([':a' => $att, ':s' => $att >= SMS_MAX_ATTEMPTS ? 'failed' : 'pending',
                               ':e' => mb_substr((string)($res['error'] ?? 'ያልታወቀ ስህተት'), 0, 250), ':id' => $row['id']]);
            }
        }
    } finally {
        $pdo->query("SELECT RELEASE_LOCK('tf_sms_dispatch')")->fetchColumn();
    }
    return $sent;
}
