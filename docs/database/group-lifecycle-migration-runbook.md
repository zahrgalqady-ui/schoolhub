# SchoolHub — Group Lifecycle, Archive & Outbox Migration Runbook
**Phase:** R3.2.3-E3-P-J  
**Target Migration:** `supabase/migrations/20261214000000_group_lifecycle_archive_and_outbox.sql`  
**Status:** PREPARED DESIGN ONLY — NOT AUTHORIZED FOR EXECUTION  

---

## 1. Overview & Scope

This runbook defines the operational prerequisites, safety guarantees, execution sequences, and post-deployment verification procedures for applying the Group Soft Delete, Archive, Restore, Dedicated Audit Log, and Serialized Outbox architecture to SchoolHub.

**CRITICAL:** This runbook is a deployment preparation artifact. It does **not** authorize executing migrations or connecting to any database. A future migration run requires separate, explicit owner approval.

---

## 2. Pre-Deployment Read-Only Checklist & Ownership Verification

Before any future authorized execution, an operator must perform read-only verification of:

1. **PostgreSQL Version:** Verify server version is `>= 13` (enforced automatically by migration precondition check).
2. **Migration Executor Privileges (Version-Aware):**
   - **PostgreSQL 13–15:** Executor must be superuser or hold `MEMBER` privilege on `schoolhub_lifecycle_definer`.
   - **PostgreSQL 16+:** Executor must be superuser or hold membership with the `SET` option (`SET` privilege) on `schoolhub_lifecycle_definer`.
3. **Definer Role & Privileges:** Verify `schoolhub_lifecycle_definer` exists with `NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS` and holds **no** permanent `CREATE` privilege on schema `schoolhub`.
4. **Existing Schema Inventory:** Verify `schoolhub.groups`, `schoolhub.users`, and core RLS-enabled tables exist.
5. **Migration History & Legacy State:** Inspect the presence and row count of legacy `schoolhub.sync_change_log` (from superseded draft `20261212010000`). If non-empty (`> 0` rows), migration aborts to protect historical data.
6. **Data Integrity Preconditions:**
   - Verify zero duplicate active `(name, academic_year)` entries in `schoolhub.groups` where `deleted_at IS NULL`.
   - Verify zero rows in `schoolhub.groups` with `version IS NULL` or `version < 1`.

---

## 3. Fresh Installation Path

**Classification:** `FRESH INSTALLATION REQUIRES OPERATOR RECONCILIATION — RUNNER NOT VERIFIED`  
Because the repository contains no automated migration runner configuration or Supabase CLI config, and because superseded historical migration `20261212010000_sync_version_and_tombstones.sql` sorts lexicographically before `20261214000000`, fresh installations are strictly subject to operator reconciliation. Unapplied historical migrations cannot be silently bypassed or marked applied without executing their SQL.

---

## 4. Five-Case Migration Matrix (Mandatory Baseline)

| Case | History State | Legacy Schema State | Decision / Rule | Required Action & Data Preservation Rules |
|---|---|---|---|---|
| **1** | Applied (`20261212010000`) | Legacy `sync_change_log` empty (`0` rows) | **Conditional PROCEED** | Run target migration after complete preflight. Safely drops empty legacy table/triggers/functions. |
| **2** | Applied (`20261212010000`) | Legacy `sync_change_log` non-empty (`> 0` rows) | **STOP — Preserve Data** | Migration halts with exception. **Never drop non-empty historical records.** Operator archives/renames table first. |
| **3** | Not applied | Legacy objects absent | **STOP — Operator Reconciliation** | Absence of legacy objects does NOT prove the runner will skip the historical migration. Operator reconciliation required. |
| **4** | History says applied | Expected schema objects absent | **STOP — Investigate Drift** | Schema divergence detected. Operator must investigate missing objects before proceeding. |
| **5** | Not applied | Legacy objects present | **STOP — Schema/History Reconciliation** | History and schema mismatch. Never drop or rename non-empty data as an automatic workaround. |

**Recovery Rule:** Production recovery after archive/audit/sync events have been recorded is **forward-fix only**. Destructive rollback is prohibited.

---

## 5. Fifteen-Constraint DDL Evidence Matrix

