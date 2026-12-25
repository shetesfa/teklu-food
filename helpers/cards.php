<?php
/**
 * ተክሉ ምግብ ቤት (Teklu Food House)
 * የቅድመ-ክፍያ የደንበኛ ካርድ ረዳት ተግባራት (Prepaid Customer Card Helpers)
 */

declare(strict_types=1);

require_once __DIR__ . '/audit.php';

/**
 * ልዩ የካርድ ቁጥር መፍጠር (TFH-XXXX-XXXX)
 */
function generate_card_number(PDO $pdo): string {
    for ($i = 0; $i < 10; $i++) {
        $part1 = str_pad((string)random_int(1000, 9999), 4, '0', STR_PAD_LEFT);
        $part2 = str_pad((string)random_int(1000, 9999), 4, '0', STR_PAD_LEFT);
        $num = "TFH-{$part1}-{$part2}";
        $stmt = $pdo->prepare("SELECT id FROM customer_cards WHERE card_number = :num");
        $stmt->execute([':num' => $num]);
        if (!$stmt->fetch()) {
            return $num;
        }
    }
    return 'TFH-' . strtoupper(bin2hex(random_bytes(4)));
}

/**
 * ለQR ኮድ የሚሆን ደህንነቱ የተጠበቀ ልዩ መለያ (Opaque Token — PIN ወይም Balance አይዝም)
 */
function generate_qr_token(PDO $pdo): string {
    for ($i = 0; $i < 10; $i++) {
        $token = 'TFHQR_' . bin2hex(random_bytes(16));
        $stmt = $pdo->prepare("SELECT id FROM customer_cards WHERE qr_token = :t");
        $stmt->execute([':t' => $token]);
        if (!$stmt->fetch()) {
            return $token;
        }
    }
    return 'TFHQR_' . bin2hex(random_bytes(20));
}

/**
 * የካርድ PIN ሚስጥራዊ ሃሽ መፍጠር (Bcrypt ለሰርቨርም ለOfflineም)
 * Offline hash is bcrypt too (60 chars, fits pin_offline_hash VARCHAR(64)):
 * the old sha256(salt:pin) over a 4-digit PIN was brute-forceable in seconds
 * from any device's IndexedDB. pin_salt is kept only for legacy rows/schema
 * compatibility and is no longer sent to devices for bcrypt cards.
 * NOTE: the PWA has no vendored bcrypt verifier, so js/db.js refuses offline
 * PIN verify for bcrypt cards (without counting an attempt) until one is
 * added — online verify is unaffected. Legacy sha256 cards still verify
 * offline; re-issue or PIN-reset a card to upgrade it to bcrypt.
 */
function hash_card_pin(string $pin): array {
    // PBKDF2-SHA256 (600,000 iterations) with 'p3$' salt prefix (31 chars <= VARCHAR(32))
    // and 64-char hex digest (fits VARCHAR(64)). Verifiable natively in mobile browsers
    // via Web Crypto API (crypto.subtle.deriveBits) with zero external JS libraries.
    // Legacy 'p2$' rows are 100k; js/db.js branches on the prefix.
    $salt = 'p3$' . bin2hex(random_bytes(14));
    $offlineHash = hash_pbkdf2('sha256', $pin, $salt, 600000, 64, false);
    return [
        'pin_hash'         => password_hash($pin, PASSWORD_BCRYPT),
        'pin_salt'         => $salt,
        'pin_offline_hash' => $offlineHash,
    ];
}

/**
 * የካርድ PIN ቅርጸት ማረጋገጫ (4-8 አሃዝ ቁጥር)
 */
function validate_card_pin_format(string $pin): bool {
    return (bool)preg_match('/^\d{4,8}$/', $pin);
}

/**
 * የካርድ PIN ማረጋገጥ እና የተሳሳተ ሙከራን መቁጠር (10 ጊዜ ከተሳሳተ በራስ-ሰር ማገድ)
 *
 * @return array{ok:bool, blocked:bool, attempts:int, remaining:int, error:string}
 */
