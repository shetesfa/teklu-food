<?php
/**
 * ተክሉ ምግብ ቤት (Teklu Restaurant Management)
 * የምርቶች እና ክምችት አስተዳደር API (Products & Inventory API)
 */

declare(strict_types=1);

require_once __DIR__ . '/../config/db.php';
require_once __DIR__ . '/../helpers/response.php';
require_once __DIR__ . '/../helpers/auth.php';
require_once __DIR__ . '/../helpers/accounting.php';
require_once __DIR__ . '/../helpers/audit.php';

$user = get_authenticated_user();
$pdo = get_db_connection();
$action = $_GET['action'] ?? 'list';

// 1. የምርቶች እና የክምችት ዝርዝር
if ($action === 'list') {
    $category_id = !empty($_GET['category_id']) ? (int)$_GET['category_id'] : null;
    $search = trim($_GET['search'] ?? '');
    $low_stock_only = !empty($_GET['low_stock_only']) ? true : false;

    // total_stock comes from a correlated subquery, NOT a GROUP BY join:
    // TiDB/MySQL strict ONLY_FULL_GROUP_BY rejects `p.*` grouped only by
    // p.id, which made this list endpoint return a 500 and left every
    // product list in the app empty (stock page, POS grid, ingredients).
    $sql = "
        SELECT 
            p.*,
            c.name_en as category_name_en,
            c.name_am as category_name_am,
            COALESCE((SELECT SUM(sl.quantity) FROM stock_levels sl WHERE sl.product_id = p.id), 0) as total_stock,
            EXISTS (SELECT 1 FROM recipes r WHERE r.parent_product_id = p.id) as has_recipe
        FROM products p
        JOIN categories c ON p.category_id = c.id
        WHERE p.is_active = 1
    ";
    $params = [];

    if ($category_id) {
        $sql .= " AND p.category_id = :cat_id";
        $params[':cat_id'] = $category_id;
    }
    if (!empty($search)) {
        $sql .= " AND (p.name_am LIKE :srch OR p.name_en LIKE :srch OR c.name_am LIKE :srch OR c.name_en LIKE :srch)";
        $params[':srch'] = '%' . $search . '%';
    }

    if ($low_stock_only) {
        $sql .= " AND p.min_stock_level > 0 AND COALESCE((SELECT SUM(sl.quantity) FROM stock_levels sl WHERE sl.product_id = p.id), 0) <= p.min_stock_level";
    }

    $sql .= " ORDER BY p.category_id ASC, p.name_am ASC";
    $stmt = $pdo->prepare($sql);
    $stmt->execute($params);
    $products = $stmt->fetchAll();

    foreach ($products as &$p) {
        $p['total_stock'] = (float)$p['total_stock'];
        $p['purchase_cost'] = (float)$p['purchase_cost'];
        $p['production_cost'] = (float)$p['production_cost'];
        $p['selling_price'] = (float)$p['selling_price'];
        $p['min_stock_level'] = (float)$p['min_stock_level'];
        $p['is_low_stock'] = ($p['min_stock_level'] > 0 && $p['total_stock'] <= $p['min_stock_level']);
        $p['has_recipe'] = (int)($p['has_recipe'] ?? 0);
    }

    $categories = $pdo->query("SELECT * FROM categories WHERE type = 'product' ORDER BY name_am ASC")->fetchAll();

    send_success('የምርቶች ዝርዝር', [
        'products'   => $products,
        'categories' => $categories
    ]);
}

