-- Rollback Migration: Drop force_password_change column from users table
ALTER TABLE schoolhub.users
DROP COLUMN IF EXISTS force_password_change;
