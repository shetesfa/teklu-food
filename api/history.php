<?php
/**
 * ተክሉ ምግብ ቤት — የታሪክ API (ሽያጭ / ግዢ(ርክክብ) / ክምችት እንቅስቃሴ)
 * ሁሉም ማጣሪያዎች በሰርቨር ላይ ይሰራሉ፤ ገጽ በገጽ (limit/offset) ይመልሳል።
 *   GET history.php?action=options
 *   GET history.php?type=sales|purchases|stock&from=YYYY-MM-DD&to=YYYY-MM-DD&q=...
 */

declare(strict_types=1);

require_once __DIR__ . '/../config/db.php';
require_once __DIR__ . '/../helpers/response.php';
require_once __DIR__ . '/../helpers/auth.php';

$user = get_authenticated_user();
$pdo = get_db_connection();
$action = $_GET['action'] ?? 'list';

function hist_date(?string $v): ?string {
    if ($v === null || $v === '') return null;
    return preg_match('/^\d{4}-\d{2}-\d{2}$/', $v) ? $v : null;
}

if ($action === 'options') {
    require_daily_worker($user);
    $users = $pdo->query("SELECT id, full_name FROM users WHERE deleted_at IS NULL ORDER BY full_name")->fetchAll();
    // የተሰረዙ (is_active=0) ምርቶች በማጣሪያ ዝርዝር አይታዩም — የድሮ ታሪካቸው
    // በፍለጋ / "ሁሉም" ይገኛል። ተመሳሳይ ስም ያላቸውን ለመለየት unit ይታያል።
    $products = $pdo->query("SELECT id, name_am, name_en, unit FROM products WHERE is_active = 1 ORDER BY name_am")->fetchAll();
    $suppliers = $pdo->query("SELECT id, name FROM contacts WHERE type = 'supplier' ORDER BY name")->fetchAll();
    send_success('አማራጮች', ['users' => $users, 'products' => $products, 'suppliers' => $suppliers]);
}

$type   = $_GET['type'] ?? 'sales';
$from   = hist_date($_GET['from'] ?? null);
$to     = hist_date($_GET['to'] ?? null);
$q      = trim((string)($_GET['q'] ?? ''));
$userId = (int)($_GET['user_id'] ?? 0);
$prodId = (int)($_GET['product_id'] ?? 0);
$limit  = max(1, min(500, (int)($_GET['limit'] ?? 100)));
$offset = max(0, (int)($_GET['offset'] ?? 0));
$like   = '%' . str_replace(['\\', '%', '_'], ['\\\\', '\\%', '\\_'], $q) . '%';

