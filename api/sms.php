<?php
/**
 * ተክሉ ምግብ ቤት — የኤስኤምኤስ ማሳወቂያ API
 *  tick   : (ማንኛውም ገብቶ ያለ ተጠቃሚ) አዳዲስ መልዕክቶችን ያዘጋጃል/ይልካል — ሽያጭን ፈጽሞ አያቋርጥም
 *  list   : (አስተዳዳሪ) የመልዕክቶች ዝርዝር
 */

declare(strict_types=1);

require_once __DIR__ . '/../config/db.php';
require_once __DIR__ . '/../helpers/response.php';
require_once __DIR__ . '/../helpers/auth.php';
require_once __DIR__ . '/../helpers/sms.php';

$user = get_authenticated_user();
$pdo = get_db_connection();
$action = $_GET['action'] ?? 'list';

if ($action === 'tick') {
    try {
        $made = sms_generate($pdo);
        $sent = sms_dispatch($pdo);
        send_success('ተፈጽሟል', ['generated' => $made, 'sent' => $sent]);
    } catch (Throwable $e) {
        error_log('sms tick: ' . $e->getMessage());
        send_success('ተፈጽሟል', ['generated' => 0, 'sent' => 0]);
    }
}

if ($action === 'list') {
    require_admin($user);
    $provider = sms_provider_name();
    $base = [
        'provider' => $provider,
        'live' => ($provider !== 'off' && sms_provider_available()),
        'tables_ready' => sms_tables_ready($pdo),
    ];
    if (!$base['tables_ready']) {
        send_success('ዝግጁ አይደለም', $base + ['rows' => [], 'counts' => new stdClass()]);
    }
    $status = $_GET['status'] ?? '';
    $where = '';
    $params = [];
    if (in_array($status, ['preview', 'pending', 'sending', 'sent', 'failed', 'skipped'], true)) {
        $where = 'WHERE o.status = :s';
        $params[':s'] = $status;
    }
    $st = $pdo->prepare("
        SELECT o.id, o.status, o.message, o.parts, o.phone, o.attempts, o.next_attempt_at, o.last_error, o.created_at, o.sent_at,
               ct.name AS customer_name
        FROM sms_outbox o LEFT JOIN contacts ct ON ct.id = o.customer_id
        $where ORDER BY o.id DESC LIMIT 100");
    $st->execute($params);
    $rows = $st->fetchAll();
    foreach ($rows as &$r) {
        $r['phone_masked'] = $r['phone'] ? substr($r['phone'], 0, 5) . '****' . substr($r['phone'], -3) : null;
        unset($r['phone']);
    }
    unset($r);
    $counts = $pdo->query("SELECT status, COUNT(*) c, COALESCE(SUM(parts),0) p FROM sms_outbox GROUP BY status")->fetchAll();
    $cmap = [];
    foreach ($counts as $c) $cmap[$c['status']] = ['count' => (int)$c['c'], 'parts' => (int)$c['p']];
    send_success('ተሳክቷል', $base + ['rows' => $rows, 'counts' => $cmap ?: new stdClass()]);
}

send_error('ያልታወቀ እርምጃ', 400);
