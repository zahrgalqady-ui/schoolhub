-- =============================================================================
-- Migration: 20261212010000_sync_version_and_tombstones.sql
-- Purpose:   Add optimistic-lock version, updated_at, soft-delete tombstones,
--            atomic bump triggers, partial unique indexes, and gap-free
--            transaction-ordered change log (xid8 + bigserial) for incremental sync.
-- Schema:    schoolhub (isolated from public)
-- Status:    DRAFT — DO NOT APPLY TO PRODUCTION WITHOUT EXPLICIT APPROVAL.
-- =============================================================================

BEGIN;

-- 1. Columns for optimistic locking and soft-delete tombstones on groups
--    (groups already has updated_at TIMESTAMPTZ NOT NULL DEFAULT now()).
ALTER TABLE schoolhub.groups
  ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ NULL;

-- Partial unique index so soft-deleted groups do not block re-creating a group
-- with the same (name, academic_year).
DROP INDEX IF EXISTS schoolhub.groups_name_year_unique_idx;
CREATE UNIQUE INDEX groups_name_year_unique_idx
  ON schoolhub.groups (name, academic_year)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS groups_active_idx
  ON schoolhub.groups (grade_level, name)
  WHERE deleted_at IS NULL;

-- 2. Gap-free change log keyed by (txid xid8, change_id bigserial).
--    Pull queries MUST filter `txid < pg_snapshot_xmin(pg_current_snapshot())`
--    so a cursor can NEVER advance past an uncommitted or delayed transaction.
CREATE TABLE IF NOT EXISTS schoolhub.sync_change_log (
  change_id BIGSERIAL PRIMARY KEY,
  txid xid8 NOT NULL DEFAULT pg_current_xact_id(),
  entity_type VARCHAR(64) NOT NULL,
  entity_id UUID NOT NULL,
  operation_type VARCHAR(16) NOT NULL,
  version INTEGER NOT NULL,
  record_snapshot JSONB NOT NULL,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),

  CONSTRAINT sync_change_log_op_chk CHECK (operation_type IN ('INSERT', 'UPDATE', 'DELETE'))
);

CREATE INDEX IF NOT EXISTS sync_change_log_entity_cursor_idx
  ON schoolhub.sync_change_log (entity_type, txid ASC, change_id ASC);

CREATE INDEX IF NOT EXISTS sync_change_log_entity_id_idx
  ON schoolhub.sync_change_log (entity_type, entity_id, change_id DESC);

ALTER TABLE schoolhub.sync_change_log ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE schoolhub.sync_change_log FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE schoolhub.sync_change_log FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE schoolhub.sync_change_log FROM authenticated;
  END IF;
END $$;

-- 3. Trigger function: atomically bump version & updated_at on EVERY write path
--    (sync API, REST API, or direct SQL).
CREATE OR REPLACE FUNCTION schoolhub.bump_sync_metadata()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at := clock_timestamp();
  IF TG_OP = 'INSERT' THEN
    NEW.version := COALESCE(NEW.version, 1);
  ELSIF TG_OP = 'UPDATE' THEN
    NEW.version := COALESCE(OLD.version, 1) + 1;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS groups_bump_sync_metadata_trg ON schoolhub.groups;
CREATE TRIGGER groups_bump_sync_metadata_trg
  BEFORE INSERT OR UPDATE ON schoolhub.groups
  FOR EACH ROW
  EXECUTE FUNCTION schoolhub.bump_sync_metadata();

-- 4. Trigger function: append INSERT/UPDATE/DELETE(tombstone) to sync_change_log
--    inside the exact same PostgreSQL transaction as the row mutation.
CREATE OR REPLACE FUNCTION schoolhub.log_group_change()
RETURNS TRIGGER AS $$
DECLARE
  v_op VARCHAR(16);
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_op := CASE WHEN NEW.deleted_at IS NOT NULL THEN 'DELETE' ELSE 'INSERT' END;
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
      v_op := 'DELETE';
    ELSE
      v_op := 'UPDATE';
    END IF;
  ELSE
    RETURN OLD;
  END IF;

  INSERT INTO schoolhub.sync_change_log (
    txid,
    entity_type,
    entity_id,
    operation_type,
    version,
    record_snapshot,
    changed_at
  ) VALUES (
    pg_current_xact_id(),
    'group',
    NEW.id,
    v_op,
    NEW.version,
    to_jsonb(NEW),
    NEW.updated_at
  );

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS groups_log_change_trg ON schoolhub.groups;
CREATE TRIGGER groups_log_change_trg
  AFTER INSERT OR UPDATE ON schoolhub.groups
  FOR EACH ROW
  EXECUTE FUNCTION schoolhub.log_group_change();

COMMIT;

-- -----------------------------------------------------------------------------
-- ROLLBACK STRATEGY (run manually only if reverting this migration)
-- -----------------------------------------------------------------------------
-- BEGIN;
-- DROP TRIGGER IF EXISTS groups_log_change_trg ON schoolhub.groups;
-- DROP TRIGGER IF EXISTS groups_bump_sync_metadata_trg ON schoolhub.groups;
-- DROP FUNCTION IF EXISTS schoolhub.log_group_change();
-- DROP FUNCTION IF EXISTS schoolhub.bump_sync_metadata();
-- DROP TABLE IF EXISTS schoolhub.sync_change_log;
-- DROP INDEX IF EXISTS schoolhub.groups_active_idx;
-- DROP INDEX IF EXISTS schoolhub.groups_name_year_unique_idx;
-- CREATE UNIQUE INDEX groups_name_year_unique_idx ON schoolhub.groups (name, academic_year);
-- ALTER TABLE schoolhub.groups DROP COLUMN IF EXISTS version, DROP COLUMN IF EXISTS deleted_at;
-- COMMIT;
