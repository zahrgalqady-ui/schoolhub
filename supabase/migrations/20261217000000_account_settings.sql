-- =============================================================================
-- Migration: 20261217000000_account_settings.sql
-- Purpose:   Add authoritative account/user-management & Excel import settings
--            and application-level append-only audit history in schoolhub.
-- Schema:    schoolhub (isolated from public)
-- Status:    PREPARED ONLY — DO NOT EXECUTE WITHOUT EXPLICIT OWNER APPROVAL.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Precondition Checks
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF pg_catalog.to_regclass('schoolhub.users') IS NULL THEN
    RAISE EXCEPTION 'Required table schoolhub.users does not exist';
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 2. Authoritative Single-Record Account Settings Table
--    - default_user_role is restricted to ('teacher', 'student', 'parent');
--      'admin' cannot be configured as a default role.
--    - allow_admin_creation gates explicit admin creation by authorized admins.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS schoolhub.account_settings (
  singleton_key VARCHAR(32) PRIMARY KEY DEFAULT 'default',
  account_creation_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  allow_admin_creation BOOLEAN NOT NULL DEFAULT TRUE,
  allow_teacher_creation BOOLEAN NOT NULL DEFAULT TRUE,
  allow_student_creation BOOLEAN NOT NULL DEFAULT TRUE,
  allow_parent_creation BOOLEAN NOT NULL DEFAULT TRUE,
  default_new_account_status VARCHAR(16) NOT NULL DEFAULT 'active',
  default_preferred_lang VARCHAR(5) NOT NULL DEFAULT 'en',
  default_user_role VARCHAR(32) NOT NULL DEFAULT 'teacher',
  excel_import_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  allowed_excel_formats JSONB NOT NULL DEFAULT '[".xlsx",".xls"]'::jsonb,
  excel_duplicate_policy VARCHAR(16) NOT NULL DEFAULT 'skip',
  excel_invalid_row_policy VARCHAR(24) NOT NULL DEFAULT 'import_valid',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by UUID NULL REFERENCES schoolhub.users(id) ON DELETE SET NULL,

  CONSTRAINT account_settings_singleton_chk
    CHECK (singleton_key = 'default'),
  CONSTRAINT account_settings_default_status_chk
    CHECK (default_new_account_status IN ('active')),
  CONSTRAINT account_settings_default_lang_chk
    CHECK (default_preferred_lang IN ('en', 'ar')),
  CONSTRAINT account_settings_default_role_chk
    CHECK (default_user_role IN ('teacher', 'student', 'parent')),
  CONSTRAINT account_settings_allowed_excel_formats_chk
    CHECK (
      CASE
        WHEN jsonb_typeof(allowed_excel_formats) = 'array' THEN
          jsonb_array_length(allowed_excel_formats) BETWEEN 1 AND 2
          AND allowed_excel_formats <@ '[".xlsx",".xls"]'::jsonb
        ELSE FALSE
      END
    ),
  CONSTRAINT account_settings_excel_duplicate_policy_chk
    CHECK (excel_duplicate_policy IN ('skip', 'reject')),
  CONSTRAINT account_settings_excel_invalid_row_policy_chk
    CHECK (excel_invalid_row_policy IN ('block_all', 'import_valid'))
);

CREATE INDEX IF NOT EXISTS account_settings_updated_by_idx
  ON schoolhub.account_settings(updated_by);

INSERT INTO schoolhub.account_settings (singleton_key)
VALUES ('default')
ON CONFLICT (singleton_key) DO NOTHING;

-- -----------------------------------------------------------------------------
-- 3. Account Settings Audit Logs Table
--    - Application-level append-only log written transactionally with settings
--      updates (no DB triggers or rules restrict updates/deletes).
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS schoolhub.account_settings_audit_logs (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  actor_user_id UUID NULL REFERENCES schoolhub.users(id) ON DELETE SET NULL,
  action VARCHAR(32) NOT NULL DEFAULT 'SETTINGS_UPDATED',
  changed_keys JSONB NOT NULL DEFAULT '[]'::jsonb,
  previous_values JSONB NOT NULL DEFAULT '{}'::jsonb,
  new_values JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT account_settings_audit_action_chk
    CHECK (action IN ('SETTINGS_INITIALIZED', 'SETTINGS_UPDATED')),
  CONSTRAINT account_settings_audit_changed_keys_array_chk
    CHECK (jsonb_typeof(changed_keys) = 'array'),
  CONSTRAINT account_settings_audit_previous_obj_chk
    CHECK (jsonb_typeof(previous_values) = 'object'),
  CONSTRAINT account_settings_audit_new_obj_chk
    CHECK (jsonb_typeof(new_values) = 'object')
);

CREATE INDEX IF NOT EXISTS account_settings_audit_logs_actor_idx
  ON schoolhub.account_settings_audit_logs(actor_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS account_settings_audit_logs_created_at_idx
  ON schoolhub.account_settings_audit_logs(created_at DESC);

COMMIT;
