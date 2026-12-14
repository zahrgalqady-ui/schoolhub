-- =============================================================================
-- Migration: 20261214000000_group_lifecycle_archive_and_outbox.sql
-- Purpose:   Implement Gate E2 approved Group Soft Delete / Archive, Restore,
--            Dedicated Append-Only Lifecycle Audit, Serialized Transactional
--            Outbox (publish_seq), Positive Ignorable Allowlist, and
--            Least-Privilege SECURITY DEFINER/INVOKER Triggers.
-- Schema:    schoolhub (isolated from public)
-- Supersedes: 20261212010000_sync_version_and_tombstones.sql (DO NOT APPLY old draft)
-- Status:    PREPARED ONLY — DO NOT EXECUTE WITHOUT EXPLICIT OWNER APPROVAL.
--            Live Gate E1 verified that groups.deleted_at, groups.version,
--            sync_change_log, sync_operations, and group triggers do NOT exist live.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Precondition Checks & Superseded-Draft Guard (fail fast before any DDL)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_pg_major INTEGER;
  v_dup_count BIGINT;
  v_has_deleted_at BOOLEAN;
  v_has_version BOOLEAN;
  v_bad_version_count BIGINT;
  v_has_legacy_change_id BOOLEAN;
  v_has_publish_seq BOOLEAN;
  v_legacy_log_count BIGINT;
BEGIN
  SELECT pg_catalog.current_setting('server_version_num')::integer / 10000
    INTO v_pg_major;
  IF v_pg_major < 13 THEN
    RAISE EXCEPTION 'PostgreSQL 13+ is required (found major version %)', v_pg_major;
  END IF;

  IF pg_catalog.to_regclass('schoolhub.groups') IS NULL THEN
    RAISE EXCEPTION 'Required table schoolhub.groups does not exist';
  END IF;

  IF pg_catalog.to_regclass('schoolhub.users') IS NULL THEN
    RAISE EXCEPTION 'Required table schoolhub.users does not exist';
  END IF;

  SELECT EXISTS (
    SELECT 1
      FROM information_schema.columns
     WHERE table_schema = 'schoolhub'
       AND table_name = 'groups'
       AND column_name = 'deleted_at'
  ) INTO v_has_deleted_at;

  IF v_has_deleted_at THEN
    SELECT pg_catalog.count(*) INTO v_dup_count
    FROM (
      SELECT name, academic_year
      FROM schoolhub.groups
      WHERE deleted_at IS NULL
      GROUP BY name, academic_year
      HAVING pg_catalog.count(*) > 1
    ) d;
  ELSE
    SELECT pg_catalog.count(*) INTO v_dup_count
    FROM (
      SELECT name, academic_year
      FROM schoolhub.groups
      GROUP BY name, academic_year
      HAVING pg_catalog.count(*) > 1
    ) d;
  END IF;

  IF v_dup_count > 0 THEN
    RAISE EXCEPTION 'Found % duplicate active (name, academic_year) entries in schoolhub.groups; resolve before migration', v_dup_count;
  END IF;

  SELECT EXISTS (
    SELECT 1
      FROM information_schema.columns
     WHERE table_schema = 'schoolhub'
       AND table_name = 'groups'
       AND column_name = 'version'
  ) INTO v_has_version;

  IF v_has_version THEN
    SELECT pg_catalog.count(*) INTO v_bad_version_count
      FROM schoolhub.groups
     WHERE version IS NULL OR version < 1;
    IF v_bad_version_count > 0 THEN
      RAISE EXCEPTION 'Found % rows in schoolhub.groups with NULL or < 1 version; resolve before migration', v_bad_version_count;
    END IF;
  END IF;

  -- Guard against incompatible draft table from 20261212010000_sync_version_and_tombstones.sql.
  IF pg_catalog.to_regclass('schoolhub.sync_change_log') IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1
        FROM information_schema.columns
       WHERE table_schema = 'schoolhub'
         AND table_name = 'sync_change_log'
         AND column_name = 'change_id'
    ) INTO v_has_legacy_change_id;

    SELECT EXISTS (
      SELECT 1
        FROM information_schema.columns
       WHERE table_schema = 'schoolhub'
         AND table_name = 'sync_change_log'
         AND column_name = 'publish_seq'
    ) INTO v_has_publish_seq;

    IF v_has_legacy_change_id AND NOT v_has_publish_seq THEN
      EXECUTE 'SELECT pg_catalog.count(*) FROM schoolhub.sync_change_log' INTO v_legacy_log_count;
      IF v_legacy_log_count > 0 THEN
        RAISE EXCEPTION 'Legacy schoolhub.sync_change_log (change_id/txid) contains % rows; archive/rename it manually before applying Gate E2 migration', v_legacy_log_count;
      END IF;
      -- Safe transition when legacy draft table is empty (0 rows).
      DROP TABLE schoolhub.sync_change_log;
    ELSIF NOT v_has_publish_seq THEN
      RAISE EXCEPTION 'Unexpected schoolhub.sync_change_log schema detected (neither legacy change_id nor Gate E2 publish_seq found)';
    END IF;
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 2. Dedicated NOLOGIN, NOBYPASSRLS Function Owner Role (C2)
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'schoolhub_lifecycle_definer'
  ) THEN
    CREATE ROLE schoolhub_lifecycle_definer
      NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 3. Groups Lifecycle Columns & Atomic Partial Unique Index Replacement
-- -----------------------------------------------------------------------------
ALTER TABLE schoolhub.groups
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ NULL DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;

ALTER TABLE schoolhub.groups
  DROP CONSTRAINT IF EXISTS groups_version_positive_chk,
  ADD CONSTRAINT groups_version_positive_chk CHECK (version >= 1);

DROP INDEX IF EXISTS schoolhub.groups_name_year_unique_idx;
CREATE UNIQUE INDEX groups_name_year_unique_idx
  ON schoolhub.groups (name, academic_year)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS groups_active_idx
  ON schoolhub.groups (grade_level, name)
  WHERE deleted_at IS NULL;

-- -----------------------------------------------------------------------------
-- 3b. Idempotency Registry (sync_operations — aligned with 20261212000000 & server/schema.ts)
--     Included idempotently so environments that have not applied 20261212000000
--     still receive the required table. Safe no-op if already created.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS schoolhub.sync_operations (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES schoolhub.users(id) ON DELETE CASCADE,
  operation_id VARCHAR(128) NOT NULL,
  entity_type VARCHAR(64) NOT NULL,
  entity_id UUID,
  operation_type VARCHAR(64) NOT NULL,
  payload_hash VARCHAR(64) NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'processing',
  http_status INTEGER NOT NULL DEFAULT 200,
  response_body JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ DEFAULT (NOW() + INTERVAL '30 days'),
  compacted_at TIMESTAMPTZ NULL,

  CONSTRAINT sync_operations_user_operation_unique UNIQUE (user_id, operation_id),
  CONSTRAINT sync_operations_operation_id_len_chk CHECK (char_length(operation_id) >= 1 AND char_length(operation_id) <= 128),
  CONSTRAINT sync_operations_payload_hash_len_chk CHECK (char_length(payload_hash) = 64),
  CONSTRAINT sync_operations_status_chk CHECK (status IN ('processing', 'completed', 'failed', 'expired', 'needs_reconciliation'))
);

