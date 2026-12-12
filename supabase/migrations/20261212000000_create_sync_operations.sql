-- =============================================================================
-- Migration: 20261212000000_create_sync_operations.sql
-- Purpose:   Server-side idempotency registry for SchoolHub sync operations
--            with durable operation identity retention (compaction vs deletion).
-- Schema:    schoolhub (isolated from public)
-- Status:    DRAFT — DO NOT APPLY TO PRODUCTION WITHOUT EXPLICIT APPROVAL.
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS schoolhub.sync_operations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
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
  -- Response cache expiration timestamp. When passed, cleanup compacts
  -- response_body and sets status='expired' while RETAINING this identity row
  -- so old operation_ids can never accidentally re-execute a mutation.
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

-- -----------------------------------------------------------------------------
-- Row Level Security (Defense in Depth)
-- -----------------------------------------------------------------------------
-- Note: The Express backend connects via the `postgres` role (rolbypassrls=true)
-- and enforces strict session-based ownership (`WHERE user_id = req.authUser.id`).
-- RLS here protects against any direct PostgREST / Data API access.
ALTER TABLE schoolhub.sync_operations ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE schoolhub.sync_operations FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE schoolhub.sync_operations FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE schoolhub.sync_operations FROM authenticated;
    GRANT SELECT ON TABLE schoolhub.sync_operations TO authenticated;
  END IF;
END $$;

DROP POLICY IF EXISTS sync_operations_select_own ON schoolhub.sync_operations;
CREATE POLICY sync_operations_select_own
  ON schoolhub.sync_operations
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

COMMIT;

-- -----------------------------------------------------------------------------
-- ROLLBACK STRATEGY (run manually only if reverting this migration)
-- -----------------------------------------------------------------------------
-- BEGIN;
-- DROP POLICY IF EXISTS sync_operations_select_own ON schoolhub.sync_operations;
-- DROP TABLE IF EXISTS schoolhub.sync_operations;
-- COMMIT;
