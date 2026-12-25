<?php
/**
 * ተክሉ ምግብ ቤት (Teklu Restaurant Management)
 * የሂሳብ እና የክምችት ቀመሮች ሄልፐር (Accounting & Stock Management Engine)
 */

declare(strict_types=1);

require_once __DIR__ . '/../config/db.php';
require_once __DIR__ . '/audit.php';

/**
 * የክምችት እንቅስቃሴ መመዝገቢያ እና የክምችት ማስተካከያ
 */
function record_stock_movement(
    PDO $pdo,
    int $product_id,
    string $movement_type,
    float $quantity,
    ?int $from_location_id,
    ?int $to_location_id,
    float $unit_cost,
    ?string $reference_id,
    ?string $reason,
    int $authorized_by
): string {
    $uuid = bin2hex(random_bytes(16));
    $total_cost = round($quantity * $unit_cost, 2);

    // 1. የክምችት እንቅስቃሴ መመዝገብ
    $stmt = $pdo->prepare("
        INSERT INTO stock_movements (
            uuid, movement_type, product_id, from_location_id, to_location_id,
            quantity, unit_cost, total_cost, reference_id, reason, authorized_by, created_at
        ) VALUES (
            :uuid, :movement_type, :product_id, :from_loc, :to_loc,
            :qty, :unit_cost, :total_cost, :ref_id, :reason, :auth_by, NOW()
        )
    ");
    $stmt->execute([
        ':uuid'          => $uuid,
        ':movement_type' => $movement_type,
        ':product_id'    => $product_id,
        ':from_loc'      => $from_location_id,
        ':to_loc'        => $to_location_id,
        ':qty'           => $quantity,
        ':unit_cost'     => $unit_cost,
        ':total_cost'    => $total_cost,
        ':ref_id'        => $reference_id,
        ':reason'        => $reason,
        ':auth_by'       => $authorized_by
    ]);

    // 2. ከቦታ የሚቀንስ ከሆነ
    if ($from_location_id !== null) {
        $stmtDec = $pdo->prepare("
            INSERT INTO stock_levels (product_id, location_id, quantity, updated_at)
            VALUES (:prod_id, :loc_id, :neg_qty, NOW())
            ON DUPLICATE KEY UPDATE quantity = quantity - :qty, updated_at = NOW()
        ");
        $stmtDec->execute([
            ':prod_id' => $product_id,
            ':loc_id'  => $from_location_id,
            ':neg_qty' => -$quantity,
            ':qty'     => $quantity
        ]);
    }

    // 3. ወደ ቦታ የሚጨምር ከሆነ
    if ($to_location_id !== null) {
        $stmtInc = $pdo->prepare("
            INSERT INTO stock_levels (product_id, location_id, quantity, updated_at)
            VALUES (:prod_id, :loc_id, :pos_qty, NOW())
            ON DUPLICATE KEY UPDATE quantity = quantity + :qty, updated_at = NOW()
        ");
        $stmtInc->execute([
            ':prod_id' => $product_id,
            ':loc_id'  => $to_location_id,
            ':pos_qty' => $quantity,
            ':qty'     => $quantity
        ]);
    }

    return $uuid;
}

/**
 * የተስተካከለ አማካይ ዋጋ (Weighted-Average Cost) ማደስ
 */
function update_weighted_average_cost(PDO $pdo, int $product_id, float $new_qty, float $new_unit_cost): void {
    if ($new_qty <= 0 || $new_unit_cost <= 0) {
        return;
    }

    $stmt = $pdo->prepare("SELECT purchase_cost FROM products WHERE id = :id");
    $stmt->execute([':id' => $product_id]);
    $prod = $stmt->fetch();
    $current_cost = (float)($prod['purchase_cost'] ?? 0.0);

    $stmtStock = $pdo->prepare("SELECT SUM(quantity) as total_stock FROM stock_levels WHERE product_id = :id");
    $stmtStock->execute([':id' => $product_id]);
    $st = $stmtStock->fetch();
    $existing_stock = max(0.0, (float)($st['total_stock'] ?? 0.0) - $new_qty);

    if ($existing_stock <= 0) {
        $avg_cost = $new_unit_cost;
    } else {
        $total_value = ($existing_stock * $current_cost) + ($new_qty * $new_unit_cost);
        $total_quantity = $existing_stock + $new_qty;
        $avg_cost = $total_value / $total_quantity;
    }

    $stmtUpd = $pdo->prepare("UPDATE products SET purchase_cost = :avg_cost, updated_at = NOW() WHERE id = :id");
    $stmtUpd->execute([
        ':avg_cost' => round($avg_cost, 2),
        ':id'       => $product_id
    ]);
}

/**
 * የፋይናንስ ሂሳብ ክፍያ መመዝገቢያ (Payment Recorder)
 */
function record_payment(
    PDO $pdo,
    string $transaction_type,
    string $reference_id,
    int $account_id,
    float $amount,
    string $payment_date,
    ?string $notes,
    int $created_by,
    bool $is_inflow // true = ገቢ (balance increases), false = ወጪ (balance decreases)
): string {
    $uuid = bin2hex(random_bytes(16));

    // 1. የክፍያ መዝገብ ማስገባት
    $stmt = $pdo->prepare("
        INSERT INTO payments (uuid, transaction_type, reference_id, account_id, amount, payment_date, notes, created_by, created_at)
        VALUES (:uuid, :type, :ref_id, :acc_id, :amount, :pdate, :notes, :created_by, NOW())
    ");
    $stmt->execute([
        ':uuid'       => $uuid,
        ':type'       => $transaction_type,
        ':ref_id'     => $reference_id,
        ':acc_id'     => $account_id,
        ':amount'     => $amount,
        ':pdate'      => $payment_date,
        ':notes'      => $notes,
        ':created_by' => $created_by
    ]);

    // 2. የአካውንት ሚዛን ማስተካከል
    $balance_delta = $is_inflow ? $amount : -$amount;
    $stmtAcc = $pdo->prepare("
        UPDATE financial_accounts
        SET current_balance = current_balance + :delta, updated_at = NOW()
        WHERE id = :acc_id
    ");
    $stmtAcc->execute([
        ':delta'  => $balance_delta,
        ':acc_id' => $account_id
    ]);

    return $uuid;
}

/**
 * የምርት ወይም የምግብ ሬሲፒ ግብዓቶች ክምችት በቂ መሆኑን ማረጋገጥ
 * Prevent sales if there is insufficient ingredient stock
 */
function check_ingredients_stock(PDO $pdo, int $product_id, float $ordered_qty): array {
    // 1. የምርቱ ሬሲፒ መኖሩን መፈተሽ
    $stmtRcp = $pdo->prepare("
        SELECT r.*, ing.name_am as ing_name_am, ing.name_en as ing_name_en, ing.unit as ing_unit,
               COALESCE((SELECT SUM(sl.quantity) FROM stock_levels sl WHERE sl.product_id = r.ingredient_product_id), 0) as current_stock
        FROM recipes r
        JOIN products ing ON r.ingredient_product_id = ing.id
        WHERE r.parent_product_id = :p_id
    ");
    $stmtRcp->execute([':p_id' => $product_id]);
    $ingredients = $stmtRcp->fetchAll();

    if (!empty($ingredients)) {
        // ምግብ ነው - እያንዳንዱ ግብዓት በቂ መሆኑን እንመርምር
        foreach ($ingredients as $ing) {
            $required = round((float)$ing['quantity_needed'] * $ordered_qty, 3);
            $available = (float)$ing['current_stock'];
            if ($available < $required) {
                return [
                    'sufficient'         => false,
                    'is_recipe'          => true,
                    'ingredient_name_am' => $ing['ing_name_am'],
                    'ingredient_name_en' => $ing['ing_name_en'],
                    'required'           => $required,
                    'available'          => $available,
                    'unit'               => $ing['ing_unit'] ?: $ing['unit'],
                    'message'            => sprintf(
                        'በቂ የግብዓት ክምችት የለም! %s (%s) የሚያስፈልገው: %s %s፣ በአሁን ሰዓት ያለው: %s %s ብቻ ነው።',
                        $ing['ing_name_am'],
                        $ing['ing_name_en'],
                        $required,
                        $ing['unit'],
                        $available,
                        $ing['unit']
                    )
                ];
            }
        }
        return ['sufficient' => true, 'is_recipe' => true, 'ingredients' => $ingredients];
    } else {
        // ተራ ምርት ነው (ቀጥታ የሚሸጥ) - የራሱ ክምችት ይፈተሻል
        $stmtProd = $pdo->prepare("
            SELECT p.name_am, p.name_en, p.unit,
                   COALESCE((SELECT SUM(sl.quantity) FROM stock_levels sl WHERE sl.product_id = p.id), 0) as current_stock
            FROM products p
            WHERE p.id = :id
        ");
        $stmtProd->execute([':id' => $product_id]);
        $prod = $stmtProd->fetch();
        if ($prod) {
            $available = (float)$prod['current_stock'];
            if ($available < $ordered_qty) {
                return [
                    'sufficient'         => false,
                    'is_recipe'          => false,
                    'ingredient_name_am' => $prod['name_am'],
                    'ingredient_name_en' => $prod['name_en'],
                    'required'           => $ordered_qty,
                    'available'          => $available,
                    'unit'               => $prod['unit'],
                    'message'            => sprintf(
                        'በቂ ክምችት የለም! %s የሚያስፈልገው: %s %s፣ በአሁን ሰዓት ያለው: %s %s ብቻ ነው።',
                        $prod['name_am'],
                        $ordered_qty,
                        $prod['unit'],
                        $available,
                        $prod['unit']
                    )
                ];
            }
        }
        return ['sufficient' => true, 'is_recipe' => false];
    }
}

/**
 * የሬሲፒ ግብዓቶች ወጪ ስሌት (Calculate Recipe Cost & Cost per Serving)
 */
function calculate_recipe_cost(PDO $pdo, int $product_id): array {
    $stmt = $pdo->prepare("
        SELECT r.*, ing.purchase_cost, ing.selling_price as ing_selling_price
        FROM recipes r
        JOIN products ing ON r.ingredient_product_id = ing.id
        WHERE r.parent_product_id = :p_id
    ");
    $stmt->execute([':p_id' => $product_id]);
    $ingredients = $stmt->fetchAll();

    $total_cost = 0.0;
    foreach ($ingredients as $ing) {
        $qty = (float)$ing['quantity_needed'];
        $cost = (float)$ing['purchase_cost'];
        $total_cost += ($qty * $cost);
    }

    return [
        'cost_per_serving' => round($total_cost, 2),
        'ingredients_count'=> count($ingredients),
        'ingredients'      => $ingredients
    ];
}

/**
 * የተዘጋ ቀን ላይ አዲስ ግብይት እንዳይመዘገብ መከላከል (Daily Closing Lock)
 */
function day_closed_day(string $dateOrDateTime): string {
    $day = substr(trim($dateOrDateTime), 0, 10);
    return preg_match('/^\d{4}-\d{2}-\d{2}$/', $day) ? $day : date('Y-m-d');
}

/**
 * የተዘጋ ቀን መልእክት — ለኦንላይን መንገድም ለ sync መንገድም አንድ አይነት ጽሑፍ
 */
function day_closed_message(string $day): string {
    return 'የዚህ ቀን (' . $day . ') ሂሳብ ተዘግቷል፤ አዲስ ግብይት ለመመዝገብ ዋና አስተዳዳሪ ቀኑን ዳግም መክፈት አለበት';
}

/**
 * ቀኑ ተዘግቶ እንደሆነ መፈተሽ (sync.php ለእያንዳንዱ ግብይት ስህተት እንዲመዝግብ፤
 * assert_day_not_closed እንደሚያደርገው ሙሉውን ጥያቄ አያቋርጥም)
 */
function is_day_closed(PDO $pdo, string $dateOrDateTime): bool {
    // Watermark: ከመጨረሻው የተዘጋ ቀን (ዛሬን ጨምሮ) በፊት/እኩል የሆነ ማንኛውም ቀን
    // ተዘግቷል — በመካከል ያለ ክፍተት ቀንም (ለምሳሌ 20 እና 22 ተዘግተው 21 ክፍት
    // ቢሆንም) የድሮ ሂሳብ እንዳይቀየር ይከለከላል። የወደፊት የተሳሳተ መዝጊያ ሁሉንም
    // እንዳይቆልፍ watermark ከዛሬ አይበልጥም።
    $day = day_closed_day($dateOrDateTime);
    $stmt = $pdo->prepare(
        "SELECT MAX(closing_date) FROM daily_closings
         WHERE is_reopened = 0 AND closing_date <= :today"
    );
    $stmt->execute([':today' => date('Y-m-d')]);
    $watermark = $stmt->fetchColumn();
    return $watermark !== null && $watermark !== false && $day <= (string)$watermark;
}

function assert_day_not_closed(PDO $pdo, string $dateOrDateTime): void {
    if (is_day_closed($pdo, $dateOrDateTime)) {
        $day = day_closed_day($dateOrDateTime);
        // code=DAY_CLOSED: ደንበኛው (JS) ስህተቱን ለይቶ በገጹ ላይ ግልጽ
        // እንዲያሳይ፤ ሽያጩም ከመስመር ውጭ ወረፋ ውስጥ እንዳይገባ ያደርጋል።
        send_error(day_closed_message($day), 423, ['code' => 'DAY_CLOSED', 'day' => $day]);
    }
}

/**
 * በተመረጠው መጋዘን (preferred_location_id) ጀምሮ ካሉት መጋዘኖች ሁሉ ክምችትን በ row lock (FOR UPDATE) መቀነስ።
 * የክምችት መገኘት ፍተሻ ከሁሉም መጋዘኖች ድምር ስለሚሰላ፣ ቅነሳውም ከተመሳሳይ መጋዘኖች እንዲሆን ያደርጋል።
 */
function deduct_stock_across_locations(
    PDO $pdo,
    int $product_id,
    string $movement_type,
    float $quantity,
    int $preferred_location_id,
    float $unit_cost,
    ?string $reference_id,
    ?string $reason,
    int $authorized_by
): void {
    if ($quantity <= 0) {
        return;
    }

    $stmtLock = $pdo->prepare("
        SELECT location_id, quantity
        FROM stock_levels
        WHERE product_id = :pid AND quantity > 0
        ORDER BY (location_id = :pref) DESC, location_id ASC
        FOR UPDATE
    ");
    $stmtLock->execute([':pid' => $product_id, ':pref' => $preferred_location_id]);
    $rows = $stmtLock->fetchAll();

    $totalAvail = 0.0;
    foreach ($rows as $r) {
        $totalAvail += (float)$r['quantity'];
    }
    if ($totalAvail + 0.0001 < $quantity) {
        throw new Exception(sprintf('በቂ ክምችት የለም! የሚያስፈልገው: %s፣ በአሁን ሰዓት ያለው: %s ብቻ ነው።', $quantity, round($totalAvail, 3)));
    }

    $remaining = $quantity;
    foreach ($rows as $r) {
        if ($remaining <= 0.00001) {
            break;
        }
        $locAvail = (float)$r['quantity'];
        $take = min($remaining, $locAvail);
        $take = round($take, 3);
        if ($take <= 0) {
            continue;
        }
        record_stock_movement(
            $pdo,
            $product_id,
            $movement_type,
            $take,
            (int)$r['location_id'],
            null,
            $unit_cost,
            $reference_id,
            $reason,
            $authorized_by
        );
        $remaining = round($remaining - $take, 3);
    }
}

/**
 * የሁሉም ምርቶች አጠቃላይ ክምችት ካርታ (product_id => quantity) በአንድ query።
 */
/**
 * ክምችት የማይከታተሉ ምርቶች (track_stock = 0) — ቀላል አሰራር።
 * load_stock_availability_map() በተጠራ ቁጥር ያድሰዋል፤ resolve_stock_deduction() ይጠቀምበታል።
 */
function untracked_products_set(?array $set = null): array {
    static $cache = [];
    if ($set !== null) {
        $cache = $set;
    }
    return $cache;
}

function load_stock_availability_map(PDO $pdo): array {
    $untracked = [];
    foreach ($pdo->query("SELECT id FROM products WHERE track_stock = 0")->fetchAll() as $row) {
        $untracked[(int)$row['id']] = true;
    }
    untracked_products_set($untracked);

    $map = [];
    $stmt = $pdo->query("SELECT product_id, COALESCE(SUM(quantity), 0) AS total FROM stock_levels GROUP BY product_id");
    foreach ($stmt->fetchAll() as $row) {
        $map[(int)$row['product_id']] = (float)$row['total'];
    }
    return $map;
}

/**
 * የምርት ክፍል ወጪ (unit cost): purchase_cost ካለ እሱ፣ ካልሆነ ከሬሲፒ ግብዓቶች ድምር።
 */
function product_unit_cost(array $recipesByParent, array $costMap, int $pid): float {
    $cost = (float)($costMap[$pid] ?? 0.0);
    if ($cost > 0) {
        return $cost;
    }
    if (isset($recipesByParent[$pid])) {
        $sum = 0.0;
        foreach ($recipesByParent[$pid] as $rc) {
            $sum += round((float)$rc['quantity_needed'] * (float)($costMap[(int)$rc['ingredient_product_id']] ?? 0.0), 2);
        }
        return $sum;
    }
    return 0.0;
}

/**
 * የክምችት ቅነሳ እቅድ (deduction plan) መፍጠር — የራሱ ክምችት በመጀመሪያ፣
 * ቀሪው በሬሲፒ ግብዓቶች፣ ግብዓቱም ክምችት ካልበቃው ወደ ንዑስ-ሬሲፒው ይወርዳል።
 *
 * ለምሳሌ: qiqil 1 ይሸጣል፤ እንጀራ ክምችት 1 አለ፣ 2 ያስፈልጋል፤
 * እቅዱ = እንጀራ 1 + ጤፍ (1 × 0.167) ይሆናል።
 *
 * $stockAvail በ reference ይሻሻላል (እቅዱ ሲዘጋጅ የሚቀረው ክምችት ይቀንሳል) ስለዚህ
 * በአንድ ሽያጭ ውስጥ ብዙ እቃዎች አንድ ግብዓት ቢጠይቁ ድምሩ በትክክል ይሰላል።
 * የሬሲፒ ዑደት (A->B->A) በ $visited ይቋረጣል።
 *
 * @return array{plan: array<int, array{product_id:int, qty:float, unit_cost:float}>,
 *               cost: float,
 *               shortages: array<int, array{required:float, available:float}>}
 */
function resolve_stock_deduction(array $recipesByParent, array $costMap, array &$stockAvail, int $pid, float $qty, array $visited = []): array {
    $plan = [];
    $cost = 0.0;
    $shortages = [];
    if ($qty <= 0) {
        return ['plan' => $plan, 'cost' => $cost, 'shortages' => $shortages];
    }

    // ቀላል አሰራር: ክምችት የማይከታተል ምርት ሽያጩ አይከለከልም፣ ምንም አይቀነስም፣ ወጪውም 0 ነው
    if (isset(untracked_products_set()[$pid])) {
        return ['plan' => $plan, 'cost' => 0.0, 'shortages' => $shortages];
    }

    $hasRecipe = isset($recipesByParent[$pid]) && !in_array($pid, $visited, true);
    $avail = (float)($stockAvail[$pid] ?? 0.0);

    if ($hasRecipe) {
        // 1. የራሱ ክምችት በመጀመሪያ (የተጋገረ/የተገዛ እንጀራ ካለ ከራሱ ይቀንሳል)
        $ownTake = round(min(max($avail, 0.0), $qty), 3);
        if ($ownTake > 0) {
            $unitCost = product_unit_cost($recipesByParent, $costMap, $pid);
            $plan[] = ['product_id' => $pid, 'qty' => $ownTake, 'unit_cost' => $unitCost];
            $cost += round($ownTake * $unitCost, 2);
            $stockAvail[$pid] = $avail - $ownTake;
        }
        // 2. ቀሪው በግብዓቶች (ግብዓቱ ራሱ ሬሲፒ ካለው ወደ ንዑስ-ሬሲፒ ይወርዳል)
        $remainder = round($qty - $ownTake, 3);
        if ($remainder > 0) {
            foreach ($recipesByParent[$pid] as $rc) {
                $ingId = (int)$rc['ingredient_product_id'];
                $need = round((float)$rc['quantity_needed'] * $remainder, 3);
                if ($need <= 0) {
                    continue;
                }
                $sub = resolve_stock_deduction($recipesByParent, $costMap, $stockAvail, $ingId, $need, array_merge($visited, [$pid]));
                $cost += $sub['cost'];
                foreach ($sub['plan'] as $sp) {
                    $plan[] = $sp;
                }
                foreach ($sub['shortages'] as $sPid => $sInfo) {
                    if (!isset($shortages[$sPid])) {
                        $shortages[$sPid] = $sInfo;
                    } else {
                        $shortages[$sPid]['required'] = round($shortages[$sPid]['required'] + $sInfo['required'], 3);
                    }
                }
            }
        }
    } else {
        // ቀጥታ ምርት (ወይም የሬሲፒ ዑደት ተቋርጧል) — ሙሉ መጠኑ ከራሱ ክምችት
        $unitCost = product_unit_cost($recipesByParent, $costMap, $pid);
        $plan[] = ['product_id' => $pid, 'qty' => round($qty, 3), 'unit_cost' => $unitCost];
        $cost += round($qty * $unitCost, 2);
        if ($avail + 0.0001 < $qty) {
            $shortages[$pid] = ['required' => round($qty, 3), 'available' => round(max($avail, 0.0), 3)];
        }
        $stockAvail[$pid] = $avail - $qty;
    }

    // ተመሳሳይ ምርት በብዙ መስመሮች ከተከፈለ ወደ አንድ መስመር ማዋሃድ
    $merged = [];
    foreach ($plan as $p) {
        $key = $p['product_id'];
        if (!isset($merged[$key])) {
            $merged[$key] = $p;
        } else {
            $merged[$key]['qty'] = round($merged[$key]['qty'] + $p['qty'], 3);
        }
    }

    return ['plan' => array_values($merged), 'cost' => round($cost, 2), 'shortages' => $shortages];
}

/**
 * ለአቅራቢ የተከፈለ ዕዳን በFIFO ቅደም ተከተል በርክክቦች (purchases) ላይ መቀነስ።
 */
function apply_supplier_payment_to_purchases(PDO $pdo, int $supplier_id, float $amount): void {
    $remaining = round($amount, 2);
    if ($remaining <= 0) {
        return;
    }

    $stmt = $pdo->prepare("
        SELECT id, grand_total, paid_amount, unpaid_balance
        FROM purchases
        WHERE supplier_id = :sid AND unpaid_balance > 0
        ORDER BY purchase_date ASC, id ASC
        FOR UPDATE
    ");
    $stmt->execute([':sid' => $supplier_id]);
    $rows = $stmt->fetchAll();

    $stmtUpd = $pdo->prepare("
        UPDATE purchases
        SET paid_amount = :paid, unpaid_balance = :unpaid, payment_status = :status
        WHERE id = :id
    ");

    foreach ($rows as $row) {
        if ($remaining <= 0.004) {
            break;
        }
        $unpaid = (float)$row['unpaid_balance'];
        $apply = min($remaining, $unpaid);
        $newPaid = round((float)$row['paid_amount'] + $apply, 2);
        $newUnpaid = max(0.0, round($unpaid - $apply, 2));
        $newStatus = ($newUnpaid <= 0.004) ? 'paid' : 'partial';

        $stmtUpd->execute([
            ':paid'   => $newPaid,
            ':unpaid' => $newUnpaid,
            ':status' => $newStatus,
            ':id'     => (int)$row['id']
        ]);
        $remaining = round($remaining - $apply, 2);
    }
}