function verify_card_pin_and_track(PDO $pdo, array $card, string $pin, ?int $triggeredByUserId = null): array {
    if ($card['status'] === 'blocked') {
        return [
            'ok'        => false,
            'blocked'   => true,
            'attempts'  => (int)$card['failed_pin_attempts'],
            'remaining' => 0,
            'error'     => 'ይህ ካርድ ታግዷል! እባክዎ አስተዳዳሪውን (Admin/Super Admin) ያነጋግሩ።'
        ];
    }

    if ($card['status'] !== 'active') {
        return [
            'ok'        => false,
            'blocked'   => true,
            'attempts'  => (int)$card['failed_pin_attempts'],
            'remaining' => 0,
            'error'     => 'ይህ ካርድ ተሰርዟል ወይም አገልግሎት ላይ አይደለም።'
        ];
    }

    if (password_verify($pin, $card['pin_hash'])) {
        $needsPbkdf2Upgrade = !str_starts_with((string)($card['pin_salt'] ?? ''), 'p3$');
        if ((int)$card['failed_pin_attempts'] > 0 || $needsPbkdf2Upgrade) {
            if ($needsPbkdf2Upgrade) {
                $newSalt = 'p3$' . bin2hex(random_bytes(14));
                $newOfflineHash = hash_pbkdf2('sha256', $pin, $newSalt, 600000, 64, false);
                $stmtReset = $pdo->prepare("UPDATE customer_cards SET failed_pin_attempts = 0, pin_salt = :salt, pin_offline_hash = :ohash, updated_at = NOW() WHERE id = :id");
                $stmtReset->execute([':salt' => $newSalt, ':ohash' => $newOfflineHash, ':id' => $card['id']]);
            } else {
                $stmtReset = $pdo->prepare("UPDATE customer_cards SET failed_pin_attempts = 0, updated_at = NOW() WHERE id = :id");
                $stmtReset->execute([':id' => $card['id']]);
            }
        }
        return [
            'ok'        => true,
            'blocked'   => false,
            'attempts'  => 0,
            'remaining' => 10,
            'error'     => ''
        ];
    }

    return record_failed_pin_attempt($pdo, $card, $triggeredByUserId);
}


/**
 * PIN ብቻ ማረጋገጥ — ምንም side effect የለም (counter አይጨምርም፣ blocked
 * ሁኔታንም አይመለከትም)። ለ idempotent replay ማረጋገጫ ይጠቅማል: ትክክለኛ
 * ድግግሞሽ የተዘጋ ቀን/የታገደ ካርድ ቢሆንም መልሱን ያገኛል፣ የተሳሳተ PIN ግን
 * record_failed_pin_attempt በኩል ይቆጠራል (PIN oracle እንዳይሆን)።
 */
function verify_card_pin_only(array $card, string $pin): bool {
    return isset($card['pin_hash']) && password_verify($pin, (string)$card['pin_hash']);
}

/**
 * የተሳሳተ PIN ሙከራ መቁጠር (atomic) — 10 ሲደርስ በራስ-ሰር ማገድ + alert አንድ ጊዜ።
 * @return array{ok:bool, blocked:bool, attempts:int, remaining:int, error:string}
 */