CREATE INDEX IF NOT EXISTS sync_operations_user_id_idx
  ON schoolhub.sync_operations(user_id);

CREATE INDEX IF NOT EXISTS sync_operations_entity_idx
  ON schoolhub.sync_operations(entity_type, entity_id);

CREATE INDEX IF NOT EXISTS sync_operations_created_at_idx
  ON schoolhub.sync_operations(created_at DESC);

CREATE INDEX IF NOT EXISTS sync_operations_expires_at_idx
  ON schoolhub.sync_operations(expires_at)
  WHERE expires_at IS NOT NULL AND status IN ('completed', 'failed');

CREATE INDEX IF NOT EXISTS sync_operations_processing_updated_idx
  ON schoolhub.sync_operations(updated_at)
  WHERE status = 'processing';

ALTER TABLE schoolhub.sync_operations ENABLE ROW LEVEL SECURITY;

-- Remove obsolete Supabase Auth (auth.uid()) policy if 20261212000000 was previously applied.
-- SchoolHub uses custom Express HMAC-signed sessions (schoolhub.sessions), NOT Supabase Auth.
DROP POLICY IF EXISTS sync_operations_select_own ON schoolhub.sync_operations;

REVOKE ALL ON TABLE schoolhub.sync_operations FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE schoolhub.sync_operations FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE schoolhub.sync_operations FROM authenticated;
  END IF;
END $$;

-- DEPLOYMENT PREREQUISITE (live backend runtime role is UNKNOWN at migration-prep time):
-- Do NOT assume the live role is `postgres`, invent a role name, or grant to PUBLIC/anon/authenticated.
-- Before production cutover, verify the actual DATABASE_URL role (read-only) for:
--   - rolsuper, rolbypassrls, table ownership, membership in schoolhub_lifecycle_definer
--   - existing schema USAGE and table privileges on schoolhub.sync_operations
-- If the verified role is NOT the table owner and does NOT have rolbypassrls = true,
-- execute under a separately approved deployment procedure:
--   GRANT USAGE ON SCHEMA schoolhub TO <VERIFIED_BACKEND_RUNTIME_ROLE>;
--   GRANT SELECT, INSERT, UPDATE ON TABLE schoolhub.sync_operations TO <VERIFIED_BACKEND_RUNTIME_ROLE>;
--   -- Do NOT grant DELETE, TRUNCATE, or TRIGGER (compaction retains rows and sets status = 'expired').
--   CREATE POLICY sync_operations_backend_rw
--     ON schoolhub.sync_operations
--     FOR ALL TO <VERIFIED_BACKEND_RUNTIME_ROLE>
--     USING (true) WITH CHECK (true);

-- -----------------------------------------------------------------------------
-- 4. Serialized Outbox State Table (C3)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS schoolhub.sync_publish_state (
  stream_key VARCHAR(64) PRIMARY KEY,
  last_seq BIGINT NOT NULL DEFAULT 0,
  min_retained_seq BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT sync_publish_state_last_seq_chk CHECK (last_seq >= 0),
  CONSTRAINT sync_publish_state_min_seq_chk CHECK (min_retained_seq >= 0)
);

INSERT INTO schoolhub.sync_publish_state (stream_key, last_seq, min_retained_seq)
VALUES ('schoolhub_groups', 0, 0)
ON CONFLICT (stream_key) DO NOTHING;

-- -----------------------------------------------------------------------------
-- 5. Positive Event Registry (C4 Ignorable Allowlist)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS schoolhub.sync_event_registry (
  event_type VARCHAR(64) PRIMARY KEY,
  is_state_changing BOOLEAN NOT NULL,
  allow_ignorable BOOLEAN NOT NULL DEFAULT FALSE,
  description VARCHAR(255),
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT sync_event_registry_stateful_not_ignorable_chk
    CHECK (NOT (allow_ignorable = TRUE AND is_state_changing = TRUE))
);

INSERT INTO schoolhub.sync_event_registry (event_type, is_state_changing, allow_ignorable, description)
VALUES
  ('GROUP_CREATED',  TRUE, FALSE, 'New active group created'),
  ('GROUP_UPDATED',  TRUE, FALSE, 'Meaningful group metadata update'),
  ('GROUP_ARCHIVED', TRUE, FALSE, 'Recoverable soft archive of group'),
  ('GROUP_RESTORED', TRUE, FALSE, 'Server-authorized online restore of group')
ON CONFLICT (event_type) DO UPDATE
  SET is_state_changing = TRUE,
      allow_ignorable = FALSE;

-- -----------------------------------------------------------------------------
-- 6. Sync Change Log — Approved Gate E2 Event Envelope (C1/C3/C4)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS schoolhub.sync_change_log (
  event_id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  publish_seq BIGINT NOT NULL UNIQUE,
  entity_type VARCHAR(64) NOT NULL,
  entity_id UUID NOT NULL,
  event_type VARCHAR(32) NOT NULL,
  envelope_version INTEGER NOT NULL DEFAULT 1,
  event_schema_version INTEGER NOT NULL DEFAULT 1,
  ignorable BOOLEAN NOT NULL DEFAULT FALSE,
  entity_version INTEGER NOT NULL,
  actor_user_id UUID NULL REFERENCES schoolhub.users(id) ON DELETE SET NULL,
  correlation_id VARCHAR(128) NULL,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  payload JSONB NOT NULL,

  CONSTRAINT sync_change_log_event_type_fk
    FOREIGN KEY (event_type) REFERENCES schoolhub.sync_event_registry(event_type) ON DELETE RESTRICT,
  CONSTRAINT sync_change_log_publish_seq_chk CHECK (publish_seq >= 1),
  CONSTRAINT sync_change_log_envelope_version_chk CHECK (envelope_version >= 1),
  CONSTRAINT sync_change_log_schema_version_chk CHECK (event_schema_version >= 1),
  CONSTRAINT sync_change_log_entity_version_chk CHECK (entity_version >= 1),
  CONSTRAINT sync_change_log_lifecycle_not_ignorable_chk
    CHECK (NOT (ignorable = TRUE AND event_type IN ('GROUP_CREATED', 'GROUP_UPDATED', 'GROUP_ARCHIVED', 'GROUP_RESTORED')))
);

