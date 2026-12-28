<?php
/**
 * ተክሉ ምግብ ቤት (Teklu Food House)
 * የቅድመ-ክፍያ የደንበኛ ካርድ እና QR API (Prepaid Customer Card & QR API)
 */

declare(strict_types=1);

require_once __DIR__ . '/../config/db.php';
require_once __DIR__ . '/../helpers/response.php';
require_once __DIR__ . '/../helpers/auth.php';
require_once __DIR__ . '/../helpers/accounting.php';
require_once __DIR__ . '/../helpers/audit.php';
require_once __DIR__ . '/../helpers/cards.php';

$pdo = get_db_connection();
$action = $_GET['action'] ?? 'list';

// የህዝብ (login የሌለው) ካርድ መመልከቻ ተወግዷል — ማንኛውም ሰው QR ቢቃኝ ምንም መረጃ አያገኝም።
if (in_array($action, ['public_card_info', 'public_verify_pin'], true)) {
    send_error('አልተገኘም', 404);
}

// =========================================================================
// ከዚህ በታች ያሉት ሁሉም Endpoints የሰራተኛ መግቢያ (Authentication) ይጠይቃሉ
// =========================================================================
$user = get_authenticated_user();

// 2. በPOS ውስጥ የQR ኮድ ወይም የካርድ ቁጥር ፍለጋ (ማንኛውም የገባ ሰራተኛ)
//    ወዲያውኑ ስም፣ የካርድ ቁጥር፣ ፎቶ እና ቀሪ ሂሳብ ይመልሳል (PIN በConfirm Sale ጊዜ ይጠየቃል)
if ($action === 'lookup_qr') {
    require_daily_worker($user);
    $qrToken = trim($_GET['qr_token'] ?? '');
    $cardNumber = trim($_GET['card_number'] ?? '');

    if ($qrToken === '' && $cardNumber === '') {
        send_error('የQR ኮድ ወይም የካርድ ቁጥር ያስገቡ');
    }

    $sql = "
        SELECT c.id, c.uuid, c.customer_id, c.card_number, c.qr_token, c.status,
               c.failed_pin_attempts, c.blocked_reason,
               ct.name AS customer_name, ct.phone AS customer_phone,
               ct.photo_url, ct.wallet_balance
        FROM customer_cards c
        JOIN contacts ct ON c.customer_id = ct.id
        WHERE " . ($qrToken !== '' ? "c.qr_token = :val" : "c.card_number = :val") . "
        LIMIT 1
    ";
    $stmt = $pdo->prepare($sql);
    $stmt->execute([':val' => $qrToken !== '' ? $qrToken : $cardNumber]);
    $card = $stmt->fetch();

    if (!$card) {
        send_error('ካርዱ አልተገኘም', 404);
    }

    $card['id'] = (int)$card['id'];
    $card['customer_id'] = (int)$card['customer_id'];
    $card['wallet_balance'] = (float)$card['wallet_balance'];
    $card['failed_pin_attempts'] = (int)$card['failed_pin_attempts'];
    // qr_token የሚመለሰው የተቃኘው token ራሱ ሲቀርብ ብቻ ነው — በካርድ ቁጥር
    // ፍለጋ token ቢመለስ ማንኛውም ሠራተኛ ሁሉንም token መሰብሰብ ይችላል (SEC-3)።
    if ($qrToken === '') {
        $card['qr_token'] = '';
    }

    send_success('የደንበኛ ካርድ ተገኝቷል', ['card' => $card]);
}