function record_failed_pin_attempt(PDO $pdo, array $card, ?int $triggeredByUserId = null): array {
// የተሳሳተ PIN — atomic increment (no racy read-modify-write):
// one UPDATE bumps the counter and blocks at >=10, so parallel
// guesses cannot slip past the cap.
$maxAttempts = 10;
$reason = '10 ጊዜ የተሳሳተ PIN ስለገባ በራስ-ሰር ታግዷል (Auto-blocked after 10 failed PIN attempts)';
$stmtInc = $pdo->prepare("
    UPDATE customer_cards
    SET failed_pin_attempts = failed_pin_attempts + 1,
        status = CASE WHEN failed_pin_attempts >= :max THEN 'blocked' ELSE status END,
        blocked_at = CASE WHEN failed_pin_attempts >= :max THEN NOW() ELSE blocked_at END,
        blocked_reason = CASE WHEN failed_pin_attempts >= :max THEN :reason ELSE blocked_reason END,
        updated_at = NOW()
    WHERE id = :id AND status = 'active'
");
$stmtInc->execute([':max' => $maxAttempts, ':reason' => $reason, ':id' => $card['id']]);

$stmtNow = $pdo->prepare("SELECT failed_pin_attempts, status FROM customer_cards WHERE id = :id");
$stmtNow->execute([':id' => $card['id']]);
$now = $stmtNow->fetch();
$newAttempts = $now ? (int)$now['failed_pin_attempts'] : $maxAttempts;
$isBlocked = $now && $now['status'] === 'blocked';

if ($isBlocked) {
    // Alert exactly once, on the attempt that crosses the cap.
    if ($newAttempts === $maxAttempts) {
        $stmtCust = $pdo->prepare("SELECT name, phone FROM contacts WHERE id = :cid");
        $stmtCust->execute([':cid' => $card['customer_id']]);
        $cust = $stmtCust->fetch();
        $custLabel = $cust ? ($cust['name'] . (!empty($cust['phone']) ? ' (' . $cust['phone'] . ')' : '')) : ('Customer #' . $card['customer_id']);

        $alertUuid = 'alt-' . bin2hex(random_bytes(8));
        $alertMsg = sprintf('ካርድ %s (%s) 10 ጊዜ የተሳሳተ PIN በመግባቱ በራስ-ሰር ታግዷል!', $card['card_number'], $custLabel);
        $stmtAlert = $pdo->prepare("
            INSERT INTO card_security_alerts (uuid, card_id, customer_id, alert_type, message, triggered_by_user_id, created_at)
            VALUES (:uuid, :card_id, :cust_id, 'pin_lockout', :msg, :uid, NOW())
        ");
        $stmtAlert->execute([
            ':uuid'    => $alertUuid,
            ':card_id' => $card['id'],
            ':cust_id' => $card['customer_id'],
            ':msg'     => $alertMsg,
            ':uid'     => $triggeredByUserId
        ]);

        log_audit($triggeredByUserId, 'CARD_AUTO_BLOCKED', 'customer_cards', (string)$card['id'], null, [
            'card_number' => $card['card_number'],
            'attempts'    => $newAttempts
        ]);
    }

    return [
        'ok'        => false,
        'blocked'   => true,
        'attempts'  => $newAttempts,
        'remaining' => 0,
        'error'     => 'የተሳሳተ PIN 10 ጊዜ ስለገባ ይህ ካርድ በራስ-ሰር ታግዷል! ለአስተዳዳሪ (Admin) ማሳወቂያ ተልኳል።'
    ];
}

$remaining = $maxAttempts - $newAttempts;
return [
    'ok'        => false,
    'blocked'   => false,
    'attempts'  => $newAttempts,
    'remaining' => $remaining,
    'error'     => "የተሳሳተ PIN! የቀረዎት ሙከራ: {$remaining} / {$maxAttempts}"
];
}

/**
 * በነባር Transaction ውስጥ ከቅድመ-ክፍያ ካርድ ዋሌት ገንዘብ መቀነስ (PREPAID ONLY)
 * Row locking (FOR UPDATE) እና Idempotency ይጠቀማል።
 */
function process_prepaid_card_payment(
    PDO $pdo,
    int $cardId,
    float $amount,
    int $saleId,
    int $cashierId,
    string $txUuid,
    string $receiptNumber,
    string $txDate
): array {
    if ($amount < 0) {
        throw new Exception('የሚከፈለው መጠን አሉታዊ መሆን የለበትም');
    }

    // ድርብ ቅነሳ መከላከያ (Idempotency)
    $stmtIdem = $pdo->prepare("SELECT id, balance_before, balance_after FROM card_transactions WHERE uuid = :uuid");
    $stmtIdem->execute([':uuid' => $txUuid]);
    if ($existing = $stmtIdem->fetch()) {
        return [
            'idempotent'     => true,
            'balance_before' => (float)$existing['balance_before'],
            'balance_after'  => (float)$existing['balance_after']
        ];
    }

    // Row lock በካርድ እና በደንበኛ ዋሌት ላይ
    $stmtCard = $pdo->prepare("
        SELECT c.*, ct.wallet_balance, ct.name AS customer_name
        FROM customer_cards c
        JOIN contacts ct ON c.customer_id = ct.id
        WHERE c.id = :cid
        FOR UPDATE
    ");
    $stmtCard->execute([':cid' => $cardId]);
    $card = $stmtCard->fetch();

    if (!$card) {
        throw new Exception('የደንበኛ ካርድ አልተገኘም');
    }

    if ($card['status'] !== 'active') {
        throw new Exception('ይህ ካርድ ታግዷል ወይም አይሰራም (Status: ' . $card['status'] . ')');
    }

    $balanceBefore = (float)$card['wallet_balance'];
    if ($amount == 0.0) {
        // 100% discount: card verified active above; deduct nothing, no tx row.
        return [
            'idempotent'     => false,
            'customer_id'    => (int)$card['customer_id'],
            'card_number'    => $card['card_number'],
            'balance_before' => $balanceBefore,
            'balance_after'  => $balanceBefore
        ];
    }
    if ($balanceBefore + 0.0001 < $amount) {
        throw new Exception(sprintf(
            'በቂ ቀሪ ሂሳብ የለም! ያለው ቀሪ ሂሳብ: %.2f ETB፣ የሚያስፈልገው: %.2f ETB (ቅድመ-ክፍያ ብቻ - PREPAID ONLY)',
            $balanceBefore,
            $amount
        ));
    }

    $balanceAfter = round($balanceBefore - $amount, 2);

    $stmtUpd = $pdo->prepare("UPDATE contacts SET wallet_balance = :bal, updated_at = NOW() WHERE id = :cid");
    $stmtUpd->execute([
        ':bal' => $balanceAfter,
        ':cid' => $card['customer_id']
    ]);

    $stmtTx = $pdo->prepare("
        INSERT INTO card_transactions (
            uuid, customer_id, card_id, tx_type, amount, balance_before, balance_after,
            sale_id, account_id, cashier_id, notes, tx_date, created_at
        ) VALUES (
            :uuid, :cust_id, :card_id, 'purchase', :amt, :bb, :ba,
            :sale_id, NULL, :cashier_id, :notes, :tx_date, NOW()
        )
    ");
    $stmtTx->execute([
        ':uuid'       => $txUuid,
        ':cust_id'    => $card['customer_id'],
        ':card_id'    => $cardId,
        ':amt'        => $amount,
        ':bb'         => $balanceBefore,
        ':ba'         => $balanceAfter,
        ':sale_id'    => $saleId,
        ':cashier_id' => $cashierId,
        ':notes'      => 'የምግብ/ምርት ግዢ ደረሰኝ #' . $receiptNumber,
        ':tx_date'    => $txDate
    ]);

    return [
        'idempotent'     => false,
        'customer_id'    => (int)$card['customer_id'],
        'card_number'    => $card['card_number'],
        'balance_before' => $balanceBefore,
        'balance_after'  => $balanceAfter
    ];
}
