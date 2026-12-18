-- Teklu Food EMPTY start (local testing) — no products, no sales, no money.
-- Import AFTER database/schema.sql. Do NOT import seed.sql (it has demo data).
USE teklu_business_db;

-- Users: admin / password (super_admin), manager / password (admin)
INSERT INTO users (id, uuid, username, password_hash, full_name, role, permissions, is_active, created_at)
VALUES
(1, 'usr-admin-01', 'admin', '$2y$10$92IXUNpkjO0rOQ5byMi.Ye4oKoEa3Ro9llC/.og/at2.uheWG/igi', 'ተክሉ ጌታቸው (ዋና አስተዳዳሪ)', 'super_admin', '{"all": true}', 1, NOW()),
(2, 'usr-mgr-01', 'manager', '$2y$10$92IXUNpkjO0rOQ5byMi.Ye4oKoEa3Ro9llC/.og/at2.uheWG/igi', 'አበበ በቀለ (አስተዳዳሪ)', 'admin', '{"can_discount": true, "can_adjust_stock": true, "can_view_pl": true, "can_record_withdrawal": true}', 1, NOW())
ON DUPLICATE KEY UPDATE full_name = VALUES(full_name), role = VALUES(role);

INSERT INTO stock_locations (id, uuid, code, name_en, name_am, created_at)
VALUES (1, 'loc-main-company-stock', 'main_storage', 'Main Company Inventory', 'ማዕከላዊ የድርጅቱ ክምችት', NOW())
ON DUPLICATE KEY UPDATE name_en = VALUES(name_en), name_am = VALUES(name_am);

-- Accounts start at 0.00
INSERT INTO financial_accounts (id, uuid, code, name_en, name_am, current_balance, is_active)
VALUES
(1, 'acc-cash-01', 'cash', 'Cash in Hand', 'የእጅ ጥሬ ገንዘብ', 0.00, 1),
(2, 'acc-cbe-01', 'cbe', 'Commercial Bank of Ethiopia (CBE)', 'የኢትዮጵያ ንግድ ባንክ', 0.00, 1),
(3, 'acc-telebirr-01', 'telebirr', 'Telebirr', 'ቴሌብር (Telebirr)', 0.00, 1)
ON DUPLICATE KEY UPDATE is_active = 1;

INSERT INTO categories (id, uuid, name_en, name_am, type, created_at)
VALUES
(1, 'cat-raw-01', 'Raw Materials & Ingredients', 'ጥሬ እቃዎች እና ግብዓቶች', 'product', NOW()),
(2, 'cat-pkg-01', 'Packaged Products', 'የታሸጉ ምርቶች', 'product', NOW()),
(3, 'cat-bev-01', 'Beverages', 'መጠጦች', 'product', NOW()),
(4, 'cat-food-01', 'Prepared Foods & Meals', 'የተዘጋጁ ምግቦች', 'product', NOW()),
(5, 'cat-spices-01', 'Spices & Condiments', 'ቅመማ ቅመሞች እና ማጣፈጫዎች', 'product', NOW()),
(10, 'cat-exp-rent', 'Rent Expense', 'የቤት ኪራይ ወጪ', 'expense', NOW()),
(11, 'cat-exp-util', 'Utilities (Water/Electric)', 'መብራት እና ውሃ', 'expense', NOW()),
(12, 'cat-exp-salary', 'Salaries & Wages', 'የሰራተኛ ደመወዝ', 'expense', NOW()),
(13, 'cat-exp-transport', 'Transport & Fuel', 'ትራንስፖርት እና ነዳጅ', 'expense', NOW()),
(14, 'cat-exp-maint', 'Maintenance & Repairs', 'ጥገና እና እድሳት', 'expense', NOW())
ON DUPLICATE KEY UPDATE name_en = VALUES(name_en), name_am = VALUES(name_am);