// 3. ለነጠላ-መሳሪያ Offline POS መሸጎጫ (IndexedDB Cache Sync)
if ($action === 'offline_cache') {
    require_daily_worker($user);
    // Raw qr_token ወደ መሣሪያ አይላክም — SHA-256 hash ብቻ (token 128-bit
    // random ስለሆነ hash ወደ token አይመለስም፤ online endpoint hash አይቀበልም)።
    // ስልክ ቁጥርም አይላክም። የድሮ ፈጣን-hash (p2/p3 ያልሆነ) ካርዶች offline
    // verifier አይላክላቸውም — አንድ ጊዜ online ሲጠቀሙ ወደ p3 ይሻሻላሉ።
    $stmt = $pdo->query("
        SELECT c.id, c.uuid, c.customer_id, c.card_number, c.qr_token,
               c.pin_salt, c.pin_offline_hash, c.status, c.failed_pin_attempts,
               ct.name AS customer_name, ct.photo_url, ct.wallet_balance
        FROM customer_cards c
        JOIN contacts ct ON c.customer_id = ct.id
        WHERE c.status IN ('active', 'blocked')
        ORDER BY c.id ASC
    ");
    $cards = $stmt->fetchAll();
    foreach ($cards as &$c) {
        $c['id'] = (int)$c['id'];
        $c['customer_id'] = (int)$c['customer_id'];
        $c['wallet_balance'] = (float)$c['wallet_balance'];
        $c['failed_pin_attempts'] = (int)$c['failed_pin_attempts'];
        $c['qr_token_hash'] = hash('sha256', (string)$c['qr_token']);
        unset($c['qr_token']);
        $salt = (string)($c['pin_salt'] ?? '');
        if (!str_starts_with($salt, 'p2$') && !str_starts_with($salt, 'p3$')) {
            $c['pin_salt'] = '';
            $c['pin_offline_hash'] = '';
            $c['needs_online_activation'] = true;
        }
    }
    unset($c);
    send_success('የካርድ መሸጎጫ', [
        'cards' => $cards,
        'server_time' => date('Y-m-d H:i:s'),
        'cache_ttl_hours' => 72,
    ]);
}

// =========================================================================
// ከዚህ በታች ያሉት Endpoints ለአስተዳዳሪ (Admin / Super Admin) ብቻ የተፈቀዱ ናቸው
// =========================================================================

// 4. የሁሉም ካርዶች ዝርዝር
if ($action === 'list') {
    require_daily_worker($user);
    $stmt = $pdo->query("
        SELECT c.id, c.uuid, c.customer_id, c.card_number, c.qr_token, c.status,
               c.failed_pin_attempts, c.blocked_at, c.blocked_reason, c.created_at,
               ct.name AS customer_name, ct.phone AS customer_phone, ct.address AS customer_address,
               ct.photo_url, ct.wallet_balance,
               u.full_name AS issued_by_name
        FROM customer_cards c
        JOIN contacts ct ON c.customer_id = ct.id
        LEFT JOIN users u ON c.issued_by = u.id
        ORDER BY c.id DESC
    ");
    $cards = $stmt->fetchAll();
    // SEC-3: qr_token የካርዱ ሚስጥር ነው — ለአስተዳዳሪ (rank >= 3) ብቻ ይላካል
    // (የ PVC ካርድ ህትመት ያስፈልገዋል)። ሠራተኛ ስም/ስልክ/ቁጥር/ቀሪ ሂሳብ ብቻ ያያል።
    $isAdmin = role_rank($user['role'] ?? '') >= 3;
    foreach ($cards as &$c) {
        $c['id'] = (int)$c['id'];
        $c['customer_id'] = (int)$c['customer_id'];
        $c['wallet_balance'] = (float)$c['wallet_balance'];
        $c['failed_pin_attempts'] = (int)$c['failed_pin_attempts'];
        if (!$isAdmin) {
            $c['qr_token'] = '';
        }
    }
    unset($c);

    $unresolvedAlerts = (int)$pdo->query("SELECT COUNT(*) FROM card_security_alerts WHERE is_resolved = 0")->fetchColumn();

    send_success('የቅድመ-ክፍያ ካርዶች ዝርዝር', [
        'cards'             => $cards,
        'unresolved_alerts' => $unresolvedAlerts
    ]);
}

// 5. የደህንነት ማንቂያዎች (Security Alerts)
if ($action === 'alerts') {
    require_admin($user);
    $onlyUnresolved = ($_GET['unresolved'] ?? '0') === '1';
    $sql = "
        SELECT a.*, c.card_number, c.status AS card_status,
               COALESCE(NULLIF(TRIM(ct.name), ''), 'ስም የሌለው ካርድ') AS customer_name, ct.phone AS customer_phone,
               tu.full_name AS triggered_by_name,
               ru.full_name AS resolved_by_name,
               (SELECT MAX(al.created_at) FROM audit_logs al
                 WHERE al.action = 'CARD_PIN_RESET'
                   AND al.entity_type = 'customer_cards'
                   AND al.entity_id = CAST(a.card_id AS CHAR)
                   AND al.created_at > a.created_at) AS pin_reset_at
        FROM card_security_alerts a
        JOIN customer_cards c ON a.card_id = c.id
        LEFT JOIN contacts ct ON a.customer_id = ct.id
        LEFT JOIN users tu ON a.triggered_by_user_id = tu.id
        LEFT JOIN users ru ON a.resolved_by = ru.id
        " . ($onlyUnresolved ? "WHERE a.is_resolved = 0" : "") . "
        ORDER BY a.is_resolved ASC, a.created_at DESC
        LIMIT 100
    ";
    $alerts = $pdo->query($sql)->fetchAll();
    $unresolvedCount = (int)$pdo->query("SELECT COUNT(*) FROM card_security_alerts WHERE is_resolved = 0")->fetchColumn();

    send_success('የደህንነት ማንቂያዎች', [
        'alerts'           => $alerts,
        'unresolved_count' => $unresolvedCount
    ]);
}

// 5b. ማንቂያ ተመልክቻለሁ (Mark alert reviewed — admin only, record kept)
if ($action === 'resolve_alert') {
    require_admin($user);
    $data = get_request_data();
    $alertId = (int)($data['alert_id'] ?? 0);
    if ($alertId <= 0) {
        send_error('የማንቂያ መለያ አልተገለጸም');
    }
    $stmt = $pdo->prepare("
        UPDATE card_security_alerts
        SET is_resolved = 1, resolved_by = :uid, resolved_at = NOW(), resolution_notes = 'ተመልክቷል'
        WHERE id = :id AND is_resolved = 0
    ");
    $stmt->execute([':uid' => $user['id'], ':id' => $alertId]);
    if ($stmt->rowCount() === 0) {
        send_error('ማንቂያው አልተገኘም ወይም ቀድሞ ተመልክቷል', 404);
    }
    log_audit($user['id'], 'CARD_ALERT_REVIEWED', 'card_security_alerts', (string)$alertId, null, null);
    send_success('ማንቂያው እንደተመለከተ ተመዝግቧል');
}

// 6. የካርድ ግብይት ታሪክ (Transactions History)
if ($action === 'transactions') {
    require_daily_worker($user);
    $customerId = (int)($_GET['customer_id'] ?? 0);
    $cardId = (int)($_GET['card_id'] ?? 0);

    $sql = "
        SELECT t.*, ct.name AS customer_name, ct.phone AS customer_phone,
               c.card_number,
               u.full_name AS cashier_name,
               fa.name_am AS account_name_am,
               s.receipt_number
        FROM card_transactions t
        JOIN contacts ct ON t.customer_id = ct.id
        JOIN customer_cards c ON t.card_id = c.id
        JOIN users u ON t.cashier_id = u.id
        LEFT JOIN financial_accounts fa ON t.account_id = fa.id
        LEFT JOIN sales s ON t.sale_id = s.id
        WHERE 1=1
    ";
    $params = [];
    if ($customerId > 0) {
        $sql .= " AND t.customer_id = :cid";
        $params[':cid'] = $customerId;
    }
    if ($cardId > 0) {
        $sql .= " AND t.card_id = :card_id";
        $params[':card_id'] = $cardId;
    }
    $sql .= " ORDER BY t.tx_date DESC, t.id DESC LIMIT 200";

    $stmt = $pdo->prepare($sql);
    $stmt->execute($params);
    $txs = $stmt->fetchAll();
    $txIsAdmin = role_rank($user['role'] ?? '') >= 3;
    foreach ($txs as &$t) {
        if (!$txIsAdmin) unset($t['uuid']); // idempotency uuid ለሠራተኛ አይጋለጥም
        $t['amount'] = (float)$t['amount'];
        $t['balance_before'] = (float)$t['balance_before'];
        $t['balance_after'] = (float)$t['balance_after'];
    }

    send_success('የካርድ ግብይት ታሪክ', ['transactions' => $txs]);
}

// 7. የደንበኛ ፎቶ መጫኛ (Base64 Image Upload)
if ($action === 'upload_photo') {
    require_daily_worker($user);
    $data = get_request_data();
    $imageData = $data['image_data'] ?? '';

    if (empty($imageData) || !preg_match('/^data:image\/(jpeg|jpg|png|webp);base64,(.+)$/i', $imageData, $matches)) {
        send_error('ትክክለኛ የፎቶ ፋይል (JPG, PNG, WEBP) ይምረጡ');
    }

    $ext = strtolower($matches[1]) === 'jpeg' ? 'jpg' : strtolower($matches[1]);
    $raw = base64_decode($matches[2], true);
    if ($raw === false || strlen($raw) > 5 * 1024 * 1024) {
        send_error('የፎቶው መጠን ከ 5MB መብለጥ የለበትም');
    }

    // ይዘቱ በእርግጥ ፎቶ መሆኑን ያረጋግጣል (ሐሰተኛ ፋይል እንዳይገባ)
    $info = @getimagesizefromstring($raw);
    if ($info === false || !in_array($info[2], [IMAGETYPE_JPEG, IMAGETYPE_PNG, IMAGETYPE_WEBP], true)) {
        send_error('ትክክለኛ የፎቶ ፋይል (JPG, PNG, WEBP) ይምረጡ');
    }

    $uploadDir = __DIR__ . '/../uploads/customers';
    if (!is_dir($uploadDir)) {
        mkdir($uploadDir, 0775, true);
    }

    $filename = 'cust-' . bin2hex(random_bytes(8)) . '.' . $ext;
    $fullPath = $uploadDir . '/' . $filename;
    if (file_put_contents($fullPath, $raw) === false) {
        send_error('ፎቶውን ማስቀመጥ አልተቻለም');
    }

    send_success('ፎቶው በተሳካ ሁኔታ ተጭኗል', [
        'photo_url' => 'uploads/customers/' . $filename
    ]);
}

// 7.5 ካርድ ወደ ካርድ ማስተላለፍ (Wallet → Wallet) — ያለ ትዕዛዝ ለሌላ ሰው መክፈል
if ($action === 'transfer') {
    require_daily_worker($user);
    $data = get_request_data();
    $fromId = (int)($data['from_card_id'] ?? 0);
    $toId = (int)($data['to_card_id'] ?? 0);
    $pin = trim((string)($data['pin'] ?? ''));
    $fromQrToken = trim((string)($data['from_qr_token'] ?? ''));
    $amount = round((float)($data['amount'] ?? 0), 2);
    $xferUuid = trim((string)($data['uuid'] ?? ''));
    if ($xferUuid === '') {
        $xferUuid = 'xfer-' . bin2hex(random_bytes(10));
    }
    $xferUuid = substr($xferUuid, 0, 40);

    if ($fromId <= 0 || $toId <= 0 || $pin === '' || $amount <= 0) {
        send_error('የላኪ ካርድ፣ PIN፣ የተቀባይ ካርድ እና መጠን በትክክል ያስገቡ');
    }
    if ($fromId === $toId) {
        send_error('ወደ ራስዎ ካርድ ማስተላለፍ አይቻልም');
    }

    $stmtF = $pdo->prepare("SELECT * FROM customer_cards WHERE id = :id LIMIT 1");
    $stmtF->execute([':id' => $fromId]);
    $fromCardRow = $stmtF->fetch();
    if (!$fromCardRow) {
        send_error('የላኪ ካርድ አልተገኘም', 404);
    }
    // SEC-3: ላኪው የራሱን ካርድ በእጁ መያዙን server ላይ ማረጋገጥ — የተቃኘው
    // qr_token ከካርዱ token ጋር መመሳሰል አለበት። ካልተላከ/ካልተመሳሰለ ገንዘብ
    // አይንቀሳቀስም፣ እንደ ስህተት PINም አይቆጠርም።
    if ($fromQrToken === '' || !hash_equals((string)$fromCardRow['qr_token'], $fromQrToken)) {
        send_error('የላኪውን ካርድ እንደገና ይቃኙ (ካርዱ በእጅዎ መኖር አለበት)', 403);
    }

    // ድርብ ማስተላለፍ መከላከያ (Idempotency) — SEC-6: replay PIN መረጋገጥ
    // አለበት፤ የተሳሳተ PIN ይቆጠራል፣ ቀሪ ሂሳብ አይጋለጥም። ትክክለኛ retry
    // ተመሳሳይ PIN ስለሚልክ የተዘጋ ቀን/የታገደ ካርድ ቢሆንም መልሱን ያገኛል።
    $stmtIdem = $pdo->prepare("SELECT card_id, amount, balance_after FROM card_transactions WHERE uuid = :u");
    $stmtIdem->execute([':u' => $xferUuid . '-out']);
    if ($ex = $stmtIdem->fetch()) {
        $stmtIn = $pdo->prepare("SELECT card_id FROM card_transactions WHERE uuid = :u");
        $stmtIn->execute([':u' => $xferUuid . '-in']);
        $inRow = $stmtIn->fetch();
        if ((int)$ex['card_id'] !== $fromId || abs((float)$ex['amount'] - $amount) > 0.005
            || !$inRow || (int)$inRow['card_id'] !== $toId) {
            send_error('ይህ የማስተላለፍ መለያ (uuid) ለሌላ ማስተላለፍ ተጠቅሟል', 409);
        }
        if (!verify_card_pin_only($fromCardRow, $pin)) {
            $fail = record_failed_pin_attempt($pdo, $fromCardRow, $user['id']);
            send_error($fail['error'], $fail['blocked'] ? 403 : 422);
        }
        send_success('ማስተላለፉን ቀድሞ አስተላልፈዋል', ['sender_balance_after' => (float)$ex['balance_after']]);
    }

    // SEC-4: የተዘጋ ቀን ላይ አዲስ ማስተላለፍ አይፈቀድም (ከPIN መቁጠር በፊት)
    assert_day_not_closed($pdo, date('Y-m-d H:i:s'));

    // PIN ማረጋገጥ (ስህተት ከተደጋገመ ካርዱ ይታገዳል)
    $chk = verify_card_pin_and_track($pdo, $fromCardRow, $pin, $user['id']);
    if (!$chk['ok']) {
        send_error($chk['error'], $chk['blocked'] ? 403 : 422);
    }

    $pdo->beginTransaction();
    try {
        // ሁልጊዜ በካርድ መታወቂያ ቅደም ተከተል መቆለፍ (deadlock መከላከያ)
        $ids = [$fromId, $toId];
        sort($ids);
        $locked = [];
        foreach ($ids as $cid) {
            $st = $pdo->prepare("
                SELECT c.*, ct.wallet_balance, ct.name AS customer_name
                FROM customer_cards c JOIN contacts ct ON c.customer_id = ct.id
                WHERE c.id = :id FOR UPDATE
            ");
            $st->execute([':id' => $cid]);
            $row = $st->fetch();
            if (!$row) {
                throw new Exception('ካርድ አልተገኘም');
            }
            $locked[$cid] = $row;
        }
        $from = $locked[$fromId];
        $to = $locked[$toId];
        if ($from['status'] !== 'active') {
            throw new Exception('የላኪ ካርድ ታግዷል ወይም አይሰራም');
        }
        if ($to['status'] !== 'active') {
            throw new Exception('የተቀባይ ካርድ ታግዷል ወይም አይሰራም');
        }
        if ((int)$from['customer_id'] === (int)$to['customer_id']) {
            throw new Exception('ሁለቱም ካርዶች የአንድ ደንበኛ ናቸው');
        }
        $fromBefore = (float)$from['wallet_balance'];
        if ($fromBefore + 0.0001 < $amount) {
            throw new Exception(sprintf('በቂ ቀሪ ሂሳብ የለም! ያለው: %.2f ETB፣ የሚተላለፈው: %.2f ETB', $fromBefore, $amount));
        }
        $toBefore = (float)$to['wallet_balance'];
        $fromAfter = round($fromBefore - $amount, 2);
        $toAfter = round($toBefore + $amount, 2);

        $pdo->prepare("UPDATE contacts SET wallet_balance = :b, updated_at = NOW() WHERE id = :cid")
            ->execute([':b' => $fromAfter, ':cid' => $from['customer_id']]);
        $pdo->prepare("UPDATE contacts SET wallet_balance = :b, updated_at = NOW() WHERE id = :cid")
            ->execute([':b' => $toAfter, ':cid' => $to['customer_id']]);

        $ins = $pdo->prepare("
            INSERT INTO card_transactions (
                uuid, customer_id, card_id, tx_type, amount, balance_before, balance_after,
                sale_id, account_id, cashier_id, notes, tx_date, created_at
            ) VALUES (
                :uuid, :cid, :card_id, :type, :amt, :bb, :ba,
                NULL, NULL, :cashier_id, :notes, NOW(), NOW()
            )
        ");
        $ins->execute([
            ':uuid' => $xferUuid . '-out', ':cid' => $from['customer_id'], ':card_id' => $fromId,
            ':type' => 'transfer_out', ':amt' => $amount, ':bb' => $fromBefore, ':ba' => $fromAfter,
            ':cashier_id' => $user['id'], ':notes' => 'ወደ ' . $to['card_number'] . ' ተላከ'
        ]);
        $ins->execute([
            ':uuid' => $xferUuid . '-in', ':cid' => $to['customer_id'], ':card_id' => $toId,
            ':type' => 'transfer_in', ':amt' => $amount, ':bb' => $toBefore, ':ba' => $toAfter,
            ':cashier_id' => $user['id'], ':notes' => 'ከ ' . $from['card_number'] . ' ተቀበለ'
        ]);

        $pdo->commit();
        log_audit($user['id'], 'CARD_TRANSFER', 'customer_cards', (string)$fromId, null, [
            'from_card' => $from['card_number'], 'to_card' => $to['card_number'], 'amount' => $amount
        ]);
        send_success('ገንዘቡ በተሳካ ሁኔታ ተላልፏል', [
            'amount'              => $amount,
            'sender_name'         => $from['customer_name'],
            'sender_balance_after' => $fromAfter,
            'receiver_name'       => $to['customer_name'],
            'receiver_card'       => $to['card_number'],
            'receiver_balance_after' => $toAfter,
        ]);
    } catch (Exception $e) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        send_error($e->getMessage(), 422);
    }
}

// 8. አዲስ የደንበኛ ካርድ መፍጠር (Create Card + Optional New Customer + Optional Initial Top-up)
if ($action === 'create_card') {
    require_daily_worker($user);
    $data = get_request_data();

    $customerId = (int)($data['customer_id'] ?? 0);
    $pin = trim((string)($data['pin'] ?? ''));
    $photoUrl = trim((string)($data['photo_url'] ?? ''));
    if ($photoUrl !== '' && !preg_match('/^uploads\/customers\/cust-[a-f0-9]+\.(jpg|png|webp)$/', $photoUrl)) {
        send_error('የፎቶ መንገድ ትክክል አይደለም');
    }
    $initialTopup = (float)($data['initial_topup'] ?? 0.0);
    if ($initialTopup > 0) {
        assert_day_not_closed($pdo, date('Y-m-d H:i:s'));
    }
    $accountId = (int)($data['account_id'] ?? 0);

    if (!validate_card_pin_format($pin)) {
        send_error('የካርድ PIN ከ 4 እስከ 8 አሃዝ ቁጥር ብቻ መሆን አለበት (ለምሳሌ 1234)');
    }

    if ($initialTopup > 0 && $accountId <= 0) {
        send_error('የመጀመሪያ ገንዘብ ለመሙላት የክፍያ አካውንት (ጥሬ ገንዘብ/ቴሌብር/ባንክ) ይምረጡ');
    }

    $pdo->beginTransaction();
    try {
        if ($customerId <= 0) {
            $name = trim($data['name'] ?? '');
            $phone = trim($data['phone'] ?? '');
            $address = trim($data['address'] ?? '');
            if ($name === '' || $phone === '') {
                throw new Exception('የደንበኛ ሙሉ ስም እና ስልክ ቁጥር ግዴታ ነው');
            }
            $custUuid = 'cnt-' . bin2hex(random_bytes(8));
            $stmtCust = $pdo->prepare("
                INSERT INTO contacts (uuid, type, name, phone, address, photo_url, outstanding_balance, wallet_balance, created_at)
                VALUES (:uuid, 'customer', :name, :phone, :addr, :photo, 0.00, 0.00, NOW())
            ");
            $stmtCust->execute([
                ':uuid'  => $custUuid,
                ':name'  => $name,
                ':phone' => $phone,
                ':addr'  => $address,
                ':photo' => $photoUrl !== '' ? $photoUrl : null
            ]);
            $customerId = (int)$pdo->lastInsertId();
        } else {
            $stmtCheckCust = $pdo->prepare("SELECT id, name FROM contacts WHERE id = :id AND type = 'customer'");
            $stmtCheckCust->execute([':id' => $customerId]);
            if (!$stmtCheckCust->fetch()) {
                throw new Exception('የተመረጠው ደንበኛ አልተገኘም');
            }
            if ($photoUrl !== '') {
                $stmtUpdPhoto = $pdo->prepare("UPDATE contacts SET photo_url = :p, updated_at = NOW() WHERE id = :id");
                $stmtUpdPhoto->execute([':p' => $photoUrl, ':id' => $customerId]);
            }
            // ነባር active ካርድ ካለው አይፈቀድም (Replace ይጠቀም)
            $stmtActive = $pdo->prepare("SELECT id FROM customer_cards WHERE customer_id = :cid AND status IN ('active', 'blocked')");
            $stmtActive->execute([':cid' => $customerId]);
            if ($stmtActive->fetch()) {
                throw new Exception('ይህ ደንበኛ ቀድሞውኑ ካርድ አለው! አዲስ ለመስጠት «ተተኪ ካርድ ይስጡ» ይጠቀሙ');
            }
        }

        $cardUuid = 'crd-' . bin2hex(random_bytes(8));
        $cardNumber = generate_card_number($pdo);
        $qrToken = generate_qr_token($pdo);
        $pinData = hash_card_pin($pin);

        $stmtCard = $pdo->prepare("
            INSERT INTO customer_cards (
                uuid, customer_id, card_number, qr_token, pin_hash, pin_salt, pin_offline_hash,
                status, failed_pin_attempts, issued_by, created_at
            ) VALUES (
                :uuid, :cid, :cnum, :qtok, :phash, :psalt, :pohash,
                'active', 0, :issued_by, NOW()
            )
        ");
        $stmtCard->execute([
            ':uuid'      => $cardUuid,
            ':cid'       => $customerId,
            ':cnum'      => $cardNumber,
            ':qtok'      => $qrToken,
            ':phash'     => $pinData['pin_hash'],
            ':psalt'     => $pinData['pin_salt'],
            ':pohash'    => $pinData['pin_offline_hash'],
            ':issued_by' => $user['id']
        ]);
        $cardId = (int)$pdo->lastInsertId();

        // የመጀመሪያ ገንዘብ መሙላት ካለ
        if ($initialTopup > 0) {
            // Client-supplied uuid (per modal-open) makes the initial
            // top-up ledger row idempotent on retry/double-tap.
            $clientUuid = trim((string)($data['uuid'] ?? ''));
            $txUuid = ($clientUuid !== '' && strlen($clientUuid) <= 64)
                ? $clientUuid
                : 'ctx-' . bin2hex(random_bytes(10));
            $now = date('Y-m-d H:i:s');
            $stmtBal = $pdo->prepare("SELECT wallet_balance FROM contacts WHERE id = :cid FOR UPDATE");
            $stmtBal->execute([':cid' => $customerId]);
            $balBefore = (float)$stmtBal->fetchColumn();
            $balAfter = round($balBefore + $initialTopup, 2);

            $pdo->prepare("UPDATE contacts SET wallet_balance = :b, updated_at = NOW() WHERE id = :cid")
                ->execute([':b' => $balAfter, ':cid' => $customerId]);

            record_payment(
                $pdo,
                'customer_wallet_topup',
                $txUuid,
                $accountId,
                $initialTopup,
                $now,
                'የቅድመ-ክፍያ ካርድ መጀመሪያ ገንዘብ መሙያ (' . $cardNumber . ')',
                $user['id'],
                true
            );

            $pdo->prepare("
                INSERT INTO card_transactions (
                    uuid, customer_id, card_id, tx_type, amount, balance_before, balance_after,
                    account_id, cashier_id, notes, tx_date, created_at
                ) VALUES (
                    :uuid, :cid, :card_id, 'topup', :amt, :bb, :ba,
                    :acc_id, :cashier_id, :notes, :tx_date, NOW()
                )
            ")->execute([
                ':uuid'       => $txUuid,
                ':cid'        => $customerId,
                ':card_id'    => $cardId,
                ':amt'        => $initialTopup,
                ':bb'         => $balBefore,
                ':ba'         => $balAfter,
                ':acc_id'     => $accountId,
                ':cashier_id' => $user['id'],
                ':notes'      => 'የካርድ መጀመሪያ ገንዘብ መሙያ',
                ':tx_date'    => $now
            ]);
        }

        $pdo->commit();
        log_audit($user['id'], 'CARD_CREATE', 'customer_cards', (string)$cardId, null, [
            'customer_id'   => $customerId,
            'card_number'   => $cardNumber,
            'initial_topup' => $initialTopup
        ]);

        send_success('የደንበኛ ካርድ በተሳካ ሁኔታ ተፈጥሯል', [
            'card_id'     => $cardId,
            'customer_id' => $customerId,
            'card_number' => $cardNumber,
            'qr_token'    => $qrToken
        ], 201);
    } catch (Exception $e) {
        $pdo->rollBack();
        send_error($e->getMessage());
    }
}

// 9. ወደ ደንበኛ ዋሌት ገንዘብ መሙላት (Top-up)
if ($action === 'topup') {
    require_daily_worker($user);
    $data = get_request_data();
    $cardId = (int)($data['card_id'] ?? 0);
    $amount = (float)($data['amount'] ?? 0.0);
    $accountId = (int)($data['account_id'] ?? 0);
    $notes = trim($data['notes'] ?? 'የካርድ ገንዘብ መሙያ');
    $txUuid = trim($data['uuid'] ?? ('ctx-' . bin2hex(random_bytes(10))));

    if ($cardId <= 0 || $amount <= 0 || $accountId <= 0) {
        send_error('ካርድ፣ የገንዘብ መጠን እና የክፍያ አካውንት በትክክል ይምረጡ');
    }
    assert_day_not_closed($pdo, date('Y-m-d H:i:s'));

    $pdo->beginTransaction();
    try {
        // Idempotency
        $stmtIdem = $pdo->prepare("SELECT id, balance_after FROM card_transactions WHERE uuid = :u");
        $stmtIdem->execute([':u' => $txUuid]);
        if ($ex = $stmtIdem->fetch()) {
            $pdo->commit();
            send_success('ገንዘቡን ቀድሞ ሞልተዋል', ['new_balance' => (float)$ex['balance_after']]);
        }

        $stmtCard = $pdo->prepare("
            SELECT c.*, ct.wallet_balance, ct.name AS customer_name
            FROM customer_cards c
            JOIN contacts ct ON c.customer_id = ct.id
            WHERE c.id = :id
            FOR UPDATE
        ");
        $stmtCard->execute([':id' => $cardId]);
        $card = $stmtCard->fetch();
        if (!$card) {
            throw new Exception('ካርዱ አልተገኘም');
        }
        if ($card['status'] === 'deactivated') {
            throw new Exception('ይህ ካርድ ተሰርዟል፤ በተተኪው ካርድ ላይ ይሙሉ');
        }

        $balBefore = (float)$card['wallet_balance'];
        $balAfter = round($balBefore + $amount, 2);
        $now = date('Y-m-d H:i:s');

        $pdo->prepare("UPDATE contacts SET wallet_balance = :b, updated_at = NOW() WHERE id = :cid")
            ->execute([':b' => $balAfter, ':cid' => $card['customer_id']]);

        record_payment(
            $pdo,
            'customer_wallet_topup',
            $txUuid,
            $accountId,
            $amount,
            $now,
            'የካርድ ገንዘብ መሙያ ለ ' . $card['customer_name'] . ' (' . $card['card_number'] . ')',
            $user['id'],
            true
        );

        $pdo->prepare("
            INSERT INTO card_transactions (
                uuid, customer_id, card_id, tx_type, amount, balance_before, balance_after,
                account_id, cashier_id, notes, tx_date, created_at
            ) VALUES (
                :uuid, :cid, :card_id, 'topup', :amt, :bb, :ba,
                :acc_id, :cashier_id, :notes, :tx_date, NOW()
            )
        ")->execute([
            ':uuid'       => $txUuid,
            ':cid'        => $card['customer_id'],
            ':card_id'    => $cardId,
            ':amt'        => $amount,
            ':bb'         => $balBefore,
            ':ba'         => $balAfter,
            ':acc_id'     => $accountId,
            ':cashier_id' => $user['id'],
            ':notes'      => $notes,
            ':tx_date'    => $now
        ]);

        $pdo->commit();
        log_audit($user['id'], 'CARD_TOPUP', 'customer_cards', (string)$cardId, null, [
            'amount' => $amount, 'balance_before' => $balBefore, 'balance_after' => $balAfter
        ]);

        send_success('ገንዘቡ በተሳካ ሁኔታ ወደ ካርዱ ተሞልቷል', [
            'balance_before' => $balBefore,
            'balance_after'  => $balAfter
        ]);
    } catch (Exception $e) {
        $pdo->rollBack();
        send_error($e->getMessage());
    }
}

// 10. ካርድ ማገድ (Block Lost/Suspicious Card)
if ($action === 'block') {
    require_admin($user);
    $data = get_request_data();
    $cardId = (int)($data['card_id'] ?? 0);
    $reason = trim($data['reason'] ?? 'በአስተዳዳሪ የታገደ (Blocked by Admin)');

    if ($cardId <= 0) {
        send_error('የካርድ መለያ አልተገለጸም');
    }

    $stmt = $pdo->prepare("SELECT * FROM customer_cards WHERE id = :id");
    $stmt->execute([':id' => $cardId]);
    $card = $stmt->fetch();
    if (!$card) {
        send_error('ካርዱ አልተገኘም', 404);
    }
    if ($card['status'] === 'deactivated') {
        send_error('ይህ ካርድ ተሰርዟል፤ ማገድ አይቻልም', 400);
    }

    $pdo->prepare("
        UPDATE customer_cards
        SET status = 'blocked', blocked_at = NOW(), blocked_reason = :reason, updated_at = NOW()
        WHERE id = :id
    ")->execute([':reason' => $reason, ':id' => $cardId]);

    log_audit($user['id'], 'CARD_BLOCK', 'customer_cards', (string)$cardId, null, ['reason' => $reason]);
    send_success('ካርዱ በተሳካ ሁኔታ ታግዷል');
}

// 11. የታገደ ካርድን መክፈት (Unlock Card + Optional PIN Reset)
if ($action === 'unlock') {
    require_admin($user);
    $data = get_request_data();
    $cardId = (int)($data['card_id'] ?? 0);
    $newPin = trim((string)($data['new_pin'] ?? ''));
    $notes = trim($data['notes'] ?? 'በአስተዳዳሪ ተከፍቷል');

    if ($cardId <= 0) {
        send_error('የካርድ መለያ አልተገለጸም');
    }
    if ($newPin !== '' && !validate_card_pin_format($newPin)) {
        send_error('አዲሱ PIN ከ 4 እስከ 8 አሃዝ ቁጥር ብቻ መሆን አለበት');
    }

    $stmtCard = $pdo->prepare("SELECT status FROM customer_cards WHERE id = :id");
    $stmtCard->execute([':id' => $cardId]);
    $existingCard = $stmtCard->fetch();
    if (!$existingCard) {
        send_error('ካርዱ አልተገኘም', 404);
    }
    if ($existingCard['status'] === 'deactivated') {
        send_error('ይህ ካርድ ተሰርዟል፤ መክፈት አይቻልም', 400);
    }

    $pdo->beginTransaction();
    try {
        if ($newPin !== '') {
            $pinData = hash_card_pin($newPin);
            $pdo->prepare("
                UPDATE customer_cards
                SET status = 'active', failed_pin_attempts = 0, blocked_at = NULL, blocked_reason = NULL,
                    unlocked_by = :uid, unlocked_at = NOW(),
                    pin_hash = :ph, pin_salt = :ps, pin_offline_hash = :poh, updated_at = NOW()
                WHERE id = :id AND status != 'deactivated'
            ")->execute([
                ':uid'    => $user['id'],
                ':ph'     => $pinData['pin_hash'],
                ':ps'     => $pinData['pin_salt'],
                ':poh'    => $pinData['pin_offline_hash'],
                ':id'     => $cardId
            ]);
        } else {
            $pdo->prepare("
                UPDATE customer_cards
                SET status = 'active', failed_pin_attempts = 0, blocked_at = NULL, blocked_reason = NULL,
                    unlocked_by = :uid, unlocked_at = NOW(), updated_at = NOW()
                WHERE id = :id AND status != 'deactivated'
            ")->execute([':uid' => $user['id'], ':id' => $cardId]);
        }

        // ተዛማጅ የደህንነት ማንቂያዎችን እንደተፈቱ መመዝገብ
        $pdo->prepare("
            UPDATE card_security_alerts
            SET is_resolved = 1, resolved_by = :uid, resolved_at = NOW(), resolution_notes = :notes
            WHERE card_id = :cid AND is_resolved = 0
        ")->execute([':uid' => $user['id'], ':notes' => $notes, ':cid' => $cardId]);

        $pdo->commit();
        log_audit($user['id'], 'CARD_UNLOCK', 'customer_cards', (string)$cardId, null, ['pin_reset' => ($newPin !== '')]);
        send_success('ካርዱን በተሳካ ሁኔታ ከፍተዋል');
    } catch (Exception $e) {
        $pdo->rollBack();
        send_error($e->getMessage());
    }
}

// 11.5 የካርድ PIN መቀየር (Admin PIN Reset — ካርዱ ሳይሰረዝ)
// የጠፋ PIN ሲኖር አስተዳዳሪ አዲስ PIN ይሰጣል፤ የካርድ ቁጥር፣ QR፣ ቀሪ ሂሳብ
// እና ታሪክ አይቀየሩም። አስተዳዳሪው የራሱን የመግቢያ የይለፍ ቃል እንደገና
// በማስገባት ያረጋግጣል። PIN በ audit log ውስጥ በፍጹም አይመዘገብም።
if ($action === 'reset_pin') {
    require_admin($user);
    $data = get_request_data();
    $cardId = (int)($data['card_id'] ?? 0);
    $newPin = trim((string)($data['new_pin'] ?? ''));
    $confirmPin = trim((string)($data['confirm_pin'] ?? ''));
    $adminPassword = (string)($data['admin_password'] ?? '');

    if ($cardId <= 0) {
        send_error('የካርድ መለያ አልተገለጸም');
    }
    if (!validate_card_pin_format($newPin)) {
        send_error('አዲሱ PIN ከ 4 እስከ 8 አሃዝ ቁጥር ብቻ መሆን አለበት');
    }
    if (!hash_equals($newPin, $confirmPin)) {
        send_error('አዲሱ PIN እና ማረጋገጫው አይመሳሰሉም፤ እባክዎ እንደገና ያስገቡ');
    }
    if ($adminPassword === '') {
        send_error('ለማረጋገጫ የራስዎን የመግቢያ የይለፍ ቃል ያስገቡ');
    }

    // Rate limit: በአንድ አስተዳዳሪ በ15 ደቂቃ ውስጥ ከ10 በላይ ሙከራ አይፈቀድም
    $stmtRate = $pdo->prepare("
        SELECT COUNT(*) FROM audit_logs
        WHERE user_id = :uid
          AND action IN ('CARD_PIN_RESET', 'CARD_PIN_RESET_FAILED')
          AND created_at >= DATE_SUB(NOW(), INTERVAL 15 MINUTE)
    ");
    $stmtRate->execute([':uid' => $user['id']]);
    if ((int)$stmtRate->fetchColumn() >= 10) {
        send_error('ብዙ ሙከራዎች ተደርገዋል፤ እባክዎ ከ15 ደቂቃ በኋላ እንደገና ይሞክሩ', 429);
    }

    // የአስተዳዳሪ ማረጋገጫ — የራሱ የመግቢያ የይለፍ ቃል
    $stmtAdmin = $pdo->prepare("SELECT password_hash FROM users WHERE id = :id AND is_active = 1");
    $stmtAdmin->execute([':id' => $user['id']]);
    $adminRow = $stmtAdmin->fetch();
    if (!$adminRow || !password_verify($adminPassword, (string)$adminRow['password_hash'])) {
        log_audit($user['id'], 'CARD_PIN_RESET_FAILED', 'customer_cards', (string)$cardId, null, [
            'reason' => 'admin_password_mismatch'
        ]);
        send_error('የመግቢያ የይለፍ ቃልዎ ትክክል አይደለም', 403);
    }

    $pdo->beginTransaction();
    try {
        $stmtCard = $pdo->prepare("
            SELECT c.id, c.card_number, c.status, ct.name AS customer_name, ct.wallet_balance
            FROM customer_cards c JOIN contacts ct ON c.customer_id = ct.id
            WHERE c.id = :id FOR UPDATE
        ");
        $stmtCard->execute([':id' => $cardId]);
        $card = $stmtCard->fetch();
        if (!$card) {
            throw new Exception('ካርዱ አልተገኘም');
        }
        if ($card['status'] === 'deactivated') {
            throw new Exception('ይህ ካርድ ተሰርዟል፤ PIN መቀየር አይቻልም');
        }

        $pinData = hash_card_pin($newPin);
        // PIN hash ብቻ ይቀየራል — ቁጥር/QR/ሂሳብ/ሁኔታ አይነኩም
        $pdo->prepare("
            UPDATE customer_cards
            SET pin_hash = :ph, pin_salt = :ps, pin_offline_hash = :poh,
                failed_pin_attempts = 0, updated_at = NOW()
            WHERE id = :id AND status != 'deactivated'
        ")->execute([
            ':ph'  => $pinData['pin_hash'],
            ':ps'  => $pinData['pin_salt'],
            ':poh' => $pinData['pin_offline_hash'],
            ':id'  => $cardId
        ]);

        // PIN ከተቀየረ በኋላ ማንቂያው እንዲጠፋ (record ይቀራል)
        $pdo->prepare("
            UPDATE card_security_alerts
            SET is_resolved = 1, resolved_by = :uid, resolved_at = NOW(), resolution_notes = 'PIN ተቀይሯል'
            WHERE card_id = :cid AND is_resolved = 0
        ")->execute([':uid' => $user['id'], ':cid' => $cardId]);

        $pdo->commit();
        log_audit($user['id'], 'CARD_PIN_RESET', 'customer_cards', (string)$cardId, null, [
            'card_number'   => $card['card_number'],
            'customer_name' => $card['customer_name'],
            'card_status'   => $card['status']
        ]);
        send_success('የካርዱን PIN በተሳካ ሁኔታ ቀይረዋል', [
            'card_id'        => $cardId,
            'card_number'    => $card['card_number'],
            'customer_name'  => $card['customer_name'],
            'wallet_balance' => (float)$card['wallet_balance']
        ]);
    } catch (Exception $e) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        send_error($e->getMessage(), 422);
    }
}

// 12. የጠፋ/የተበላሸ ካርድን መሰረዝ እና ተተኪ ካርድ መስጠት (Replace Card)
if ($action === 'replace') {
    require_admin($user);
    $data = get_request_data();
    $oldCardId = (int)($data['card_id'] ?? 0);
    $newPin = trim((string)($data['new_pin'] ?? ''));

    if ($oldCardId <= 0 || !validate_card_pin_format($newPin)) {
        send_error('የአሮጌው ካርድ መለያ እና አዲስ PIN (4-8 አሃዝ) ያስገቡ');
    }

    $pdo->beginTransaction();
    try {
        $stmtOld = $pdo->prepare("SELECT * FROM customer_cards WHERE id = :id FOR UPDATE");
        $stmtOld->execute([':id' => $oldCardId]);
        $oldCard = $stmtOld->fetch();
        if (!$oldCard) {
            throw new Exception('አሮጌው ካርድ አልተገኘም');
        }
        if ($oldCard['status'] === 'deactivated') {
            throw new Exception('ይህ ካርድ ቀድሞ ተሰርዟል፤ እንደገና መተካት አይቻልም');
        }

        $cardUuid = 'crd-' . bin2hex(random_bytes(8));
        $cardNumber = generate_card_number($pdo);
        $qrToken = generate_qr_token($pdo);
        $pinData = hash_card_pin($newPin);

        $stmtNew = $pdo->prepare("
            INSERT INTO customer_cards (
                uuid, customer_id, card_number, qr_token, pin_hash, pin_salt, pin_offline_hash,
                status, failed_pin_attempts, issued_by, created_at
            ) VALUES (
                :uuid, :cid, :cnum, :qtok, :ph, :ps, :poh,
                'active', 0, :uid, NOW()
            )
        ");
        $stmtNew->execute([
            ':uuid' => $cardUuid,
            ':cid'  => $oldCard['customer_id'],
            ':cnum' => $cardNumber,
            ':qtok' => $qrToken,
            ':ph'   => $pinData['pin_hash'],
            ':ps'   => $pinData['pin_salt'],
            ':poh'  => $pinData['pin_offline_hash'],
            ':uid'  => $user['id']
        ]);
        $newCardId = (int)$pdo->lastInsertId();

        $pdo->prepare("
            UPDATE customer_cards
            SET status = 'deactivated', replaced_by_card_id = :ncid,
                blocked_reason = COALESCE(blocked_reason, 'በአዲስ ካርድ ተተክቷል'), updated_at = NOW()
            WHERE id = :ocid
        ")->execute([':ncid' => $newCardId, ':ocid' => $oldCardId]);

        $pdo->prepare("
            UPDATE card_security_alerts
            SET is_resolved = 1, resolved_by = :uid, resolved_at = NOW(), resolution_notes = 'በአዲስ ካርድ ተተክቷል'
            WHERE card_id = :ocid AND is_resolved = 0
        ")->execute([':uid' => $user['id'], ':ocid' => $oldCardId]);

        $pdo->commit();
        log_audit($user['id'], 'CARD_REPLACE', 'customer_cards', (string)$oldCardId, null, [
            'new_card_id'     => $newCardId,
            'new_card_number' => $cardNumber
        ]);

        send_success('አዲስ ተተኪ ካርድ ተሰጥቷል፤ ቀሪ ሂሳቡ ወደ አዲሱ ካርድ ተላልፏል', [
            'new_card_id'     => $newCardId,
            'new_card_number' => $cardNumber,
            'new_qr_token'    => $qrToken
        ], 201);
    } catch (Exception $e) {
        $pdo->rollBack();
        send_error($e->getMessage());
    }
}

send_error('ያልታወቀ ክንውን', 404);
