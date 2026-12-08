-- ተክሉ ፉድ እና ቢዝነስ ማኔጅመንት (Teklu Food & Business Management)
-- Migration 003: የቅድመ-ክፍያ የደንበኛ ካርድ ስርዓት (Prepaid Customer Card System)

USE teklu_business_db;

-- 1. በ contacts ሰንጠረዥ ላይ የፎቶ እና የዋሌት ቀሪ ሂሳብ ዓምዶች መጨመር
ALTER TABLE contacts
    ADD COLUMN IF NOT EXISTS photo_url VARCHAR(255) NULL AFTER notes,
    ADD COLUMN IF NOT EXISTS wallet_balance DECIMAL(14,2) NOT NULL DEFAULT 0.00 AFTER outstanding_balance;

-- 2. በ sales ሰንጠረዥ ላይ payment_method መጨመር
ALTER TABLE sales
    ADD COLUMN IF NOT EXISTS payment_method VARCHAR(30) NULL DEFAULT NULL AFTER payment_status;

-- 3. በ payments ሰንጠረዥ ላይ customer_wallet_topup መጨመር
ALTER TABLE payments
    MODIFY COLUMN transaction_type ENUM(
        'sale',
        'purchase',
        'expense',
        'withdrawal',
        'customer_credit_settlement',
        'supplier_debt_settlement',
        'account_transfer',
        'customer_wallet_topup',
        'customer_wallet_refund'
    ) NOT NULL;

-- 4. የደንበኛ ካርዶች ሰንጠረዥ (Customer Prepaid Cards)
CREATE TABLE IF NOT EXISTS customer_cards (
    id INT AUTO_INCREMENT PRIMARY KEY,
    uuid VARCHAR(36) UNIQUE NOT NULL,
    customer_id INT NOT NULL,
    card_number VARCHAR(32) UNIQUE NOT NULL,
    qr_token VARCHAR(64) UNIQUE NOT NULL,
    pin_hash VARCHAR(255) NOT NULL,
    pin_salt VARCHAR(32) NOT NULL,
    pin_offline_hash VARCHAR(64) NOT NULL,
    status ENUM('active', 'blocked', 'deactivated') NOT NULL DEFAULT 'active',
    failed_pin_attempts INT NOT NULL DEFAULT 0,
    blocked_at DATETIME NULL,
    blocked_reason VARCHAR(255) NULL,
    unlocked_by INT NULL,
    unlocked_at DATETIME NULL,
    replaced_by_card_id INT NULL,
    issued_by INT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_card_customer (customer_id),
    INDEX idx_card_status (status),
    FOREIGN KEY (customer_id) REFERENCES contacts(id) ON DELETE CASCADE,
    FOREIGN KEY (issued_by) REFERENCES users(id),
    FOREIGN KEY (unlocked_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 5. የካርድ ግብይቶች ታሪክ (Card Wallet Transactions)
CREATE TABLE IF NOT EXISTS card_transactions (
    id INT AUTO_INCREMENT PRIMARY KEY,
    uuid VARCHAR(64) UNIQUE NOT NULL,
    customer_id INT NOT NULL,
    card_id INT NOT NULL,
    tx_type ENUM('topup', 'purchase', 'refund', 'adjustment') NOT NULL,
    amount DECIMAL(14,2) NOT NULL,
    balance_before DECIMAL(14,2) NOT NULL,
    balance_after DECIMAL(14,2) NOT NULL,
    sale_id INT NULL,
    account_id INT NULL,
    cashier_id INT NOT NULL,
    notes VARCHAR(255) NULL,
    tx_date DATETIME NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_ctx_customer (customer_id),
    INDEX idx_ctx_card (card_id),
    INDEX idx_ctx_date (tx_date),
    FOREIGN KEY (customer_id) REFERENCES contacts(id) ON DELETE CASCADE,
    FOREIGN KEY (card_id) REFERENCES customer_cards(id) ON DELETE CASCADE,
    FOREIGN KEY (sale_id) REFERENCES sales(id) ON DELETE SET NULL,
    FOREIGN KEY (account_id) REFERENCES financial_accounts(id) ON DELETE SET NULL,
    FOREIGN KEY (cashier_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 6. የካርድ ደህንነት ማንቂያዎች (Security Alerts for 10x PIN failure / Lost Card)
CREATE TABLE IF NOT EXISTS card_security_alerts (
    id INT AUTO_INCREMENT PRIMARY KEY,
    uuid VARCHAR(36) UNIQUE NOT NULL,
    card_id INT NOT NULL,
    customer_id INT NOT NULL,
    alert_type ENUM('pin_lockout', 'lost_card', 'suspicious') NOT NULL DEFAULT 'pin_lockout',
    message VARCHAR(255) NOT NULL,
    triggered_by_user_id INT NULL,
    is_resolved TINYINT(1) NOT NULL DEFAULT 0,
    resolved_by INT NULL,
    resolved_at DATETIME NULL,
    resolution_notes VARCHAR(255) NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_alert_resolved (is_resolved),
    FOREIGN KEY (card_id) REFERENCES customer_cards(id) ON DELETE CASCADE,
    FOREIGN KEY (customer_id) REFERENCES contacts(id) ON DELETE CASCADE,
    FOREIGN KEY (triggered_by_user_id) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (resolved_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