// 2. አዲስ ምርት መመዝገብ (Register Product) — admin + worker
// product_kind: 'sale' (የሽያጭ ምርት) ወይም 'ingredient' (የግብዓት ጥሬ እቃ)
if ($action === 'create') {
    if (!check_permission($user, 'products_create')) {
        send_error('ምርት ለመመዝገብ ፈቃድ የለዎትም', 403);
    }
    $data = get_request_data();
    $name_am = trim($data['name_am'] ?? '');
    $name_en = trim($data['name_en'] ?? '');
    if (empty($name_en)) {
        $name_en = $name_am;
    }
    $category_id = (int)($data['category_id'] ?? 0);
    $unit = trim($data['unit'] ?? 'piece');
    $purchase_cost = (float)($data['purchase_cost'] ?? 0.0);
    $selling_price = (float)($data['selling_price'] ?? 0.0);
    $product_kind = in_array($data['product_kind'] ?? '', ['sale', 'ingredient'], true)
        ? $data['product_kind'] : 'ingredient';
    if ($product_kind === 'sale' && $selling_price <= 0) {
        send_error('የሽያጭ ምርት የመሸጫ ዋጋ ማስገባት አለበት');
    }
    if ($product_kind === 'ingredient') {
        $selling_price = 0.0;
    }
    $min_stock_level = (float)($data['min_stock_level'] ?? 0.0);
    $opening_stock = (float)($data['opening_stock'] ?? 0.0);
    $has_expiry = !empty($data['has_expiry']) ? 1 : 0;
    $track_stock = !empty($data['track_stock']) ? 1 : 0;

    if (empty($name_am) || $category_id <= 0) {
        send_error('እባክዎ የምርት ስም እና ምድብ በትክክል ያስገቡ');
    }

    $uuid = 'prd-' . bin2hex(random_bytes(8));
    $company_loc_id = 1;

    $pdo->beginTransaction();
    try {
        $stmt = $pdo->prepare("
            INSERT INTO products (
                uuid, name_en, name_am, category_id, unit, purchase_cost, production_cost,
                selling_price, product_kind, track_stock, min_stock_level, source, has_expiry, is_active, created_at
            ) VALUES (
                :uuid, :name_en, :name_am, :cat_id, :unit, :pcost, 0.00,
                :sprice, :kind, :track, :min_stock, 'company', :has_exp, 1, NOW()
            )
        ");
        $stmt->execute([
            ':uuid'      => $uuid,
            ':name_en'   => $name_en,
            ':name_am'   => $name_am,
            ':cat_id'    => $category_id,
            ':unit'      => $unit,
            ':pcost'     => $purchase_cost,
            ':sprice'    => $selling_price,
            ':kind'      => $product_kind,
            ':track'     => $track_stock,
            ':min_stock' => $min_stock_level,
            ':has_exp'   => $has_expiry
        ]);
        $new_id = (int)$pdo->lastInsertId();

        // የመክፈቻ ክምችት ካለው በራስ-ሰር መጨመር
        if ($opening_stock > 0) {
            record_stock_movement(
                $pdo,
                $new_id,
                'opening',
                $opening_stock,
                null,
                $company_loc_id,
                $purchase_cost,
                null,
                'የመክፈቻ ክምችት ምዝገባ (Initial Opening Stock)',
                $user['id']
            );
        }

        $pdo->commit();
        log_audit($user['id'], 'PRODUCT_CREATE', 'products', (string)$new_id, null, $data);

        send_success('ምርቱ በተሳካ ሁኔታ ተመዝግቧል', ['product_id' => $new_id, 'uuid' => $uuid], 201);
    } catch (Exception $e) {
        $pdo->rollBack();
        send_error('ምርቱን መመዝገብ አልተሳካም: ' . $e->getMessage());
    }
}

// 3. የምርት መረጃ ማደስ (Update Product) — Admin ብቻ
if ($action === 'update') {
    if (!check_permission($user, 'products_manage')) {
        send_error('ምርት ለማስተካከል ፈቃድ የለዎትም', 403);
    }
    $data = get_request_data();
    $id = (int)($data['id'] ?? 0);
    $name_am = trim($data['name_am'] ?? '');
    $name_en = trim($data['name_en'] ?? '');
    if (empty($name_en)) {
        $name_en = $name_am;
    }
    $category_id = (int)($data['category_id'] ?? 0);
    $unit = trim($data['unit'] ?? 'piece');
    $purchase_cost = (float)($data['purchase_cost'] ?? 0.0);
    $selling_price = (float)($data['selling_price'] ?? 0.0);
    $product_kind = in_array($data['product_kind'] ?? '', ['sale', 'ingredient'], true)
        ? $data['product_kind'] : 'ingredient';
    if ($product_kind === 'sale' && $selling_price <= 0) {
        send_error('የሽያጭ ምርት የመሸጫ ዋጋ ማስገባት አለበት');
    }
    if ($product_kind === 'ingredient') {
        $selling_price = 0.0;
    }
    $min_stock_level = (float)($data['min_stock_level'] ?? 0.0);
    // track_stock ካልተላከ ነባሩን ዋጋ አቆይ (ድሮ ደንበኛ ሳይልከው እንዳይጠፋ)
    $track_stock = array_key_exists('track_stock', $data)
        ? (!empty($data['track_stock']) ? 1 : 0)
        : (int)($pdo->query("SELECT track_stock FROM products WHERE id = " . (int)$id)->fetchColumn() ?: 0);

    if ($id <= 0 || empty($name_am) || $category_id <= 0) {
        send_error('ትክክለኛ የምርት መረጃ ያስገቡ');
    }

    $stmtOld = $pdo->prepare("SELECT name_am, name_en, category_id, unit, purchase_cost, selling_price, product_kind, min_stock_level FROM products WHERE id = :id");
    $stmtOld->execute([':id' => $id]);
    $old_product = $stmtOld->fetch() ?: null;

    $stmt = $pdo->prepare("
        UPDATE products
        SET name_am = :name_am, name_en = :name_en, category_id = :cat_id,
            unit = :unit, purchase_cost = :pcost, selling_price = :sprice,
            product_kind = :kind, track_stock = :track,
            min_stock_level = :min_stock, updated_at = NOW()
        WHERE id = :id
    ");
    $stmt->execute([
        ':name_am'   => $name_am,
        ':name_en'   => $name_en,
        ':cat_id'    => $category_id,
        ':unit'      => $unit,
        ':pcost'     => $purchase_cost,
        ':sprice'    => $selling_price,
        ':kind'      => $product_kind,
        ':track'     => $track_stock,
        ':min_stock' => $min_stock_level,
        ':id'        => $id
    ]);

    log_audit($user['id'], 'PRODUCT_UPDATE', 'products', (string)$id, $old_product, $data);
    send_success('የምርቱ መረጃ ተሻሽሏል');
}

// 4. ምርት መሰረዝ (Soft Delete — ከዝርዝሩ ይጠፋል፣ ታሪኩ ይቀራል) — Admin ብቻ
if ($action === 'delete') {
    if (!check_permission($user, 'products_manage')) {
        send_error('ምርት ለመሰረዝ ፈቃድ የለዎትም', 403);
    }
    $data = get_request_data();
    $id = (int)($data['id'] ?? 0);
    if ($id <= 0) {
        send_error('የምርት መለያ አልተገለጸም');
    }

    $stmt = $pdo->prepare("SELECT * FROM products WHERE id = :id");
    $stmt->execute([':id' => $id]);
    $prod = $stmt->fetch();
    if (!$prod) {
        send_error('ምርቱ አልተገኘም');
    }
    if ((int)$prod['is_active'] !== 1) {
        send_error('ይህ ምርት አስቀድሞ ተሰርዟል');
    }

    // በተጠናቀቀ ሽያጭ ውስጥ ጥቅም ላይ የዋለ ምርት መሰረዝ አይቻልም (የፋይናንስ ታሪክ)
    $stmtChk = $pdo->prepare("
        SELECT COUNT(*) FROM sale_items si
        JOIN sales s ON si.sale_id = s.id
        WHERE si.product_id = :id AND s.status = 'completed'
    ");
    $stmtChk->execute([':id' => $id]);
    if ((int)$stmtChk->fetchColumn() > 0) {
        send_error('ይህ ምርት በተጠናቀቀ ሽያጭ ውስጥ ጥቅም ላይ ስለዋለ መሰረዝ አይቻልም');
    }

    // በምግብ ሬሲፒ ውስጥ እንደ ምግብ ወይም ግብዓት ጥቅም ላይ የዋለ ከሆነ መሰረዝ አይቻልም
    $stmtRcp = $pdo->prepare("SELECT COUNT(*) FROM recipes WHERE parent_product_id = :id OR ingredient_product_id = :id");
    $stmtRcp->execute([':id' => $id]);
    if ((int)$stmtRcp->fetchColumn() > 0) {
        send_error('ይህ ምርት በምግብ ሬሲፒ ውስጥ ጥቅም ላይ ስለዋለ መሰረዝ አይቻልም');
    }

    $stmtDel = $pdo->prepare("UPDATE products SET is_active = 0, updated_at = NOW() WHERE id = :id");
    $stmtDel->execute([':id' => $id]);

    log_audit($user['id'], 'PRODUCT_DELETE', 'products', (string)$id, $prod, null);
    send_success('ምርቱ ተሰርዟል');
}

// 4b. ፈጣን ምርት መቀበያ (Quick Receive) — ማንኛውም ሠራተኛ፤ ክምችት ይጨምራል፣ ምንጩ ይመዘገባል
if ($action === 'receive_stock') {
    if (!check_permission($user, 'receiving')) {
        send_error('ምርት ለመቀበል ፈቃድ የለዎትም', 403);
    }
    $data = get_request_data();
    $product_id = (int)($data['product_id'] ?? 0);
    $quantity = (float)($data['quantity'] ?? 0.0);
    $source = $data['source'] ?? '';
    $custom = trim((string)($data['custom_source'] ?? ''));
    $notes = trim((string)($data['notes'] ?? ''));
    $sources = ['farm' => 'ከፋርም የተላከ', 'purchase' => 'የተገዛ', 'other' => 'ሌላ'];
    if ($product_id <= 0 || $quantity <= 0 || !isset($sources[$source])) {
        send_error('እባክዎ ምርት፣ ትክክለኛ መጠን እና ምንጭ ያስገቡ');
    }
    if ($quantity > 1000000) { send_error('መጠኑ ትክክል አይደለም'); }
    if ($source === 'other' && $custom === '') { send_error('ምንጩን ያስገቡ'); }
    $stmtP = $pdo->prepare('SELECT id FROM products WHERE id = :id AND is_active = 1');
    $stmtP->execute([':id' => $product_id]);
    if (!$stmtP->fetchColumn()) { send_error('ምርቱ አልተገኘም'); }

    $label = $source === 'other' ? $custom : $sources[$source];
    $reason = 'ተቀብሎ · ምንጭ: ' . $label . ($notes !== '' ? ' · ' . $notes : '');
    $uuid = trim((string)($data['uuid'] ?? ''));
    if ($uuid !== '') {
        $stmtDup = $pdo->prepare('SELECT COUNT(*) FROM stock_movements WHERE reference_id = :r');
        $stmtDup->execute([':r' => 'rv-' . substr($uuid, 0, 30)]);
        if ((int)$stmtDup->fetchColumn() > 0) { send_success('አስቀድሞ ተመዝግቧል'); }
    }
    $pdo->beginTransaction();
    try {
        record_stock_movement($pdo, $product_id, 'adjustment', $quantity, null, 1, 0.00,
            $uuid !== '' ? 'rv-' . substr($uuid, 0, 30) : null, $reason, $user['id']);
        $pdo->commit();
    } catch (Exception $e) {
        $pdo->rollBack();
        send_error('መቀበል አልተሳካም: ' . $e->getMessage());
    }
    log_audit($user['id'], 'STOCK_RECEIVE', 'products', (string)$product_id, null, ['quantity' => $quantity, 'source' => $label, 'notes' => $notes]);
    send_success('ምርቱ ተቀብሎ ክምችት ጨምሯል');
}

// 5. የክምችት ማስተካከያ (Manual Stock Adjustment) — Admin ብቻ
if ($action === 'adjust_stock') {
    if (!check_permission($user, 'products_manage')) {
        send_error('ክምችት ለማስተካከል ፈቃድ የለዎትም', 403);
    }
    $data = get_request_data();
    $product_id = (int)($data['product_id'] ?? 0);
    $adjustment_type = $data['adjustment_type'] ?? 'increase'; // 'increase', 'decrease', 'wastage'
    $quantity = (float)($data['quantity'] ?? 0.0);
    $reason = trim($data['reason'] ?? '');

    if ($product_id <= 0 || $quantity <= 0 || empty($reason)) {
        send_error('እባክዎ ምርት፣ መጠን እና የማስተካከያ ምክንያት ማስገባት ግዴታ ነው');
    }

    if (!in_array($adjustment_type, ['increase', 'decrease', 'wastage'], true)) {
        send_error('የማስተካከያ ዓይነት ትክክል አይደለም');
    }
    if ($adjustment_type !== 'increase') {
        $stmtAv = $pdo->prepare('SELECT COALESCE(SUM(quantity), 0) FROM stock_levels WHERE product_id = :id');
        $stmtAv->execute([':id' => $product_id]);
        $avail = (float)$stmtAv->fetchColumn();
        if ($quantity > $avail + 0.0001) {
            send_error('ያለው ክምችት ' . $avail . ' ብቻ ነው፤ ከዚህ በላይ መቀነስ አይቻልም');
        }
    }

    $company_loc_id = 1;
    $pdo->beginTransaction();
    try {
        $mov_type = ($adjustment_type === 'wastage') ? 'wastage' : 'adjustment';
        if ($adjustment_type === 'increase') {
            record_stock_movement(
                $pdo,
                $product_id,
                $mov_type,
                $quantity,
                null,
                $company_loc_id,
                0.00,
                null,
                $reason,
                $user['id']
            );
        } else {
            deduct_stock_across_locations(
                $pdo,
                $product_id,
                $mov_type,
                $quantity,
                $company_loc_id,
                0.00,
                null,
                $reason,
                $user['id']
            );
        }

        $pdo->commit();
        log_audit($user['id'], 'STOCK_ADJUSTMENT', 'products', (string)$product_id, null, $data);
        send_success('የክምችት ማስተካከያው በተሳካ ሁኔታ ተመዝግቧል');
    } catch (Exception $e) {
        $pdo->rollBack();
        send_error('ማስተካከያው አልተሳካም: ' . $e->getMessage());
    }
}

// 6. የምርት ክምችት ታሪክ (Stock Movement History)
if ($action === 'stock_history') {
    $product_id = (int)($_GET['product_id'] ?? 0);
    if ($product_id <= 0) {
        send_error('የምርት መለያ አልተገለጸም');
    }

    $stmt = $pdo->prepare("
        SELECT sm.*, u.full_name as author_name
        FROM stock_movements sm
        JOIN users u ON sm.authorized_by = u.id
        WHERE sm.product_id = :pid
        ORDER BY sm.created_at DESC, sm.id DESC
        LIMIT 100
    ");
    $stmt->execute([':pid' => $product_id]);
    $movements = $stmt->fetchAll();

    foreach ($movements as &$m) {
        $m['quantity'] = (float)$m['quantity'];
        $m['unit_cost'] = (float)$m['unit_cost'];
        $m['total_cost'] = (float)$m['total_cost'];
    }

    send_success('የክምችት ታሪክ', ['movements' => $movements]);
}

send_error('ያልታወቀ ክንውን', 404);
