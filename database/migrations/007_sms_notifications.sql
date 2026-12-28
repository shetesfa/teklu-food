-- የኤስኤምኤስ ማሳወቂያ (SMS notifications): ከካርድ እንቅስቃሴ የሚዘጋጁ መልዕክቶች ማስቀመጫ።
-- ምንም ነባር ዳታ አይነካም። አንድ ጊዜ ብቻ ያስኪዱ (phpMyAdmin → SQL)።

CREATE TABLE IF NOT EXISTS sms_outbox (
    id INT AUTO_INCREMENT PRIMARY KEY,
    card_tx_id INT NOT NULL,
    customer_id INT NULL,
    phone VARCHAR(20) NULL,
    message TEXT NOT NULL,
    parts TINYINT NOT NULL DEFAULT 1,
    status ENUM('preview','pending','sent','failed','skipped') NOT NULL DEFAULT 'preview',
    provider VARCHAR(30) NOT NULL DEFAULT 'off',
    attempts TINYINT NOT NULL DEFAULT 0,
    last_error VARCHAR(255) NULL,
    provider_msg_id VARCHAR(80) NULL,
    created_at DATETIME NOT NULL,
    sent_at DATETIME NULL,
    UNIQUE KEY uq_sms_card_tx (card_tx_id),
    KEY idx_sms_status (status, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS sms_state (
    k VARCHAR(40) PRIMARY KEY,
    v VARCHAR(100) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ነባር የካርድ እንቅስቃሴዎች ላይ መልዕክት እንዳይዘጋጅ: ከአሁኑ የመጨረሻ እንቅስቃሴ ጀምሮ ብቻ።
INSERT INTO sms_state (k, v)
SELECT 'last_card_tx_id', CAST(COALESCE(MAX(id), 0) AS CHAR) FROM card_transactions
ON DUPLICATE KEY UPDATE v = v;
