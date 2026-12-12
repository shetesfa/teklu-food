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
    $users = $pdo->query("SELECT id, full_name FROM users ORDER BY full_name")->fetchAll();
    $products = $pdo->query("SELECT id, name_am, name_en, unit FROM products ORDER BY name_am")->fetchAll();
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
    foreach ($byMethod as &$b) { $b['cnt'] = (int)$b['cnt']; $b['total'] = (float)$b['total']; }
    unset($b);

    send_success('የሽያጭ ታሪክ', [
        'rows' => $rows,
        'summary' => ['count' => (int)$sum['cnt'], 'total' => (float)$sum['total'], 'discount' => (float)$sum['discount'],
            'cancelled' => (int)$sum['cancelled'], 'by_method' => $byMethod],
        'has_more' => ($offset + count($rows)) < (int)$sum['cnt'],
    ]);
}

// ---------------------------------------------------------------- ግዢ / ርክክብ
if ($type === 'purchases') {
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

send_error('ያልታወቀ ዓይነት', 400);