CREATE INDEX IF NOT EXISTS sync_change_log_publish_seq_idx
  ON schoolhub.sync_change_log (publish_seq ASC);

CREATE INDEX IF NOT EXISTS sync_change_log_entity_seq_idx
  ON schoolhub.sync_change_log (entity_type, entity_id, publish_seq ASC);

CREATE INDEX IF NOT EXISTS sync_change_log_occurred_at_idx
  ON schoolhub.sync_change_log (occurred_at ASC);

-- Positive allowlist guard: ignorable=TRUE is allowed ONLY if registered in
-- schoolhub.sync_event_registry with is_state_changing=FALSE AND allow_ignorable=TRUE.
CREATE OR REPLACE FUNCTION schoolhub.sync_change_log_validate_ignorable_fn()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_allowed BOOLEAN;
BEGIN
  IF NEW.ignorable IS TRUE THEN
    SELECT (r.allow_ignorable AND NOT r.is_state_changing)
      INTO v_allowed
      FROM schoolhub.sync_event_registry r
     WHERE r.event_type = NEW.event_type;

    IF COALESCE(v_allowed, FALSE) IS NOT TRUE THEN
      RAISE EXCEPTION 'Event type "%" is not registered as positively ignorable', NEW.event_type;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS sync_change_log_validate_ignorable_trg ON schoolhub.sync_change_log;
CREATE TRIGGER sync_change_log_validate_ignorable_trg
  BEFORE INSERT OR UPDATE ON schoolhub.sync_change_log
  FOR EACH ROW
  EXECUTE FUNCTION schoolhub.sync_change_log_validate_ignorable_fn();

-- -----------------------------------------------------------------------------
-- 7. Dedicated Append-Only Lifecycle Audit Table (OD-E2-C-01)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS schoolhub.group_lifecycle_audit_logs (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  group_id UUID NOT NULL REFERENCES schoolhub.groups(id) ON DELETE RESTRICT,
  actor_user_id UUID NULL REFERENCES schoolhub.users(id) ON DELETE SET NULL,
  action VARCHAR(32) NOT NULL,
  source VARCHAR(32) NOT NULL DEFAULT 'direct_sql',
  previous_version INTEGER NOT NULL,
  new_version INTEGER NOT NULL,
  correlation_id VARCHAR(128) NULL,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,

  CONSTRAINT group_lifecycle_audit_action_chk
    CHECK (action IN ('GROUP_ARCHIVED', 'GROUP_RESTORED')),
  CONSTRAINT group_lifecycle_audit_source_chk
    CHECK (source IN ('api', 'legacy_delete', 'direct_sql')),
  CONSTRAINT group_lifecycle_audit_version_progression_chk
    CHECK (previous_version >= 1 AND new_version = previous_version + 1)
);

CREATE INDEX IF NOT EXISTS group_lifecycle_audit_logs_group_idx
  ON schoolhub.group_lifecycle_audit_logs (group_id, occurred_at DESC);

CREATE INDEX IF NOT EXISTS group_lifecycle_audit_logs_occurred_at_idx
  ON schoolhub.group_lifecycle_audit_logs (occurred_at DESC);

CREATE OR REPLACE FUNCTION schoolhub.group_lifecycle_audit_immutable_fn()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'schoolhub.group_lifecycle_audit_logs is append-only; % is prohibited', TG_OP;
END;
$$;

DROP TRIGGER IF EXISTS group_lifecycle_audit_immutable_trg ON schoolhub.group_lifecycle_audit_logs;
CREATE TRIGGER group_lifecycle_audit_immutable_trg
  BEFORE UPDATE OR DELETE ON schoolhub.group_lifecycle_audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION schoolhub.group_lifecycle_audit_immutable_fn();

DROP TRIGGER IF EXISTS group_lifecycle_audit_no_truncate_trg ON schoolhub.group_lifecycle_audit_logs;
CREATE TRIGGER group_lifecycle_audit_no_truncate_trg
  BEFORE TRUNCATE ON schoolhub.group_lifecycle_audit_logs
  FOR EACH STATEMENT
  EXECUTE FUNCTION schoolhub.group_lifecycle_audit_immutable_fn();

-- -----------------------------------------------------------------------------
-- 8. Least-Privilege Grants & Row Level Security (C2)
-- -----------------------------------------------------------------------------
ALTER TABLE schoolhub.sync_publish_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE schoolhub.sync_event_registry ENABLE ROW LEVEL SECURITY;
ALTER TABLE schoolhub.sync_change_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE schoolhub.group_lifecycle_audit_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE schoolhub.sync_publish_state FROM PUBLIC;
REVOKE ALL ON TABLE schoolhub.sync_event_registry FROM PUBLIC;
REVOKE ALL ON TABLE schoolhub.sync_change_log FROM PUBLIC;
REVOKE ALL ON TABLE schoolhub.group_lifecycle_audit_logs FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE schoolhub.sync_publish_state FROM anon;
    REVOKE ALL ON TABLE schoolhub.sync_event_registry FROM anon;
    REVOKE ALL ON TABLE schoolhub.sync_change_log FROM anon;
    REVOKE ALL ON TABLE schoolhub.group_lifecycle_audit_logs FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE schoolhub.sync_publish_state FROM authenticated;
    REVOKE ALL ON TABLE schoolhub.sync_event_registry FROM authenticated;
    REVOKE ALL ON TABLE schoolhub.sync_change_log FROM authenticated;
    REVOKE ALL ON TABLE schoolhub.group_lifecycle_audit_logs FROM authenticated;
  END IF;
END $$;

GRANT USAGE ON SCHEMA schoolhub TO schoolhub_lifecycle_definer;
GRANT SELECT ON TABLE schoolhub.sync_publish_state TO schoolhub_lifecycle_definer;
GRANT UPDATE (last_seq, updated_at) ON TABLE schoolhub.sync_publish_state TO schoolhub_lifecycle_definer;
GRANT SELECT ON TABLE schoolhub.sync_event_registry TO schoolhub_lifecycle_definer;
GRANT INSERT ON TABLE schoolhub.sync_change_log TO schoolhub_lifecycle_definer;
GRANT INSERT ON TABLE schoolhub.group_lifecycle_audit_logs TO schoolhub_lifecycle_definer;

DROP POLICY IF EXISTS sync_publish_state_definer_select ON schoolhub.sync_publish_state;
CREATE POLICY sync_publish_state_definer_select
  ON schoolhub.sync_publish_state FOR SELECT TO schoolhub_lifecycle_definer USING (true);

DROP POLICY IF EXISTS sync_publish_state_definer_update ON schoolhub.sync_publish_state;
CREATE POLICY sync_publish_state_definer_update
  ON schoolhub.sync_publish_state FOR UPDATE TO schoolhub_lifecycle_definer USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS sync_event_registry_definer_select ON schoolhub.sync_event_registry;
