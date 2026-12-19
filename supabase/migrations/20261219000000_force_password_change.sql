-- Migration: Add force_password_change to users table
ALTER TABLE schoolhub.users
ADD COLUMN IF NOT EXISTS force_password_change BOOLEAN NOT NULL DEFAULT FALSE;
