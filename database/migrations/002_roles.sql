-- Teklu Food — Roles migration (3 roles only, Tesfa decision 2026-12-15)
-- Final roles: super_admin, admin, worker.
-- Legacy 'manager' -> 'admin'; legacy 'admin_worker' -> 'worker'.
-- Order matters: widen ENUM first (old + new values), UPDATE rows, then narrow.

-- 1. Widen ENUM so existing legacy values stay valid during the update
ALTER TABLE users MODIFY COLUMN role ENUM('super_admin', 'admin', 'worker', 'manager', 'admin_worker') NOT NULL;

-- 2. Map legacy roles
UPDATE users SET role = 'admin' WHERE role = 'manager';
UPDATE users SET role = 'worker' WHERE role = 'admin_worker';

-- 3. Narrow to the final 3 roles
ALTER TABLE users MODIFY COLUMN role ENUM('super_admin', 'admin', 'worker') NOT NULL;

-- 4. Verify — legacy roles must be 0
SELECT role, COUNT(*) AS total FROM users GROUP BY role;