CREATE POLICY sync_event_registry_definer_select
  ON schoolhub.sync_event_registry FOR SELECT TO schoolhub_lifecycle_definer USING (true);

DROP POLICY IF EXISTS sync_change_log_definer_insert ON schoolhub.sync_change_log;
CREATE POLICY sync_change_log_definer_insert
  ON schoolhub.sync_change_log FOR INSERT TO schoolhub_lifecycle_definer WITH CHECK (true);

DROP POLICY IF EXISTS group_lifecycle_audit_definer_insert ON schoolhub.group_lifecycle_audit_logs;
CREATE POLICY group_lifecycle_audit_definer_insert
  ON schoolhub.group_lifecycle_audit_logs FOR INSERT TO schoolhub_lifecycle_definer WITH CHECK (true);

-- -----------------------------------------------------------------------------
-- 9. Lifecycle Triggers: BEFORE (INVOKER) & AFTER (DEFINER) (C1/C2)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION schoolhub.groups_before_write_fn()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.version := 1;
    NEW.deleted_at := NULL;
    NEW.updated_at := pg_catalog.clock_timestamp();
    RETURN NEW;
  END IF;

  -- TG_OP = 'UPDATE': bump version/updated_at ONLY on meaningful column change.
  IF (
    NEW.name IS DISTINCT FROM OLD.name
    OR NEW.grade_level IS DISTINCT FROM OLD.grade_level
    OR NEW.academic_year_id IS DISTINCT FROM OLD.academic_year_id
    OR NEW.academic_year IS DISTINCT FROM OLD.academic_year
    OR NEW.deleted_at IS DISTINCT FROM OLD.deleted_at
  ) THEN
    NEW.version := OLD.version + 1;
    NEW.updated_at := pg_catalog.clock_timestamp();
  ELSE
    NEW.version := OLD.version;
    NEW.updated_at := OLD.updated_at;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION schoolhub.groups_after_write_fn()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_event_type VARCHAR(32);
  v_publish_seq BIGINT;
  v_row_count INTEGER;
  v_raw_actor TEXT;
  v_actor_uuid UUID;
  v_correlation_id VARCHAR(128);
  v_source VARCHAR(32);
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  -- Fixed constant key for serialized group outbox publishing
  v_lock_key CONSTANT BIGINT := 814920371;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_event_type := 'GROUP_CREATED';
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.version IS NOT DISTINCT FROM OLD.version THEN
      -- No-op SQL UPDATE: emit nothing.
      RETURN NEW;
    END IF;
    IF OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL THEN
      v_event_type := 'GROUP_ARCHIVED';
    ELSIF OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL THEN
      v_event_type := 'GROUP_RESTORED';
    ELSE
      v_event_type := 'GROUP_UPDATED';
    END IF;
  ELSE
    RETURN NEW;
  END IF;

  -- Non-authoritative attribution metadata (NEVER used for authorization).
  v_raw_actor := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('schoolhub.actor_user_id', true)), '');
  IF v_raw_actor IS NOT NULL
     AND v_raw_actor ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
    v_actor_uuid := v_raw_actor::uuid;
  ELSE
    v_actor_uuid := NULL;
  END IF;

  v_correlation_id := pg_catalog.left(
    NULLIF(pg_catalog.btrim(pg_catalog.current_setting('schoolhub.correlation_id', true)), ''),
    128
  );

  v_source := COALESCE(pg_catalog.current_setting('schoolhub.lifecycle_source', true), '');
  IF v_source NOT IN ('api', 'legacy_delete') THEN
    v_source := 'direct_sql';
  END IF;

  -- Serialize publish_seq allocation inside the same transaction (held until COMMIT/ROLLBACK).
  PERFORM pg_catalog.pg_advisory_xact_lock(v_lock_key);

  UPDATE schoolhub.sync_publish_state
     SET last_seq = last_seq + 1,
         updated_at = v_now
   WHERE stream_key = 'schoolhub_groups'
  RETURNING last_seq INTO v_publish_seq;

  GET DIAGNOSTICS v_row_count = ROW_COUNT;
  IF v_row_count <> 1 THEN
    RAISE EXCEPTION 'schoolhub.sync_publish_state invariant violated (expected 1 row updated, got %)', v_row_count;
  END IF;

  INSERT INTO schoolhub.sync_change_log (
    publish_seq,
    entity_type,
    entity_id,
    event_type,
    envelope_version,
    event_schema_version,
    ignorable,
    entity_version,
    actor_user_id,
    correlation_id,
    occurred_at,
    payload
  ) VALUES (
    v_publish_seq,
    'group',
    NEW.id,
    v_event_type,
    1,
    1,
    FALSE,
    NEW.version,
    v_actor_uuid,
    v_correlation_id,
    v_now,
    pg_catalog.jsonb_build_object(
      'id', NEW.id,
      'name', NEW.name,
      'grade_level', NEW.grade_level,
      'academic_year_id', NEW.academic_year_id,
      'academic_year', NEW.academic_year,
      'version', NEW.version,
      'deleted_at', NEW.deleted_at,
      'created_at', NEW.created_at,
      'updated_at', NEW.updated_at
    )
  );

  IF v_event_type IN ('GROUP_ARCHIVED', 'GROUP_RESTORED') THEN
    INSERT INTO schoolhub.group_lifecycle_audit_logs (
      group_id,
      actor_user_id,
      action,
      source,
      previous_version,
      new_version,
      correlation_id,
      occurred_at,
      metadata
    ) VALUES (
      NEW.id,
      v_actor_uuid,
      v_event_type,
      v_source,
      OLD.version,
      NEW.version,
      v_correlation_id,
      v_now,
      pg_catalog.jsonb_build_object('source', v_source)
    );
  END IF;

  RETURN NEW;
END;
$$;

