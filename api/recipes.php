<?php
/**
 * ተክሉ ምግብ ቤት (Teklu Restaurant Management)
 * የምግብ ማገናኛ እና ማዘጋጃ API (Food Connector & Preparation API)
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

// 1. የምግቦች እና የሬሲፒዎች ዝርዝር
if ($action === 'list') {
    // ሬሲፒ ያላቸው ምግቦች ወይም በ'የተዘጋጁ ምግቦች' ምድብ ውስጥ ያሉ
    $stmtFoods = $pdo->query("
        SELECT p.*, c.name_am as category_name_am, c.name_en as category_name_en
        FROM products p
        JOIN categories c ON p.category_id = c.id
        WHERE p.is_active = 1 AND (
            p.category_id = 4 
            OR EXISTS (SELECT 1 FROM recipes r WHERE r.parent_product_id = p.id)
        )
        ORDER BY p.name_am ASC
    ");
    $foods = $stmtFoods->fetchAll();

    // ሬሲፒዎችን ማምጣት
    $stmtRecipes = $pdo->query("
        SELECT 
            r.*,
            ing.name_am as ingredient_name_am,
            ing.name_en as ingredient_name_en,
            ing.unit as ingredient_unit,
            ing.purchase_cost as ingredient_purchase_cost,
            COALESCE((SELECT SUM(sl.quantity) FROM stock_levels sl WHERE sl.product_id = ing.id), 0) as current_stock
        FROM recipes r
        JOIN products ing ON r.ingredient_product_id = ing.id
        ORDER BY r.parent_product_id ASC, ing.name_am ASC
    ");
    $allRecipes = $stmtRecipes->fetchAll();
    $recipesByParent = [];
    foreach ($allRecipes as $r) {
        $r['quantity_needed'] = (float)$r['quantity_needed'];
        $r['ingredient_purchase_cost'] = (float)$r['ingredient_purchase_cost'];
        $r['current_stock'] = (float)$r['current_stock'];
        $r['line_cost'] = round($r['quantity_needed'] * $r['ingredient_purchase_cost'], 2);
        $recipesByParent[$r['parent_product_id']][] = $r;
    }

    $formattedFoods = [];
    foreach ($foods as $f) {
        $fid = (int)$f['id'];
        $ings = $recipesByParent[$fid] ?? [];
        $sellingPrice = (float)$f['selling_price'];
        
        $costPerServing = 0.0;
        $maxServings = null;

        foreach ($ings as $ing) {
            $costPerServing += $ing['line_cost'];
            if ($ing['quantity_needed'] > 0) {
                $possible = floor($ing['current_stock'] / $ing['quantity_needed']);
                if ($maxServings === null || $possible < $maxServings) {
                    $maxServings = (int)$possible;
                }
            }
        }
        if ($maxServings === null) {
            $maxServings = 0;
        }

        $estimatedProfit = max(0.0, round($sellingPrice - $costPerServing, 2));

        $formattedFoods[] = [
            'id'                 => $fid,
            'uuid'               => $f['uuid'],
            'name_am'            => $f['name_am'],
            'name_en'            => $f['name_en'],
            'category_id'        => (int)$f['category_id'],
            'category_name_am'   => $f['category_name_am'],
            'category_name_en'   => $f['category_name_en'],
            'unit'               => $f['unit'],
            'product_kind'       => $f['product_kind'] ?? 'sale',
            'selling_price'      => $sellingPrice,
            'cost_per_serving'   => round($costPerServing, 2),
            'estimated_profit'   => $estimatedProfit,
            'max_servings'       => max(0, $maxServings),
            'ingredients'        => $ings,
            'ingredients_count'  => count($ings)
        ];
    }

    // ለግብዓትነት የሚሆኑ የተመዘገቡ ምርቶች (ጥሬ እቃዎች)
    $stmtIngredients = $pdo->query("
        SELECT p.id, p.uuid, p.name_am, p.name_en, p.unit, p.purchase_cost,
               COALESCE((SELECT SUM(sl.quantity) FROM stock_levels sl WHERE sl.product_id = p.id), 0) as current_stock
        FROM products p
        WHERE p.is_active = 1
        ORDER BY p.name_am ASC
    ");
    $availableIngredients = $stmtIngredients->fetchAll();
    foreach ($availableIngredients as &$ai) {
        $ai['purchase_cost'] = (float)$ai['purchase_cost'];
        $ai['current_stock'] = (float)$ai['current_stock'];
    }

    send_success('የምግቦች እና ሬሲፒዎች ዝርዝር', [
        'foods'                 => $formattedFoods,
        'available_ingredients' => $availableIngredients
    ]);
}

// 2. አዲስ ምግብ መፍጠር ወይም ማደስ (Save Food Dish) — worker አይችልም
if ($action === 'save_recipe') {
    if (!check_permission($user, 'food_manage')) {
        send_error('ምግብ ለመፍጠር ወይም ለማስተካከል ፈቃድ የለዎትም', 403);
    }
    $data = get_request_data();
    $food_id = !empty($data['food_id']) ? (int)$data['food_id'] : 0;
    $name_am = trim($data['name_am'] ?? '');
    $name_en = trim($data['name_en'] ?? '');
    if (empty($name_en)) {
        $name_en = $name_am; // አማርኛውን ለእንግሊዝኛው መመደብ
    }
    $selling_price = (float)($data['selling_price'] ?? 0.0);
    // product_kind: 'sale' ይሸጣል / 'ingredient' ግብዓት ነው (ለምሳሌ እንጀራ)
    $product_kind = in_array($data['product_kind'] ?? '', ['sale', 'ingredient'], true)
        ? $data['product_kind']
        : ($selling_price > 0 ? 'sale' : 'ingredient');
    if ($product_kind === 'sale' && $selling_price <= 0) {
        send_error('የሽያጭ ምርት የመሸጫ ዋጋ ማስገባት አለበት');
    }
    if ($product_kind === 'ingredient') {
        $selling_price = 0.0;
    }
    $unit = trim($data['unit'] ?? 'plate');
    $category_id = !empty($data['category_id']) ? (int)$data['category_id'] : 4; // ነባሪ: የተዘጋጁ ምግቦች
    $ingredients = $data['ingredients'] ?? []; // [{ingredient_product_id: 1, quantity_needed: 0.2, unit: 'kg'}, ...]

    if (empty($name_am) || $selling_price < 0) {
        send_error('እባክዎ የምግብ ስም እና የመሸጫ ዋጋ በትክክል ያስገቡ');
    }

    if (empty($ingredients) || !is_array($ingredients)) {
        send_error('ቢያንስ አንድ ጥሬ ግብዓት (Ingredient) መምረጥ ግዴታ ነው');
    }

    // የግብዓቶችን ትክክለኛነት ማጣራት
    $cleanIngredients = [];
    $total_production_cost = 0.0;

    foreach ($ingredients as $ing) {
        $ing_id = (int)($ing['ingredient_product_id'] ?? 0);
        $qty = (float)($ing['quantity_needed'] ?? 0);
        $ing_unit = trim($ing['unit'] ?? 'kg');

        if ($ing_id <= 0 || $qty <= 0) {
            send_error('እባክዎ ለእያንዳንዱ ግብዓት ትክክለኛ ምርትና መጠን ያስገቡ');
        }

        // የግዢ ወጪውን እናገኝ
        $stmtCost = $pdo->prepare("SELECT purchase_cost, unit FROM products WHERE id = :id");
        $stmtCost->execute([':id' => $ing_id]);
        $costRow = $stmtCost->fetch();
        $ing_cost = (float)($costRow['purchase_cost'] ?? 0.0);
        $line_cost = round($qty * $ing_cost, 2);
        $total_production_cost += $line_cost;

        $cleanIngredients[] = [
            'ingredient_product_id' => $ing_id,
            'quantity_needed'       => $qty,
            'unit'                  => $ing_unit ?: ($costRow['unit'] ?? 'kg')
        ];
    }

    if ($food_id > 0) {
        // ነባር ምርትን ማገናኘት/ማደስ: ምርቱ መኖሩን ብቻ አረጋግጥ።
        // ሬሲፒ ገና የሌለው ምርት (ለምሳሌ እንጀራ ለመጀመሪያ ጊዜ ሲገናኝ) መፈቀድ አለበት።
        $stmtFood = $pdo->prepare('SELECT id, unit, category_id FROM products WHERE id = :id AND is_active = 1');
        $stmtFood->execute([':id' => $food_id]);
        $existingProduct = $stmtFood->fetch();
        if (!$existingProduct) {
            send_error('ምርቱ አልተገኘም', 404);
        }
        // ክፍል/መለኪያ ካልተላከ የምርቱን ነባር እሴት አቆይ (አትቀይር)
        if (empty($data['unit'])) {
            $unit = $existingProduct['unit'] ?: $unit;
        }
        if (empty($data['category_id'])) {
            $category_id = (int)$existingProduct['category_id'] ?: $category_id;
        }
    }

    $pdo->beginTransaction();
    try {
        if ($food_id > 0) {
            // ነባር ምግብን ማደስ
            $stmtUpd = $pdo->prepare("
                UPDATE products
                SET name_am = :name_am, name_en = :name_en, selling_price = :sprice,
                    product_kind = :kind,
                    production_cost = :prod_cost, unit = :unit, category_id = :cat_id, updated_at = NOW()
                WHERE id = :id
            ");
            $stmtUpd->execute([
                ':name_am'   => $name_am,
                ':name_en'   => $name_en,
                ':sprice'    => $selling_price,
                ':kind'      => $product_kind,
                ':prod_cost' => round($total_production_cost, 2),
                ':unit'      => $unit,
                ':cat_id'    => $category_id,
                ':id'        => $food_id
            ]);
            $parent_id = $food_id;

            // የድሮ ሬሲፒ ረድፎችን ማስወገድ
            $pdo->prepare("DELETE FROM recipes WHERE parent_product_id = :pid")->execute([':pid' => $parent_id]);
        } else {
            // አዲስ ምግብ በ products ውስጥ መመዝገብ
            $uuid = 'food-' . bin2hex(random_bytes(8));
            $stmtIns = $pdo->prepare("
                INSERT INTO products (
                    uuid, name_en, name_am, category_id, unit, purchase_cost, production_cost,
                    selling_price, product_kind, min_stock_level, source, has_expiry, is_active, created_at
                ) VALUES (
                    :uuid, :name_en, :name_am, :cat_id, :unit, 0.00, :prod_cost,
                    :sprice, :kind, 0.00, 'company', 0, 1, NOW()
                )
            ");
            $stmtIns->execute([
                ':uuid'      => $uuid,
                ':name_en'   => $name_en,
                ':name_am'   => $name_am,
                ':cat_id'    => $category_id,
                ':unit'      => $unit,
                ':prod_cost' => round($total_production_cost, 2),
                ':sprice'    => $selling_price,
                ':kind'      => $product_kind
            ]);
            $parent_id = (int)$pdo->lastInsertId();
        }

        // አዲሶቹን ሬሲፒ ግብዓቶች ማስገባት
        $stmtRcp = $pdo->prepare("
            INSERT INTO recipes (uuid, parent_product_id, ingredient_product_id, quantity_needed, unit, created_at)
            VALUES (:uuid, :p_id, :ing_id, :qty, :unit, NOW())
        ");

        foreach ($cleanIngredients as $cleanIng) {
            $rcp_uuid = 'rcp-' . bin2hex(random_bytes(8));
            $stmtRcp->execute([
                ':uuid'   => $rcp_uuid,
                ':p_id'   => $parent_id,
                ':ing_id' => $cleanIng['ingredient_product_id'],
                ':qty'    => $cleanIng['quantity_needed'],
                ':unit'   => $cleanIng['unit']
            ]);
        }

        $pdo->commit();
        log_audit($user['id'], 'RECIPE_SAVE', 'recipes', (string)$parent_id, null, $data);

        send_success('የምግብ አዘገጃጀቱ (Recipe) በተሳካ ሁኔታ ተቀምጧል', [
            'food_id'          => $parent_id,
            'name_am'          => $name_am,
            'name_en'          => $name_en,
            'cost_per_serving' => round($total_production_cost, 2),
            'product_kind'     => $product_kind,
            'selling_price'    => $selling_price,
            'estimated_profit' => max(0.0, round($selling_price - $total_production_cost, 2))
        ]);
    } catch (Exception $e) {
        $pdo->rollBack();
        send_error('የምግብ አዘገጃጀቱን ማስቀመጥ አልተሳካም: ' . $e->getMessage());
    }
}

// 3. ሬሲፒ መሰረዝ — worker አይችልም
if ($action === 'delete') {
    require_admin($user);
    $data = get_request_data();
    $food_id = (int)($data['food_id'] ?? 0);
    if ($food_id > 0) {
        $pdo->beginTransaction();
        try {
            $pdo->prepare("DELETE FROM recipes WHERE parent_product_id = :pid")->execute([':pid' => $food_id]);
            $pdo->commit();
            log_audit($user['id'], 'RECIPE_DELETE', 'recipes', (string)$food_id, null, $data);
            send_success('የምግብ አዘገጃጀቱ ተሰርዟል');
        } catch (Exception $e) {
            $pdo->rollBack();
            send_error('መሰረዝ አልተሳካም: ' . $e->getMessage());
        }
    }
    send_error('የምግብ መለያ አልተገለጸም');
}


// 4. ግብዓት ማዘጋጀት / መጋገር (Ingredient Production: ለምሳሌ ጤፍ -> እንጀራ)
// ሬሲፒ ያለው ማንኛውም ምርት (የሚሸጥ ምግብ ጭምር) ወደ ክምችት ሊዘጋጅ ይችላል፤
// በሽያጭ ጊዜ የራሱ ክምችት በመጀመሪያ ይቀንሳል።
if ($action === 'produce') {
    require_daily_worker($user);
    if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
        send_error('POST ዘዴ ብቻ ይፈቀዳል', 405);
    }
    assert_day_not_closed($pdo, date('Y-m-d H:i:s'));

    $input = get_request_data();
    $product_id = (int)($input['product_id'] ?? 0);
    $qty_produced = (float)($input['quantity_produced'] ?? 0);
    $location_id = (int)($input['location_id'] ?? 1);
    $notes = trim((string)($input['notes'] ?? ''));

    if ($product_id <= 0 || $qty_produced <= 0) {
        send_error('እባክዎ የሚዘጋጀውን ምርት እና ትክክለኛ መጠን ያስገቡ');
    }

    $stmtProd = $pdo->prepare("SELECT id, name_am, unit, purchase_cost, product_kind FROM products WHERE id = :id AND is_active = 1");
    $stmtProd->execute([':id' => $product_id]);
    $prod = $stmtProd->fetch();
    if (!$prod) {
        send_error('ምርቱ አልተገኘም', 404);
    }

    $stmtRec = $pdo->prepare("
        SELECT r.ingredient_product_id, r.quantity_needed,
               ing.name_am AS ing_name, ing.unit AS ing_unit, ing.purchase_cost AS ing_cost,
               COALESCE((SELECT SUM(sl.quantity) FROM stock_levels sl WHERE sl.product_id = ing.id), 0) AS current_stock
        FROM recipes r
        JOIN products ing ON r.ingredient_product_id = ing.id
        WHERE r.parent_product_id = :pid
    ");
    $stmtRec->execute([':pid' => $product_id]);
    $ingredients = $stmtRec->fetchAll();

    if (empty($ingredients)) {
        send_error('ለዚህ ምርት የጥሬ እቃ ሬሲፒ አልተመዘገበም — መጀመሪያ የጥሬ እቃ ቀመር (ለምሳሌ ጤፍ -> እንጀራ) ይመዝግቡ');
    }

    // የሁሉም ሬሲፒዎች + የክምችት/ወጪ ካርታዎች — ግብዓቱ ክምችት ካልበቃው
    // ወደ ንዑስ-ሬሲፒው ይወርዳል (ለምሳሌ qiqil መጋገር: እንጀራ 5 + ጤፍ ለቀሪው)
    $stmtAllRecipes = $pdo->query("SELECT * FROM recipes");
    $recipesByParent = [];
    foreach ($stmtAllRecipes->fetchAll() as $rc) {
        $recipesByParent[$rc['parent_product_id']][] = $rc;
    }
    $stockAvail = load_stock_availability_map($pdo);
    $costMap = [];
    $nameMap = [];
    $stmtCost = $pdo->query("SELECT id, name_am, name_en, unit, purchase_cost FROM products");
    foreach ($stmtCost->fetchAll() as $cp) {
        $costMap[(int)$cp['id']] = (float)$cp['purchase_cost'];
        $nameMap[(int)$cp['id']] = $cp;
    }

    $deductionPlan = [];
    $totalBatchCost = 0.0;
    $shortages = [];
    foreach ($ingredients as $ing) {
        $needed = round((float)$ing['quantity_needed'] * $qty_produced, 3);
        $resolved = resolve_stock_deduction($recipesByParent, $costMap, $stockAvail, (int)$ing['ingredient_product_id'], $needed, [$product_id]);
        $totalBatchCost += $resolved['cost'];
        foreach ($resolved['plan'] as $sp) {
            $deductionPlan[] = $sp;
        }
        foreach ($resolved['shortages'] as $sPid => $sInfo) {
            $nm = $nameMap[$sPid] ?? ['name_am' => '', 'unit' => ''];
            $shortages[] = "{$nm['name_am']} (ያለው: {$sInfo['available']} {$nm['unit']}፣ የሚያስፈልገው: {$sInfo['required']} {$nm['unit']})";
        }
    }
    if (!empty($shortages)) {
        send_error('በቂ ጥሬ እቃ የለም፦ ' . implode(' | ', $shortages));
    }
    // ተመሳሳይ ምርት በብዙ መስመሮች ከተከፈለ ማዋሃድ
    $mergedPlan = [];
    foreach ($deductionPlan as $dp) {
        $key = (int)$dp['product_id'];
        if (!isset($mergedPlan[$key])) {
            $mergedPlan[$key] = $dp;
        } else {
            $mergedPlan[$key]['qty'] = round($mergedPlan[$key]['qty'] + $dp['qty'], 3);
        }
    }
    $deductionPlan = array_values($mergedPlan);

    $unitProducedCost = $qty_produced > 0 ? round($totalBatchCost / $qty_produced, 2) : (float)$prod['purchase_cost'];
    $batchRef = 'PROD-' . date('Ymd-His');
    $deducted = [];

    try {
        $pdo->beginTransaction();

        // በተመሳሳይ ሰዓት ሁለት ጥያቄ ክምችቱን እንዳያሳልፍ ረድፎቹን ቆልፎ እንደገና ማረጋገጥ
        $stmtLockStock = $pdo->prepare("SELECT COALESCE(SUM(quantity),0) FROM stock_levels WHERE product_id = :pid FOR UPDATE");
        foreach ($deductionPlan as $dp) {
            $stmtLockStock->execute([':pid' => (int)$dp['product_id']]);
            if ((float)$stmtLockStock->fetchColumn() + 0.0001 < (float)$dp['qty']) {
                $pdo->rollBack();
                $nm = $nameMap[(int)$dp['product_id']] ?? ['name_am' => ''];
                send_error("በቂ ጥሬ እቃ የለም፦ {$nm['name_am']}");
            }
        }

        foreach ($deductionPlan as $dp) {
            $dpId = (int)$dp['product_id'];
            $nm = $nameMap[$dpId] ?? ['name_am' => '', 'unit' => ''];
            $ingReason = "ለምርት ዝግጅት የወጣ: {$prod['name_am']} ({$qty_produced} {$prod['unit']})" . ($notes !== '' ? " · {$notes}" : '');
            deduct_stock_across_locations(
                $pdo,
                $dpId,
                'production',
                (float)$dp['qty'],
                $location_id,
                (float)$dp['unit_cost'],
                $batchRef,
                $ingReason,
                (int)$user['id']
            );
            $deducted[] = [
                'ingredient_id' => $dpId,
                'name_am'       => $nm['name_am'],
                'unit'          => $nm['unit'],
                'deducted_qty'  => (float)$dp['qty']
            ];
        }

        $prodReason = "ምርት ተዘጋጀ/ተጋገረ: {$qty_produced} {$prod['unit']}" . ($notes !== '' ? " · {$notes}" : '');
        record_stock_movement(
            $pdo,
            $product_id,
            'production',
            $qty_produced,
            null,
            $location_id,
            $unitProducedCost,
            $batchRef,
            $prodReason,
            (int)$user['id']
        );

        if ($unitProducedCost > 0) {
            update_weighted_average_cost($pdo, $product_id, $qty_produced, $unitProducedCost);
        }

        log_audit(
            (int)$user['id'],
            'PRODUCTION_BATCH',
            'products',
            (string)$product_id,
            null,
            [
                'batch_ref'         => $batchRef,
                'product_name'      => $prod['name_am'],
                'quantity_produced' => $qty_produced,
                'unit'              => $prod['unit'],
                'deducted'          => $deducted,
                'notes'             => $notes
            ]
        );

        $pdo->commit();
        send_success("{$qty_produced} {$prod['unit']} {$prod['name_am']} ተመዝግቦ ጥሬ እቃው ከክምችት ተቀንሷል!", [
            'batch_ref'         => $batchRef,
            'product_id'        => $product_id,
            'product_name'      => $prod['name_am'],
            'quantity_produced' => $qty_produced,
            'deducted'          => $deducted
        ]);
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        send_error('ምርት ማዘጋጀት አልተሳካም: ' . $e->getMessage(), 500);
    }
}

send_error('ያልታወቀ ክንውን', 404);
