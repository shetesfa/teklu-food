<?php
/**
 * ተክሉ ፉድ እና ቢዝነስ ማኔጅመንት (Teklu Food & Business Management)
 * የተጠቃሚዎች እንቅስቃሴ እና ኦዲት ሎግ API (Activity & Audit Log API)
 */

declare(strict_types=1);

require_once __DIR__ . '/../config/db.php';
require_once __DIR__ . '/../helpers/response.php';
require_once __DIR__ . '/../helpers/auth.php';
require_once __DIR__ . '/../helpers/audit.php';

$user = get_authenticated_user();
$pdo = get_db_connection();
$action = $_GET['action'] ?? 'list';

// 1. የተከፈተ ገጽን መመዝገብ (Log Page View — Any Authenticated User)
if ($action === 'log_page') {
    $data = get_request_data();
    $page_id = trim((string)($data['page_id'] ?? ''));
    $page_label = trim((string)($data['page_label'] ?? $page_id));
    if ($page_id !== '') {
        log_audit((int)$user['id'], 'PAGE_VIEW', 'page', substr($page_id, 0, 50), null, [
            'page_id'    => $page_id,
            'page_label' => $page_label,
        ]);
    }
    send_success('ተመዝግቧል');
}

// 2. መውጣትን መመዝገብ (Log Logout)
if ($action === 'log_logout') {
    log_audit((int)$user['id'], 'USER_LOGOUT', 'users', (string)$user['id'], null, [
        'username' => $user['username'],
    ]);
    send_success('ተመዝግቧል');
}

// 3. የኦዲት ሎግ ዝርዝር (Super Admin ሁሉንም፣ Admin የ worker እና የራሱን)
if ($action === 'list') {
    require_admin($user);
    $role = normalize_role($user['role'] ?? '');

    $from = $_GET['from'] ?? null;
    $to = $_GET['to'] ?? null;
    $filterUserId = (int)($_GET['user_id'] ?? 0);
    $filterAction = trim((string)($_GET['action_type'] ?? ''));
    $q = trim((string)($_GET['q'] ?? ''));
    $limit = max(1, min(500, (int)($_GET['limit'] ?? 100)));
    $offset = max(0, (int)($_GET['offset'] ?? 0));

    $w = ['1=1'];
    $p = [];

    // Admin cannot inspect super_admin logs
    if ($role === 'admin') {
        $w[] = "(u.role IS NULL OR u.role <> 'super_admin')";
    }

    if ($from && preg_match('/^\d{4}-\d{2}-\d{2}$/', $from)) {
        $w[] = 'DATE(a.created_at) >= :f';
        $p[':f'] = $from;
    }
    if ($to && preg_match('/^\d{4}-\d{2}-\d{2}$/', $to)) {
        $w[] = 'DATE(a.created_at) <= :t';
        $p[':t'] = $to;
    }
    if ($filterUserId > 0) {
        $w[] = 'a.user_id = :uid';
        $p[':uid'] = $filterUserId;
    }
    if ($filterAction !== '') {
        $w[] = 'a.action = :act';
        $p[':act'] = $filterAction;
    }
    if ($q !== '') {
        $like = '%' . str_replace(['\\', '%', '_'], ['\\\\', '\\%', '\\_'], $q) . '%';
        $w[] = '(u.full_name LIKE :q OR u.username LIKE :q OR a.action LIKE :q OR a.entity_type LIKE :q OR a.entity_id LIKE :q OR a.new_values LIKE :q OR a.old_values LIKE :q)';
        $p[':q'] = $like;
    }

    $where = implode(' AND ', $w);
    $base = "FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id WHERE $where";

    $stCnt = $pdo->prepare("SELECT COUNT(*) $base");
    $stCnt->execute($p);
    $totalCount = (int)$stCnt->fetchColumn();

    $st = $pdo->prepare("
        SELECT a.id, a.user_id, a.action, a.entity_type, a.entity_id,
               a.old_values, a.new_values, a.ip_address, a.created_at,
               u.full_name AS user_name, u.username, u.role AS user_role
        $base
        ORDER BY a.created_at DESC, a.id DESC
        LIMIT $limit OFFSET $offset
    ");
    $st->execute($p);
    $rows = $st->fetchAll();

    foreach ($rows as &$r) {
        $r['old'] = $r['old_values'] ? (json_decode((string)$r['old_values'], true) ?: null) : null;
        $r['new'] = $r['new_values'] ? (json_decode((string)$r['new_values'], true) ?: null) : null;
        unset($r['old_values'], $r['new_values']);
    }
    unset($r);

    // Users list for filter dropdown
    if ($role === 'super_admin') {
        $users = $pdo->query("SELECT id, full_name, username, role FROM users ORDER BY full_name")->fetchAll();
    } else {
        $users = $pdo->query("SELECT id, full_name, username, role FROM users WHERE role <> 'super_admin' ORDER BY full_name")->fetchAll();
    }

    send_success('የእንቅስቃሴ ኦዲት ሎግ', [
        'rows'     => $rows,
        'total'    => $totalCount,
        'has_more' => ($offset + count($rows)) < $totalCount,
        'users'    => $users,
    ]);
}

send_error('ያልታወቀ ክንውን', 404);