// ---------------------------------------------------------------- ሽያጭ
if ($type === 'sales') {
    require_daily_worker($user); // ታሪክ ለማየት ብቻ — workerም ይፈቀዳል (Tesfa Dec 26)
    $method = $_GET['method'] ?? '';
    $status = $_GET['status'] ?? '';
    $w = ['1=1']; $p = [];
    if ($from) { $w[] = 'DATE(s.sale_date) >= :f'; $p[':f'] = $from; }
    if ($to)   { $w[] = 'DATE(s.sale_date) <= :t'; $p[':t'] = $to; }
    if ($userId) { $w[] = 's.created_by = :u'; $p[':u'] = $userId; }
    if ($method !== '') { $w[] = 's.payment_method = :m'; $p[':m'] = $method; }
    if (in_array($status, ['completed', 'cancelled', 'refunded'], true)) { $w[] = 's.status = :st'; $p[':st'] = $status; }
    if ($prodId) { $w[] = 'EXISTS (SELECT 1 FROM sale_items x WHERE x.sale_id = s.id AND x.product_id = :pid)'; $p[':pid'] = $prodId; }
    if ($q !== '') {
        $w[] = '(s.receipt_number LIKE :q OR c.name LIKE :q OR EXISTS (SELECT 1 FROM sale_items x JOIN products pr ON pr.id = x.product_id WHERE x.sale_id = s.id AND (pr.name_am LIKE :q OR pr.name_en LIKE :q)))';
        $p[':q'] = $like;
    }
    $where = implode(' AND ', $w);
    $base = "FROM sales s LEFT JOIN contacts c ON s.customer_id = c.id JOIN users u ON s.created_by = u.id WHERE $where";

    $st = $pdo->prepare("SELECT COUNT(*) AS cnt,
        COALESCE(SUM(CASE WHEN s.status='completed' THEN s.grand_total END),0) AS total,
        COALESCE(SUM(CASE WHEN s.status='completed' THEN s.discount END),0) AS discount,
        SUM(s.status <> 'completed') AS cancelled
        FROM sales s LEFT JOIN contacts c ON s.customer_id = c.id WHERE $where");
    $st->execute($p);
    $sum = $st->fetch();

    $st = $pdo->prepare("SELECT COALESCE(s.payment_method,'cash') AS method, COUNT(*) AS cnt, SUM(s.grand_total) AS total
        FROM sales s LEFT JOIN contacts c ON s.customer_id = c.id WHERE $where AND s.status='completed' GROUP BY COALESCE(s.payment_method,'cash')");
    $st->execute($p);
    $byMethod = $st->fetchAll();

    $st = $pdo->prepare("SELECT s.id, s.uuid, s.receipt_number, s.sale_date, s.subtotal, s.discount, s.grand_total,
        s.payment_status, s.payment_method, s.status, c.name AS customer_name, u.full_name AS user_name $base
        ORDER BY s.sale_date DESC, s.id DESC LIMIT $limit OFFSET $offset");
    $st->execute($p);
    $rows = $st->fetchAll();

    if ($rows) {
        $ids = array_column($rows, 'id');
        $ph = implode(',', array_fill(0, count($ids), '?'));
        $it = $pdo->prepare("SELECT si.sale_id, si.quantity, si.unit_price, si.total_price, pr.name_am, pr.unit
            FROM sale_items si JOIN products pr ON pr.id = si.product_id WHERE si.sale_id IN ($ph)");
        $it->execute($ids);
        $items = [];
        foreach ($it->fetchAll() as $r) {
            $items[$r['sale_id']][] = ['name' => $r['name_am'], 'unit' => $r['unit'], 'qty' => (float)$r['quantity'],
                'price' => (float)$r['unit_price'], 'total' => (float)$r['total_price']];
        }
        foreach ($rows as &$r) {
            $r['subtotal'] = (float)$r['subtotal']; $r['discount'] = (float)$r['discount']; $r['grand_total'] = (float)$r['grand_total'];
            $r['items'] = $items[$r['id']] ?? [];
        }
        unset($r);
    }
    // የዕለቱ ገንዘብ ማውጣት (በተመሳሳይ የቀን ክልል) እና የዕለት አዝማሚያ
    $wq = ['1=1']; $wp = [];
    if ($from) { $wq[] = 'DATE(withdrawal_date) >= :f'; $wp[':f'] = $from; }
    if ($to)   { $wq[] = 'DATE(withdrawal_date) <= :t'; $wp[':t'] = $to; }
    $st = $pdo->prepare('SELECT COALESCE(SUM(amount),0) FROM withdrawals WHERE ' . implode(' AND ', $wq));
    $st->execute($wp);
    $withdrawn = (float)$st->fetchColumn();
    if (role_rank($user['role'] ?? '') < 3) { $withdrawn = 0.0; } // የባለቤት ገንዘብ ማውጣት ለworker አይታይም
    $st = $pdo->prepare("SELECT DATE(s.sale_date) AS d, SUM(s.grand_total) AS total, COUNT(*) AS cnt
        FROM sales s LEFT JOIN contacts c ON s.customer_id = c.id WHERE $where AND s.status='completed' GROUP BY DATE(s.sale_date) ORDER BY d DESC LIMIT 31");
    $st->execute($p);
    $daily = array_reverse($st->fetchAll());
    foreach ($daily as &$dd) { $dd['total'] = (float)$dd['total']; $dd['cnt'] = (int)$dd['cnt']; }
    unset($dd);

    foreach ($byMethod as &$b) { $b['cnt'] = (int)$b['cnt']; $b['total'] = (float)$b['total']; }
    unset($b);

    send_success('የሽያጭ ታሪክ', [
        'rows' => $rows,
        'summary' => ['count' => (int)$sum['cnt'], 'total' => (float)$sum['total'], 'discount' => (float)$sum['discount'],
            'cancelled' => (int)$sum['cancelled'], 'by_method' => $byMethod, 'withdrawn' => $withdrawn, 'daily' => $daily],
        'has_more' => ($offset + count($rows)) < (int)$sum['cnt'],
    ]);
}

// ---------------------------------------------------------------- ግዢ / ርክክብ
if ($type === 'purchases') {
    require_daily_worker($user); // ታሪክ ለማየት ብቻ — workerም ይፈቀዳል (Tesfa Dec 26)
    $status = $_GET['status'] ?? '';
    $supId = (int)($_GET['supplier_id'] ?? 0);
    $w = ['1=1']; $p = [];
    if ($from) { $w[] = 'DATE(p.purchase_date) >= :f'; $p[':f'] = $from; }
    if ($to)   { $w[] = 'DATE(p.purchase_date) <= :t'; $p[':t'] = $to; }
    if ($userId) { $w[] = 'p.created_by = :u'; $p[':u'] = $userId; }
    if ($supId) { $w[] = 'p.supplier_id = :sid'; $p[':sid'] = $supId; }
    if (in_array($status, ['paid', 'partial', 'credit'], true)) { $w[] = 'p.payment_status = :st'; $p[':st'] = $status; }
    if ($prodId) { $w[] = 'EXISTS (SELECT 1 FROM purchase_items x WHERE x.purchase_id = p.id AND x.product_id = :pid)'; $p[':pid'] = $prodId; }
    if ($q !== '') {
        $w[] = '(c.name LIKE :q OR p.notes LIKE :q OR EXISTS (SELECT 1 FROM purchase_items x JOIN products pr ON pr.id = x.product_id WHERE x.purchase_id = p.id AND (pr.name_am LIKE :q OR pr.name_en LIKE :q)))';
        $p[':q'] = $like;
    }
    $where = implode(' AND ', $w);
    $from_sql = "FROM purchases p LEFT JOIN contacts c ON p.supplier_id = c.id JOIN users u ON p.created_by = u.id WHERE $where";

    $st = $pdo->prepare("SELECT COUNT(*) AS cnt, COALESCE(SUM(p.grand_total),0) AS total, COALESCE(SUM(p.paid_amount),0) AS paid,
        COALESCE(SUM(p.unpaid_balance),0) AS unpaid FROM purchases p LEFT JOIN contacts c ON p.supplier_id = c.id WHERE $where");
    $st->execute($p);
    $sum = $st->fetch();

    $st = $pdo->prepare("SELECT p.id, p.uuid, p.purchase_date, p.grand_total, p.paid_amount, p.unpaid_balance, p.payment_status,
        p.notes, c.name AS supplier_name, u.full_name AS user_name $from_sql
        ORDER BY p.purchase_date DESC, p.id DESC LIMIT $limit OFFSET $offset");
    $st->execute($p);
    $rows = $st->fetchAll();

    if ($rows) {
        $ids = array_column($rows, 'id');
        $ph = implode(',', array_fill(0, count($ids), '?'));
        $it = $pdo->prepare("SELECT pi.purchase_id, pi.quantity, pi.unit_price, pi.total_price, pr.name_am, pr.unit
            FROM purchase_items pi JOIN products pr ON pr.id = pi.product_id WHERE pi.purchase_id IN ($ph)");
        $it->execute($ids);
        $items = [];
        foreach ($it->fetchAll() as $r) {
            $items[$r['purchase_id']][] = ['name' => $r['name_am'], 'unit' => $r['unit'], 'qty' => (float)$r['quantity'],
                'price' => (float)$r['unit_price'], 'total' => (float)$r['total_price']];
        }
        foreach ($rows as &$r) {
            $r['grand_total'] = (float)$r['grand_total']; $r['paid_amount'] = (float)$r['paid_amount']; $r['unpaid_balance'] = (float)$r['unpaid_balance'];
            $r['items'] = $items[$r['id']] ?? [];
        }
        unset($r);
    }
    send_success('የግዢ ታሪክ', [
        'rows' => $rows,
        'summary' => ['count' => (int)$sum['cnt'], 'total' => (float)$sum['total'], 'paid' => (float)$sum['paid'], 'unpaid' => (float)$sum['unpaid']],
        'has_more' => ($offset + count($rows)) < (int)$sum['cnt'],
    ]);
}

// ---------------------------------------------------------------- ክምችት እንቅስቃሴ (የገባ / የወጣ)
if ($type === 'stock') {
    $mt = $_GET['move_type'] ?? '';
    $dir = $_GET['direction'] ?? '';
    require_daily_worker($user); // የገባ/የወጣ ሁሉም ለማየት ብቻ
    $w = ['1=1']; $p = [];
    $dirSql = "CASE WHEN sm.movement_type IN ('purchase','opening','return') THEN 'in'
                    WHEN sm.movement_type IN ('sale','wastage') THEN 'out'
                    WHEN sm.to_location_id IS NOT NULL AND sm.from_location_id IS NULL THEN 'in'
                    WHEN sm.from_location_id IS NOT NULL AND sm.to_location_id IS NULL THEN 'out'
                    WHEN sm.quantity < 0 THEN 'out' ELSE 'in' END";
    if ($from) { $w[] = 'DATE(sm.created_at) >= :f'; $p[':f'] = $from; }
    if ($to)   { $w[] = 'DATE(sm.created_at) <= :t'; $p[':t'] = $to; }
    if ($userId) { $w[] = 'sm.authorized_by = :u'; $p[':u'] = $userId; }
    if ($prodId) { $w[] = 'sm.product_id = :pid'; $p[':pid'] = $prodId; }
    if (in_array($mt, ['opening', 'purchase', 'production', 'sale', 'adjustment', 'wastage', 'return'], true)) { $w[] = 'sm.movement_type = :mt'; $p[':mt'] = $mt; }
    if ($dir === 'in' || $dir === 'out') { $w[] = "($dirSql) = :dir"; $p[':dir'] = $dir; }
    if ($q !== '') { $w[] = '(pr.name_am LIKE :q OR pr.name_en LIKE :q OR sm.reason LIKE :q)'; $p[':q'] = $like; }
    $where = implode(' AND ', $w);
    $base = "FROM stock_movements sm JOIN products pr ON pr.id = sm.product_id JOIN users u ON u.id = sm.authorized_by WHERE $where";

    $st = $pdo->prepare("SELECT COUNT(*) AS cnt,
        COALESCE(SUM(CASE WHEN ($dirSql)='in' THEN 1 ELSE 0 END),0) AS ins,
        COALESCE(SUM(CASE WHEN ($dirSql)='out' THEN 1 ELSE 0 END),0) AS outs $base");
    $st->execute($p);
    $sum = $st->fetch();

    $st = $pdo->prepare("SELECT sm.id, sm.created_at, sm.movement_type, ABS(sm.quantity) AS quantity, sm.unit_cost, sm.total_cost, sm.reason,
        pr.name_am AS product_name, pr.unit, u.full_name AS user_name, ($dirSql) AS direction $base
        ORDER BY sm.created_at DESC, sm.id DESC LIMIT $limit OFFSET $offset");
    $st->execute($p);
    $rows = $st->fetchAll();
    foreach ($rows as &$r) { $r['quantity'] = (float)$r['quantity']; $r['unit_cost'] = (float)$r['unit_cost']; $r['total_cost'] = abs((float)$r['total_cost']); }
    unset($r);

    send_success('የክምችት ታሪክ', [
        'rows' => $rows,
        'summary' => ['count' => (int)$sum['cnt'], 'ins' => (int)$sum['ins'], 'outs' => (int)$sum['outs']],
        'has_more' => ($offset + count($rows)) < (int)$sum['cnt'],
    ]);
}

// ---------------------------------------------------------------- የቅድመ-ክፍያ ካርድ እንቅስቃሴ (መሙላት / ግዢ / ተመላሽ)
if ($type === 'cards') {
    require_daily_worker($user); // ታሪክ ለማየት ብቻ — workerም ይፈቀዳል (Tesfa Dec 26)
    $tt = $_GET['tx_type'] ?? '';
    $w = ['1=1']; $p = [];
    if ($from) { $w[] = 'DATE(t.tx_date) >= :f'; $p[':f'] = $from; }
    if ($to)   { $w[] = 'DATE(t.tx_date) <= :t'; $p[':t'] = $to; }
    if ($userId) { $w[] = 't.cashier_id = :u'; $p[':u'] = $userId; }
    if (in_array($tt, ['topup', 'purchase', 'refund', 'adjustment', 'transfer_out', 'transfer_in'], true)) { $w[] = 't.tx_type = :tt'; $p[':tt'] = $tt; }
    if ($q !== '') { $w[] = '(ct.name LIKE :q OR ct.phone LIKE :q OR c.card_number LIKE :q OR t.notes LIKE :q)'; $p[':q'] = $like; }
    $where = implode(' AND ', $w);
    $base = "FROM card_transactions t JOIN customer_cards c ON c.id = t.card_id JOIN contacts ct ON ct.id = t.customer_id JOIN users u ON u.id = t.cashier_id WHERE $where";

    $st = $pdo->prepare("SELECT COUNT(*) AS cnt,
        COALESCE(SUM(CASE WHEN t.tx_type='topup' THEN t.amount END),0) AS topups,
        COALESCE(SUM(CASE WHEN t.tx_type='purchase' THEN t.amount END),0) AS purchases,
        COALESCE(SUM(CASE WHEN t.tx_type='refund' THEN t.amount END),0) AS refunds,
        COALESCE(SUM(t.tx_type='topup'),0) AS topup_cnt $base");
    $st->execute($p);
    $sum = $st->fetch();
    // አሁን ያለ ሁኔታ (ከማጣሪያ ነጻ): በካርዶች ያለ ጠቅላላ ቀሪ ሂሳብ = የድርጅቱ ዕዳ ለደንበኞች
    $live = $pdo->query("SELECT COUNT(*) AS cards, COALESCE(SUM(ct.wallet_balance),0) AS balance,
        SUM(c.status='blocked') AS blocked, SUM(c.status='active' AND ct.wallet_balance < 50) AS low
        FROM customer_cards c JOIN contacts ct ON ct.id = c.customer_id WHERE c.status IN ('active','blocked')")->fetch();

    $st = $pdo->prepare("SELECT t.id, t.tx_type, t.amount, t.balance_before, t.balance_after, t.notes, t.tx_date,
        c.card_number, ct.name AS customer_name, ct.phone AS customer_phone, u.full_name AS user_name $base
        ORDER BY t.tx_date DESC, t.id DESC LIMIT $limit OFFSET $offset");
    $st->execute($p);
    $rows = $st->fetchAll();
    foreach ($rows as &$r) { $r['amount'] = (float)$r['amount']; $r['balance_before'] = (float)$r['balance_before']; $r['balance_after'] = (float)$r['balance_after']; }
    unset($r);
    send_success('የካርድ ታሪክ', [
        'rows' => $rows,
        'summary' => ['count' => (int)$sum['cnt'], 'topups' => (float)$sum['topups'], 'purchases' => (float)$sum['purchases'], 'refunds' => (float)$sum['refunds'],
            'topup_cnt' => (int)$sum['topup_cnt'], 'live_cards' => (int)$live['cards'], 'live_balance' => (float)$live['balance'],
            'live_blocked' => (int)$live['blocked'], 'live_low' => (int)$live['low']],
        'has_more' => ($offset + count($rows)) < (int)$sum['cnt'],
    ]);
}

// ---------------------------------------------------------------- የምርት ለውጥ ታሪክ (ስም / ዋጋ / ክምችት)
if ($type === 'edits') {
    require_admin($user);
    $act = $_GET['act'] ?? '';
    $w = ["a.entity_type = 'products'"]; $p = [];
    if ($from) { $w[] = 'DATE(a.created_at) >= :f'; $p[':f'] = $from; }
    if ($to)   { $w[] = 'DATE(a.created_at) <= :t'; $p[':t'] = $to; }
    if ($userId) { $w[] = 'a.user_id = :u'; $p[':u'] = $userId; }
    if ($prodId) { $w[] = 'a.entity_id = :pid'; $p[':pid'] = (string)$prodId; }
    if (in_array($act, ['PRODUCT_CREATE', 'PRODUCT_UPDATE', 'PRODUCT_DELETE', 'STOCK_ADJUSTMENT', 'STOCK_RECEIVE'], true)) { $w[] = 'a.action = :act'; $p[':act'] = $act; }
    else { $w[] = "a.action IN ('PRODUCT_CREATE','PRODUCT_UPDATE','PRODUCT_DELETE','STOCK_ADJUSTMENT','STOCK_RECEIVE')"; }
    if ($q !== '') { $w[] = '(pr.name_am LIKE :q OR pr.name_en LIKE :q OR a.new_values LIKE :q OR a.old_values LIKE :q)'; $p[':q'] = $like; }
    $where = implode(' AND ', $w);
    $base = "FROM audit_logs a LEFT JOIN products pr ON pr.id = CAST(a.entity_id AS UNSIGNED) LEFT JOIN users u ON u.id = a.user_id WHERE $where";
    $st = $pdo->prepare("SELECT COUNT(*) $base"); $st->execute($p); $cnt = (int)$st->fetchColumn();
    $st = $pdo->prepare("SELECT a.id, a.action, a.old_values, a.new_values, a.created_at, pr.name_am AS product_name, u.full_name AS user_name $base
        ORDER BY a.created_at DESC, a.id DESC LIMIT $limit OFFSET $offset");
    $st->execute($p);
    $rows = $st->fetchAll();
    foreach ($rows as &$r) {
        $o = json_decode((string)$r['old_values'], true) ?: [];
        $n = json_decode((string)$r['new_values'], true) ?: [];
        unset($r['old_values'], $r['new_values']);
        $pick = function ($a) { return array_intersect_key($a, array_flip(['name_am', 'name_en', 'unit', 'purchase_cost', 'selling_price', 'min_stock_level', 'quantity', 'source', 'notes', 'adjustment_type', 'reason'])); };
        $r['old'] = $pick($o); $r['new'] = $pick($n);
        if (!$r['product_name']) { $r['product_name'] = $o['name_am'] ?? ($n['name_am'] ?? '—'); }
    }
    unset($r);
    send_success('የምርት ለውጥ ታሪክ', ['rows' => $rows, 'summary' => ['count' => $cnt], 'has_more' => ($offset + count($rows)) < $cnt]);
}

send_error('ያልታወቀ ዓይነት', 400);