-- Fail-fast version-aware ownership transfer precondition (PG 13+).
-- PostgreSQL 13-15 verifies standard MEMBER privilege.
-- PostgreSQL 16+ verifies membership WITH SET OPTION via the 'SET' privilege.
DO $$
DECLARE
  v_pg_major_num INTEGER;
  v_is_super BOOLEAN;
  v_has_priv BOOLEAN;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'schoolhub_lifecycle_definer'
  ) THEN
    RAISE EXCEPTION 'Ownership transfer aborted: target role schoolhub_lifecycle_definer does not exist';
  END IF;

  SELECT r.rolsuper INTO v_is_super
    FROM pg_catalog.pg_roles r
   WHERE r.rolname = current_user;

  SELECT pg_catalog.current_setting('server_version_num')::integer INTO v_pg_major_num;

  IF v_pg_major_num >= 160000 THEN
    v_has_priv := pg_catalog.pg_has_role(current_user, 'schoolhub_lifecycle_definer', 'SET');
  ELSE
    v_has_priv := pg_catalog.pg_has_role(current_user, 'schoolhub_lifecycle_definer', 'MEMBER');
  END IF;

  IF COALESCE(v_is_super, FALSE) IS NOT TRUE AND COALESCE(v_has_priv, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Ownership transfer aborted: executor "%" lacks required ownership transfer privilege (superuser or PG16+ SET membership / PG13-15 MEMBER)', current_user;
  END IF;
END $$;

-- PostgreSQL requires the new owner to hold CREATE on the target schema during
-- ALTER FUNCTION ... OWNER TO. Grant temporarily inside this transaction and
-- revoke immediately so schoolhub_lifecycle_definer holds NO permanent CREATE privilege.
GRANT CREATE ON SCHEMA schoolhub TO schoolhub_lifecycle_definer;
ALTER FUNCTION schoolhub.groups_after_write_fn() OWNER TO schoolhub_lifecycle_definer;
REVOKE CREATE ON SCHEMA schoolhub FROM schoolhub_lifecycle_definer;

REVOKE ALL ON FUNCTION schoolhub.groups_before_write_fn() FROM PUBLIC;
REVOKE ALL ON FUNCTION schoolhub.groups_after_write_fn() FROM PUBLIC;
REVOKE ALL ON FUNCTION schoolhub.group_lifecycle_audit_immutable_fn() FROM PUBLIC;
REVOKE ALL ON FUNCTION schoolhub.sync_change_log_validate_ignorable_fn() FROM PUBLIC;

-- Remove superseded draft triggers & functions from 20261212010000 if present
-- so they can never coexist with the Gate E2 triggers.
DROP TRIGGER IF EXISTS groups_log_change_trg ON schoolhub.groups;
DROP TRIGGER IF EXISTS groups_bump_sync_metadata_trg ON schoolhub.groups;
DROP FUNCTION IF EXISTS schoolhub.log_group_change();
DROP FUNCTION IF EXISTS schoolhub.bump_sync_metadata();

DROP TRIGGER IF EXISTS groups_before_write_trg ON schoolhub.groups;
CREATE TRIGGER groups_before_write_trg
  BEFORE INSERT OR UPDATE ON schoolhub.groups
  FOR EACH ROW
  EXECUTE FUNCTION schoolhub.groups_before_write_fn();

DROP TRIGGER IF EXISTS groups_after_write_trg ON schoolhub.groups;
CREATE TRIGGER groups_after_write_trg
  AFTER INSERT OR UPDATE ON schoolhub.groups
  FOR EACH ROW
  EXECUTE FUNCTION schoolhub.groups_after_write_fn();

-- -----------------------------------------------------------------------------
-- 10. Deep Existing-Object Schema & Security Drift Validation (PG 13+)
--     Verifies columns/types/nullability/lengths, PKs, UNIQUEs, FKs + delete
--     rules, CHECKs, indexes (uniqueness/AM/predicate), RLS + policies (cmd/
--     roles/expressions), definer role flags, function owner/security/
--     search_path/PUBLIC EXECUTE, and triggers (timing/events/scope/function).
--     Any mismatch raises an exception and rolls back the entire transaction.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_missing TEXT[];
BEGIN
  -- 10a. Columns: name, data_type, is_nullable, and character_maximum_length
  WITH required_cols(tbl, col, expected_type, expected_nullable, expected_maxlen) AS (
    VALUES
      -- schoolhub.sync_operations
      ('sync_operations', 'id', 'uuid', 'NO', NULL::integer),
      ('sync_operations', 'user_id', 'uuid', 'NO', NULL),
      ('sync_operations', 'operation_id', 'character varying', 'NO', 128),
      ('sync_operations', 'entity_type', 'character varying', 'NO', 64),
      ('sync_operations', 'entity_id', 'uuid', 'YES', NULL),
      ('sync_operations', 'operation_type', 'character varying', 'NO', 64),
      ('sync_operations', 'payload_hash', 'character varying', 'NO', 64),
      ('sync_operations', 'status', 'character varying', 'NO', 24),
      ('sync_operations', 'http_status', 'integer', 'NO', NULL),
      ('sync_operations', 'response_body', 'jsonb', 'NO', NULL),
      ('sync_operations', 'created_at', 'timestamp with time zone', 'NO', NULL),
      ('sync_operations', 'updated_at', 'timestamp with time zone', 'NO', NULL),
      ('sync_operations', 'expires_at', 'timestamp with time zone', 'YES', NULL),
      ('sync_operations', 'compacted_at', 'timestamp with time zone', 'YES', NULL),
      -- schoolhub.sync_publish_state
      ('sync_publish_state', 'stream_key', 'character varying', 'NO', 64),
      ('sync_publish_state', 'last_seq', 'bigint', 'NO', NULL),
      ('sync_publish_state', 'min_retained_seq', 'bigint', 'NO', NULL),
      ('sync_publish_state', 'updated_at', 'timestamp with time zone', 'NO', NULL),
      -- schoolhub.sync_event_registry
      ('sync_event_registry', 'event_type', 'character varying', 'NO', 64),
      ('sync_event_registry', 'is_state_changing', 'boolean', 'NO', NULL),
      ('sync_event_registry', 'allow_ignorable', 'boolean', 'NO', NULL),
      ('sync_event_registry', 'description', 'character varying', 'YES', 255),
      ('sync_event_registry', 'created_at', 'timestamp with time zone', 'NO', NULL),
      -- schoolhub.sync_change_log (Gate E2 envelope)
      ('sync_change_log', 'event_id', 'uuid', 'NO', NULL),
      ('sync_change_log', 'publish_seq', 'bigint', 'NO', NULL),
      ('sync_change_log', 'entity_type', 'character varying', 'NO', 64),
      ('sync_change_log', 'entity_id', 'uuid', 'NO', NULL),
      ('sync_change_log', 'event_type', 'character varying', 'NO', 32),
      ('sync_change_log', 'envelope_version', 'integer', 'NO', NULL),
      ('sync_change_log', 'event_schema_version', 'integer', 'NO', NULL),
      ('sync_change_log', 'ignorable', 'boolean', 'NO', NULL),
      ('sync_change_log', 'entity_version', 'integer', 'NO', NULL),
      ('sync_change_log', 'actor_user_id', 'uuid', 'YES', NULL),
      ('sync_change_log', 'correlation_id', 'character varying', 'YES', 128),
      ('sync_change_log', 'occurred_at', 'timestamp with time zone', 'NO', NULL),
      ('sync_change_log', 'payload', 'jsonb', 'NO', NULL),
      -- schoolhub.group_lifecycle_audit_logs
      ('group_lifecycle_audit_logs', 'id', 'uuid', 'NO', NULL),
      ('group_lifecycle_audit_logs', 'group_id', 'uuid', 'NO', NULL),
      ('group_lifecycle_audit_logs', 'actor_user_id', 'uuid', 'YES', NULL),
      ('group_lifecycle_audit_logs', 'action', 'character varying', 'NO', 32),
      ('group_lifecycle_audit_logs', 'source', 'character varying', 'NO', 32),
      ('group_lifecycle_audit_logs', 'previous_version', 'integer', 'NO', NULL),
      ('group_lifecycle_audit_logs', 'new_version', 'integer', 'NO', NULL),
      ('group_lifecycle_audit_logs', 'correlation_id', 'character varying', 'YES', 128),
      ('group_lifecycle_audit_logs', 'occurred_at', 'timestamp with time zone', 'NO', NULL),
      ('group_lifecycle_audit_logs', 'metadata', 'jsonb', 'NO', NULL)
  )
  SELECT pg_catalog.array_agg(
           r.tbl || '.' || r.col ||
           ' (expected ' || r.expected_type || ' null=' || r.expected_nullable ||
           COALESCE(' len=' || r.expected_maxlen::text, '') ||
           ', found ' || COALESCE(c.data_type, 'MISSING') ||
           ' null=' || COALESCE(c.is_nullable, '?') ||
           COALESCE(' len=' || c.character_maximum_length::text, '') || ')'
         )
    INTO v_missing
    FROM required_cols r
    LEFT JOIN information_schema.columns c
      ON c.table_schema = 'schoolhub'
     AND c.table_name = r.tbl
     AND c.column_name = r.col
   WHERE c.column_name IS NULL
      OR c.data_type <> r.expected_type
      OR c.is_nullable <> r.expected_nullable
      OR (r.expected_maxlen IS NOT NULL AND c.character_maximum_length IS DISTINCT FROM r.expected_maxlen);

  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'Schema drift detected (columns): %', pg_catalog.array_to_string(v_missing, ', ');
  END IF;

  -- 10b. Primary keys, named UNIQUE/CHECK constraints, and FK targets + delete rules
  WITH required_constraints(tbl, cname, ctype) AS (
    VALUES
      ('groups', 'groups_version_positive_chk', 'c'),
      ('sync_operations', 'sync_operations_user_operation_unique', 'u'),
      ('sync_operations', 'sync_operations_operation_id_len_chk', 'c'),
      ('sync_operations', 'sync_operations_payload_hash_len_chk', 'c'),
      ('sync_operations', 'sync_operations_status_chk', 'c'),
      ('sync_publish_state', 'sync_publish_state_last_seq_chk', 'c'),
      ('sync_publish_state', 'sync_publish_state_min_seq_chk', 'c'),
      ('sync_event_registry', 'sync_event_registry_stateful_not_ignorable_chk', 'c'),
      ('sync_change_log', 'sync_change_log_event_type_fk', 'f'),
      ('sync_change_log', 'sync_change_log_publish_seq_chk', 'c'),
      ('sync_change_log', 'sync_change_log_envelope_version_chk', 'c'),
      ('sync_change_log', 'sync_change_log_schema_version_chk', 'c'),
      ('sync_change_log', 'sync_change_log_entity_version_chk', 'c'),
      ('sync_change_log', 'sync_change_log_lifecycle_not_ignorable_chk', 'c'),
      ('group_lifecycle_audit_logs', 'group_lifecycle_audit_action_chk', 'c'),
      ('group_lifecycle_audit_logs', 'group_lifecycle_audit_source_chk', 'c'),
      ('group_lifecycle_audit_logs', 'group_lifecycle_audit_version_progression_chk', 'c')
  )
  SELECT pg_catalog.array_agg(r.tbl || '.' || r.cname)
    INTO v_missing
    FROM required_constraints r
    LEFT JOIN pg_catalog.pg_constraint con
      ON con.conname = r.cname
     AND con.contype = r.ctype
     AND con.conrelid = pg_catalog.to_regclass('schoolhub.' || r.tbl)
   WHERE con.oid IS NULL;

  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'Schema drift detected (missing constraints): %', pg_catalog.array_to_string(v_missing, ', ');
  END IF;

  -- Every target table must have a primary key
  SELECT pg_catalog.array_agg(t.tbl)
    INTO v_missing
    FROM (VALUES ('sync_operations'), ('sync_publish_state'), ('sync_event_registry'), ('sync_change_log'), ('group_lifecycle_audit_logs')) AS t(tbl)
    LEFT JOIN pg_catalog.pg_constraint con
      ON con.conrelid = pg_catalog.to_regclass('schoolhub.' || t.tbl)
     AND con.contype = 'p'
   WHERE con.oid IS NULL;

  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'Schema drift detected (missing primary keys): %', pg_catalog.array_to_string(v_missing, ', ');
  END IF;

  -- Foreign key targets, target columns, and ON DELETE actions (c=CASCADE, r=RESTRICT, n=SET NULL)
  WITH required_fks(src_tbl, src_col, ref_tbl, ref_col, del_action) AS (
    VALUES
      ('sync_operations', 'user_id', 'users', 'id', 'c'),
      ('sync_change_log', 'event_type', 'sync_event_registry', 'event_type', 'r'),
      ('sync_change_log', 'actor_user_id', 'users', 'id', 'n'),
      ('group_lifecycle_audit_logs', 'group_id', 'groups', 'id', 'r'),
      ('group_lifecycle_audit_logs', 'actor_user_id', 'users', 'id', 'n')
  )
  SELECT pg_catalog.array_agg(r.src_tbl || '.' || r.src_col || ' -> ' || r.ref_tbl || '.' || r.ref_col || ' (del=' || r.del_action || ')')
    INTO v_missing
    FROM required_fks r
   WHERE NOT EXISTS (
     SELECT 1
       FROM pg_catalog.pg_constraint con
       JOIN pg_catalog.pg_attribute satt
         ON satt.attrelid = con.conrelid
        AND satt.attnum = con.conkey[1]
       JOIN pg_catalog.pg_attribute ratt
         ON ratt.attrelid = con.confrelid
        AND ratt.attnum = con.confkey[1]
      WHERE con.contype = 'f'
        AND con.conrelid = pg_catalog.to_regclass('schoolhub.' || r.src_tbl)
        AND con.confrelid = pg_catalog.to_regclass('schoolhub.' || r.ref_tbl)
        AND pg_catalog.array_length(con.conkey, 1) = 1
        AND pg_catalog.array_length(con.confkey, 1) = 1
        AND satt.attname = r.src_col
        AND ratt.attname = r.ref_col
        AND con.confdeltype = r.del_action
   );

  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'Schema drift detected (foreign keys / delete rules): %', pg_catalog.array_to_string(v_missing, ', ');
  END IF;

  -- 10c. Indexes: exact column order, uniqueness, access method (btree), and partial predicates
  WITH required_indexes(tbl, idx, expect_cols, expect_unique, expect_partial) AS (
    VALUES
      ('groups', 'groups_name_year_unique_idx', ARRAY['name', 'academic_year']::name[], TRUE, TRUE),
      ('groups', 'groups_active_idx', ARRAY['grade_level', 'name']::name[], FALSE, TRUE),
      ('sync_operations', 'sync_operations_user_id_idx', ARRAY['user_id']::name[], FALSE, FALSE),
      ('sync_operations', 'sync_operations_entity_idx', ARRAY['entity_type', 'entity_id']::name[], FALSE, FALSE),
      ('sync_operations', 'sync_operations_created_at_idx', ARRAY['created_at']::name[], FALSE, FALSE),
      ('sync_operations', 'sync_operations_expires_at_idx', ARRAY['expires_at']::name[], FALSE, TRUE),
      ('sync_operations', 'sync_operations_processing_updated_idx', ARRAY['updated_at']::name[], FALSE, TRUE),
      ('sync_change_log', 'sync_change_log_publish_seq_idx', ARRAY['publish_seq']::name[], FALSE, FALSE),
      ('sync_change_log', 'sync_change_log_entity_seq_idx', ARRAY['entity_type', 'entity_id', 'publish_seq']::name[], FALSE, FALSE),
      ('sync_change_log', 'sync_change_log_occurred_at_idx', ARRAY['occurred_at']::name[], FALSE, FALSE),
      ('group_lifecycle_audit_logs', 'group_lifecycle_audit_logs_group_idx', ARRAY['group_id', 'occurred_at']::name[], FALSE, FALSE),
      ('group_lifecycle_audit_logs', 'group_lifecycle_audit_logs_occurred_at_idx', ARRAY['occurred_at']::name[], FALSE, FALSE)
  )
  SELECT pg_catalog.array_agg(r.tbl || '.' || r.idx)
    INTO v_missing
    FROM required_indexes r
    LEFT JOIN pg_catalog.pg_class ic
      ON ic.oid = pg_catalog.to_regclass('schoolhub.' || r.idx)
    LEFT JOIN pg_catalog.pg_index ix
      ON ix.indexrelid = ic.oid
     AND ix.indrelid = pg_catalog.to_regclass('schoolhub.' || r.tbl)
    LEFT JOIN pg_catalog.pg_am am
      ON am.oid = ic.relam
   WHERE ix.indexrelid IS NULL
      OR ix.indisunique IS DISTINCT FROM r.expect_unique
      OR (ix.indpred IS NOT NULL) IS DISTINCT FROM r.expect_partial
      OR am.amname IS DISTINCT FROM 'btree'
      OR (
        SELECT pg_catalog.array_agg(a.attname ORDER BY k.ord)
          FROM pg_catalog.unnest(ix.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
          JOIN pg_catalog.pg_attribute a
            ON a.attrelid = ix.indrelid
           AND a.attnum = k.attnum
      ) IS DISTINCT FROM r.expect_cols;

  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'Schema drift detected (indexes): %', pg_catalog.array_to_string(v_missing, ', ');
  END IF;

  -- Verify groups partial index predicates explicitly reference deleted_at IS NULL
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_class ic
      JOIN pg_catalog.pg_index ix ON ix.indexrelid = ic.oid
     WHERE ic.oid IN (
       pg_catalog.to_regclass('schoolhub.groups_name_year_unique_idx'),
       pg_catalog.to_regclass('schoolhub.groups_active_idx')
     )
       AND pg_catalog.lower(COALESCE(pg_catalog.pg_get_expr(ix.indpred, ix.indrelid), '')) NOT LIKE '%deleted_at is null%'
  ) THEN
    RAISE EXCEPTION 'Schema drift detected: groups partial index predicate must filter deleted_at IS NULL';
  END IF;

  -- 10d. RLS enabled & obsolete sync_operations_select_own absent
  SELECT pg_catalog.array_agg(t.tbl)
    INTO v_missing
    FROM (VALUES ('sync_operations'), ('sync_publish_state'), ('sync_event_registry'), ('sync_change_log'), ('group_lifecycle_audit_logs')) AS t(tbl)
    JOIN pg_catalog.pg_class cls
      ON cls.oid = pg_catalog.to_regclass('schoolhub.' || t.tbl)
   WHERE NOT cls.relrowsecurity;

  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'Schema drift detected (RLS not enabled): %', pg_catalog.array_to_string(v_missing, ', ');
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_policies
     WHERE schemaname = 'schoolhub'
       AND tablename = 'sync_operations'
       AND policyname = 'sync_operations_select_own'
  ) THEN
    RAISE EXCEPTION 'Obsolete auth.uid() policy sync_operations_select_own still exists on schoolhub.sync_operations';
  END IF;

  -- 10e. Exact definer RLS policies (command, role list, USING, WITH CHECK)
  WITH required_policies(tbl, pol, expected_cmd, expected_role) AS (
    VALUES
      ('sync_publish_state', 'sync_publish_state_definer_select', 'SELECT', 'schoolhub_lifecycle_definer'),
      ('sync_publish_state', 'sync_publish_state_definer_update', 'UPDATE', 'schoolhub_lifecycle_definer'),
      ('sync_event_registry', 'sync_event_registry_definer_select', 'SELECT', 'schoolhub_lifecycle_definer'),
      ('sync_change_log', 'sync_change_log_definer_insert', 'INSERT', 'schoolhub_lifecycle_definer'),
      ('group_lifecycle_audit_logs', 'group_lifecycle_audit_definer_insert', 'INSERT', 'schoolhub_lifecycle_definer')
  )
  SELECT pg_catalog.array_agg(r.tbl || '.' || r.pol)
    INTO v_missing
    FROM required_policies r
    LEFT JOIN pg_catalog.pg_policies p
      ON p.schemaname = 'schoolhub'
     AND p.tablename = r.tbl
     AND p.policyname = r.pol
   WHERE p.policyname IS NULL
      OR p.cmd <> r.expected_cmd
      OR p.roles <> ARRAY[r.expected_role]::name[]
      OR (r.expected_cmd IN ('SELECT', 'UPDATE') AND COALESCE(p.qual, '') <> 'true')
      OR (r.expected_cmd IN ('INSERT', 'UPDATE') AND COALESCE(p.with_check, '') <> 'true');

  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'Schema drift detected (definer RLS policies): %', pg_catalog.array_to_string(v_missing, ', ');
  END IF;

  -- 10f. Definer role attributes & no permanent schema CREATE privilege (C2 least privilege)
  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_roles
     WHERE rolname = 'schoolhub_lifecycle_definer'
       AND NOT rolsuper
       AND NOT rolinherit
       AND NOT rolcreaterole
       AND NOT rolcreatedb
       AND NOT rolcanlogin
       AND NOT rolreplication
       AND NOT rolbypassrls
  ) THEN
    RAISE EXCEPTION 'Role drift detected: schoolhub_lifecycle_definer does not match required NOLOGIN/NOINHERIT/NOBYPASSRLS/NOSUPERUSER attributes';
  END IF;

  IF pg_catalog.has_schema_privilege('schoolhub_lifecycle_definer', 'schoolhub', 'CREATE') THEN
    RAISE EXCEPTION 'Privilege drift detected: schoolhub_lifecycle_definer must NOT retain CREATE privilege on schema schoolhub';
  END IF;

  -- 10g. Trigger functions: owner, SECURITY mode, search_path, PUBLIC EXECUTE revoked
  WITH required_fns(sig, expect_secdef, expect_owner) AS (
    VALUES
      ('schoolhub.groups_before_write_fn()', FALSE, NULL::text),
      ('schoolhub.groups_after_write_fn()', TRUE, 'schoolhub_lifecycle_definer'),
      ('schoolhub.group_lifecycle_audit_immutable_fn()', FALSE, NULL::text),
      ('schoolhub.sync_change_log_validate_ignorable_fn()', FALSE, NULL::text)
  )
  SELECT pg_catalog.array_agg(r.sig)
    INTO v_missing
    FROM required_fns r
    LEFT JOIN pg_catalog.pg_proc p
      ON p.oid = pg_catalog.to_regprocedure(r.sig)
    LEFT JOIN pg_catalog.pg_roles ow
      ON ow.oid = p.proowner
   WHERE p.oid IS NULL
      OR p.prosecdef IS DISTINCT FROM r.expect_secdef
      OR (r.expect_owner IS NOT NULL AND ow.rolname IS DISTINCT FROM r.expect_owner)
      OR NOT (COALESCE(p.proconfig, ARRAY[]::text[]) @> ARRAY['search_path=pg_catalog, pg_temp'])
      OR pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE');

  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'Function security drift detected: %', pg_catalog.array_to_string(v_missing, ', ');
  END IF;

  -- 10h. Triggers: timing/events/scope (tgtype) & referenced function; legacy absent
  --      tgtype bits: ROW=1, BEFORE=2, INSERT=4, DELETE=8, UPDATE=16, TRUNCATE=32
  WITH required_trgs(tbl, trg, expect_tgtype, expect_fn) AS (
    VALUES
      ('groups', 'groups_before_write_trg', 23, 'schoolhub.groups_before_write_fn()'),
      ('groups', 'groups_after_write_trg', 21, 'schoolhub.groups_after_write_fn()'),
      ('sync_change_log', 'sync_change_log_validate_ignorable_trg', 23, 'schoolhub.sync_change_log_validate_ignorable_fn()'),
      ('group_lifecycle_audit_logs', 'group_lifecycle_audit_immutable_trg', 27, 'schoolhub.group_lifecycle_audit_immutable_fn()'),
      ('group_lifecycle_audit_logs', 'group_lifecycle_audit_no_truncate_trg', 34, 'schoolhub.group_lifecycle_audit_immutable_fn()')
  )
  SELECT pg_catalog.array_agg(r.tbl || '.' || r.trg)
    INTO v_missing
    FROM required_trgs r
    LEFT JOIN pg_catalog.pg_trigger t
      ON t.tgrelid = pg_catalog.to_regclass('schoolhub.' || r.tbl)
     AND t.tgname = r.trg
     AND NOT t.tgisinternal
   WHERE t.oid IS NULL
      OR t.tgtype <> r.expect_tgtype
      OR t.tgfoid IS DISTINCT FROM pg_catalog.to_regprocedure(r.expect_fn);

  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'Trigger drift detected: %', pg_catalog.array_to_string(v_missing, ', ');
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_trigger
     WHERE tgrelid = pg_catalog.to_regclass('schoolhub.groups')
       AND tgname IN ('groups_log_change_trg', 'groups_bump_sync_metadata_trg')
       AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'Superseded legacy triggers from 20261212010000 still exist on schoolhub.groups';
  END IF;
