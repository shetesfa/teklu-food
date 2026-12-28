-- የኤስኤምኤስ ማሳወቂያ (SMS notifications): ከካርድ እንቅስቃሴ የሚዘጋጁ መልዕክቶች ማስቀመጫ።
-- ምንም ነባር ዳታ አይነካም። ደጋግሞ ማስኬድ ደህንነቱ የተጠበቀ ነው (rerunnable)።
-- አስፈላጊ: ይህን SQL ከ deploy ጋር በተመሳሳይ ጊዜ (same session) ያስኪዱ፤
-- ቀድሞ ቢሮጥ በመካከሉ ለተፈጠሩ እንቅስቃሴዎች መልዕክት ይዘጋጃል (preview ሆኖ ይቀመጣል)።

CREATE TABLE IF NOT EXISTS sms_outbox (
    id INT AUTO_INCREMENT PRIMARY KEY,
    card_tx_id INT NOT NULL,
    customer_id INT NULL,
    phone VARCHAR(20) NULL,
    message TEXT NOT NULL,
    parts TINYINT NOT NULL DEFAULT 1,
    status ENUM('preview','pending','sending','sent','failed','skipped') NOT NULL DEFAULT 'preview',
    provider VARCHAR(30) NOT NULL DEFAULT 'off',
    attempts TINYINT NOT NULL DEFAULT 0,
    next_attempt_at DATETIME NULL,
    idempotency_key VARCHAR(80) NULL,
    last_error VARCHAR(255) NULL,
    provider_msg_id VARCHAR(80) NULL,
    created_at DATETIME NOT NULL,
    sent_at DATETIME NULL,
    UNIQUE KEY uq_sms_card_tx (card_tx_id),
    UNIQUE KEY uq_sms_idem (idempotency_key),
    KEY idx_sms_status (status, id),
    KEY idx_sms_due (status, next_attempt_at),
    KEY idx_sms_created (status, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sms_state (
    k VARCHAR(40) PRIMARY KEY,
    v VARCHAR(100) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ነባር የካርድ እንቅስቃሴዎች ላይ መልዕክት እንዳይዘጋጅ: ከአሁኑ የመጨረሻ እንቅስቃሴ ጀምሮ ብቻ።
-- floor = ከዚህ በታች ላሉ እንቅስቃሴዎች መልዕክት ፈጽሞ አይዘጋጅም (late-commit rescan ወሰን)።
-- ደጋግሞ ቢሮጥ ሁለቱም አይቀየሩም።
INSERT INTO sms_state (k, v)
SELECT 'last_card_tx_id', CAST(COALESCE(MAX(id), 0) AS CHAR) FROM card_transactions
ON DUPLICATE KEY UPDATE v = v;

INSERT INTO sms_state (k, v)
SELECT 'floor_card_tx_id', CAST(COALESCE(MAX(id), 0) AS CHAR) FROM card_transactions
ON DUPLICATE KEY UPDATE v = v;