| # | Constraint | Table | Column | Actual DDL | NOT NULL | Evidence | Result |
|---|---|---|---|---|---|---|---|
| 1 | `groups_version_positive_chk` | `groups` | `version` | `version INTEGER NOT NULL DEFAULT 1` | YES | Line 141 (`ALTER TABLE groups ADD COLUMN ... version INTEGER NOT NULL`) | `VERIFIED` |
| 2 | `sync_operations_operation_id_len_chk` | `sync_operations` | `operation_id` | `operation_id VARCHAR(128) NOT NULL` | YES | Line 164 (`CREATE TABLE sync_operations ... operation_id VARCHAR(128) NOT NULL`) | `VERIFIED` |
| 3 | `sync_operations_payload_hash_len_chk` | `sync_operations` | `payload_hash` | `payload_hash VARCHAR(64) NOT NULL` | YES | Line 168 (`CREATE TABLE sync_operations ... payload_hash VARCHAR(64) NOT NULL`) | `VERIFIED` |
| 4 | `sync_operations_status_chk` | `sync_operations` | `status` | `status VARCHAR(24) NOT NULL DEFAULT 'processing'` | YES | Line 169 (`CREATE TABLE sync_operations ... status VARCHAR(24) NOT NULL`) | `VERIFIED` |
| 5 | `sync_publish_state_last_seq_chk` | `sync_publish_state` | `last_seq` | `last_seq BIGINT NOT NULL DEFAULT 0` | YES | Line 237 (`CREATE TABLE sync_publish_state ... last_seq BIGINT NOT NULL`) | `VERIFIED` |
| 6 | `sync_publish_state_min_seq_chk` | `sync_publish_state` | `min_retained_seq` | `min_retained_seq BIGINT NOT NULL DEFAULT 0` | YES | Line 238 (`CREATE TABLE sync_publish_state ... min_retained_seq BIGINT NOT NULL`) | `VERIFIED` |
| 7 | `sync_event_registry_stateful_not_ignorable_chk` | `sync_event_registry` | `allow_ignorable`, `is_state_changing` | `is_state_changing BOOLEAN NOT NULL`, `allow_ignorable BOOLEAN NOT NULL` | YES | Lines 253–254 (`CREATE TABLE sync_event_registry ... BOOLEAN NOT NULL`) | `VERIFIED` |
| 8 | `sync_change_log_publish_seq_chk` | `sync_change_log` | `publish_seq` | `publish_seq BIGINT NOT NULL UNIQUE` | YES | Line 276 (`CREATE TABLE sync_change_log ... publish_seq BIGINT NOT NULL UNIQUE`) | `VERIFIED` |
| 9 | `sync_change_log_envelope_version_chk` | `sync_change_log` | `envelope_version` | `envelope_version INTEGER NOT NULL DEFAULT 1` | YES | Line 280 (`CREATE TABLE sync_change_log ... envelope_version INTEGER NOT NULL`) | `VERIFIED` |
| 10 | `sync_change_log_schema_version_chk` | `sync_change_log` | `event_schema_version` | `event_schema_version INTEGER NOT NULL DEFAULT 1` | YES | Line 281 (`CREATE TABLE sync_change_log ... event_schema_version INTEGER NOT NULL`) | `VERIFIED` |
| 11 | `sync_change_log_entity_version_chk` | `sync_change_log` | `entity_version` | `entity_version INTEGER NOT NULL` | YES | Line 283 (`CREATE TABLE sync_change_log ... entity_version INTEGER NOT NULL`) | `VERIFIED` |
| 12 | `sync_change_log_lifecycle_not_ignorable_chk` | `sync_change_log` | `ignorable`, `event_type` | `ignorable BOOLEAN NOT NULL`, `event_type VARCHAR(32) NOT NULL` | YES | Lines 279, 282 (`CREATE TABLE sync_change_log ... NOT NULL`) | `VERIFIED` |
| 13 | `group_lifecycle_audit_action_chk` | `group_lifecycle_audit_logs` | `action` | `action VARCHAR(32) NOT NULL` | YES | Line 346 (`CREATE TABLE group_lifecycle_audit_logs ... action VARCHAR(32) NOT NULL`) | `VERIFIED` |
| 14 | `group_lifecycle_audit_source_chk` | `group_lifecycle_audit_logs` | `source` | `source VARCHAR(32) NOT NULL DEFAULT 'direct_sql'` | YES | Line 347 (`CREATE TABLE group_lifecycle_audit_logs ... source VARCHAR(32) NOT NULL`) | `VERIFIED` |
| 15 | `group_lifecycle_audit_version_progression_chk` | `group_lifecycle_audit_logs` | `previous_version`, `new_version` | `previous_version INTEGER NOT NULL`, `new_version INTEGER NOT NULL` | YES | Lines 348–349 (`CREATE TABLE group_lifecycle_audit_logs ... INTEGER NOT NULL`) | `VERIFIED` |

---

## 6. Execution Authorization Boundaries

- **Preparation Phase:** Current state. Read-only design inspection and runbook correction only. Target migration file MUST NOT be modified.
- **Execution Phase:** Strictly prohibited without separate explicit owner approval. This runbook is preparation only; it does not authorize SQL execution, migration execution, migration-history changes, or production deployment.
- **RBAC Mode:** Must remain `legacy` throughout.

---

## 7. Post-Deployment Verification (Read-Only Queries)

After a future authorized migration execution, operators must run the following read-only queries to verify success:

1. **Verify Column Presence & Defaults:**
   ```sql
   SELECT column_name, data_type, is_nullable, column_default
     FROM information_schema.columns
    WHERE table_schema = 'schoolhub' AND table_name = 'groups'
    ORDER BY ordinal_position;
   ```
2. **Verify Active Partial Unique Index:**
   ```sql
   SELECT indexname, indexdef
     FROM pg_indexes
    WHERE schemaname = 'schoolhub' AND tablename = 'groups';
   ```
3. **Verify Triggers:**
   ```sql
   SELECT tgname, tgtype FROM pg_trigger
    WHERE tgrelid = 'schoolhub.groups'::regclass AND NOT tgisinternal;
   ```
4. **Verify Outbox State Table Initialization:**
   ```sql
   SELECT stream_key, last_seq, min_retained_seq
     FROM schoolhub.sync_publish_state;
   ```