END $$;

COMMIT;

-- -----------------------------------------------------------------------------
-- POST-MIGRATION READ-ONLY VERIFICATION QUERIES (run separately after approval)
-- -----------------------------------------------------------------------------
-- SELECT column_name, data_type, is_nullable, column_default
--   FROM information_schema.columns
--  WHERE table_schema = 'schoolhub' AND table_name = 'groups'
--  ORDER BY ordinal_position;
--
-- SELECT indexname, indexdef
--   FROM pg_indexes
--  WHERE schemaname = 'schoolhub' AND tablename = 'groups';
--
-- SELECT tgname, tgtype FROM pg_trigger
--  WHERE tgrelid = 'schoolhub.groups'::regclass AND NOT tgisinternal;
--
-- SELECT stream_key, last_seq, min_retained_seq
--   FROM schoolhub.sync_publish_state;
--
-- -----------------------------------------------------------------------------
-- ROLLBACK STRATEGY
-- -----------------------------------------------------------------------------
-- DEV / STAGING ONLY (before any meaningful archive/audit/sync rows exist):
--   BEGIN;
--   DROP TRIGGER IF EXISTS groups_after_write_trg ON schoolhub.groups;
--   DROP TRIGGER IF EXISTS groups_before_write_trg ON schoolhub.groups;
--   DROP FUNCTION IF EXISTS schoolhub.groups_after_write_fn();
--   DROP FUNCTION IF EXISTS schoolhub.groups_before_write_fn();
--   DROP TABLE IF EXISTS schoolhub.group_lifecycle_audit_logs;
--   DROP TABLE IF EXISTS schoolhub.sync_change_log;
--   DROP TABLE IF EXISTS schoolhub.sync_event_registry;
--   DROP TABLE IF EXISTS schoolhub.sync_publish_state;
--   DROP FUNCTION IF EXISTS schoolhub.group_lifecycle_audit_immutable_fn();
--   DROP FUNCTION IF EXISTS schoolhub.sync_change_log_validate_ignorable_fn();
--   DROP INDEX IF EXISTS schoolhub.groups_active_idx;
--   DROP INDEX IF EXISTS schoolhub.groups_name_year_unique_idx;
--   -- Recreate non-partial unique index ONLY after confirming zero duplicates:
--   CREATE UNIQUE INDEX groups_name_year_unique_idx ON schoolhub.groups (name, academic_year);
--   ALTER TABLE schoolhub.groups DROP CONSTRAINT IF EXISTS groups_version_positive_chk;
--   ALTER TABLE schoolhub.groups DROP COLUMN IF EXISTS version, DROP COLUMN IF EXISTS deleted_at;
--   COMMIT;
--
-- PRODUCTION: FORWARD-FIX ONLY once any group has been archived or any row
-- exists in group_lifecycle_audit_logs or sync_change_log.
