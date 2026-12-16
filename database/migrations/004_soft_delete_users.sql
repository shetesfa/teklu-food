-- Soft delete for users: row stays in DB, user hidden + cannot log in.
ALTER TABLE users ADD COLUMN IF NOT EXISTS deleted_at DATETIME NULL;
