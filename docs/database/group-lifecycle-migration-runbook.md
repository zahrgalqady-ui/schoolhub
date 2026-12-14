# SchoolHub — Group Lifecycle, Archive & Outbox Migration Runbook
**Phase:** R3.2.3-E3-P-I  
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

## 3. Fresh Installation Path (Outcome B: Requires Operator Reconciliation)

**Classification:** `FRESH INSTALLATION REQUIRES OPERATOR RECONCILIATION`  
Because the repository contains no automated migration runner configuration or Supabase CLI config, and because superseded historical migration `20261212010000_sync_version_and_tombstones.sql` sorts lexicographically before `20261214000000`, a fresh installation requires explicit operator reconciliation of migration history:

1. **Step 1:** Apply base schema `supabase/schema.sql` (`schoolhub.users`, `schoolhub.groups`, etc.).
2. **Step 2:** Apply `supabase/migrations/20261212000000_create_sync_operations.sql` (creates `schoolhub.sync_operations`).
3. **Step 3 (Operator History Reconciliation):** Reconcile migration history according to the deployed Supabase CLI version's supported procedure so `20261212010000` is marked skipped or replaced before applying `20261214000000`. (Alternatively, execute `20261214000000` directly via SQL).
4. **Step 4:** Apply `supabase/migrations/20261214000000_group_lifecycle_archive_and_outbox.sql`. This runs atomically in a single `BEGIN; ... COMMIT;` transaction, verifies all prerequisites and catalog constraints, installs Gate E2 outbox/audit structures, transfers function ownership securely with version-aware ownership checks and temporary schema `CREATE` bounds, and executes Section 10 drift validation.

---

## 4. Existing Environment Upgrade Cases (Five-Case Migration Matrix)

| Case | History State | Legacy Schema State | PROCEED / STOP | Required Action & Data Preservation Rules |
|---|---|---|---|---|
| **1** | Historical migration recorded as applied | Legacy `sync_change_log` exists and is empty (`0` rows) | **PROCEED** | Run target migration. It safely drops the empty legacy table/triggers/functions and installs Gate E2 structures. |
| **2** | Historical migration recorded as applied | Legacy `sync_change_log` contains rows (`> 0` rows) | **STOP (Abort)** | Migration halts with exception. **Never drop non-empty historical records.** Operator must manually archive/rename legacy table before rerun. |
| **3** | Historical migration not recorded as applied | Legacy objects absent | **PROCEED** | Apply `20261212000000` (if absent) and `20261214000000`. Do not assume runner ordering skips historical file. |
| **4** | History records target/old migration as applied | Expected schema objects are absent | **STOP (Abort)** | Schema drift/divergence detected. Operator must investigate missing objects before proceeding. |
| **5** | Historical migration not recorded as applied | Legacy objects present | **PROCEED only if empty (`0` rows); STOP if non-empty (`> 0` rows)** | If empty, migration cleans up legacy objects. If non-empty, stop to preserve data. |

**Recovery Rule:** Production recovery after archive/audit/sync events have been recorded is **forward-fix only**. Destructive rollback is prohibited.

---

## 5. Complete 15 CHECK Constraint NULL-Safety Matrix

*Note on PostgreSQL Semantics:* PostgreSQL CHECK constraints reject a row only when the expression evaluates to `FALSE`. They accept both `TRUE` and `NULL` (`UNKNOWN`). To ensure complete NULL safety, all constrained columns in this migration are explicitly declared `NOT NULL`, guaranteeing that database-level nullability enforcement prevents NULL before CHECK evaluation.

| # | Constraint Name | Table | Column(s) | NOT NULL Evidence | Expression | TRUE/FALSE/UNKNOWN Analysis | NULL-Safe? | Classification |
|---|---|---|---|---|---|---|---|---|
| 1 | `groups_version_positive_chk` | `groups` | `version` | `version INTEGER NOT NULL DEFAULT 1` | `version >= 1` | Rejects `< 1`; accepts `>= 1`; column NOT NULL forbids NULL | Yes | `NULL-SAFE — NOT NULL ENFORCED` |
| 2 | `sync_operations_operation_id_len_chk` | `sync_operations` | `operation_id` | `operation_id VARCHAR(128) NOT NULL` | `char_length(operation_id) BETWEEN 1 AND 128` | Rejects invalid lengths; accepts valid; column NOT NULL forbids NULL | Yes | `NULL-SAFE — NOT NULL ENFORCED` |
| 3 | `sync_operations_payload_hash_len_chk` | `sync_operations` | `payload_hash` | `payload_hash VARCHAR(64) NOT NULL` | `char_length(payload_hash) = 64` | Rejects non-64 hashes; accepts 64-char hashes; column NOT NULL forbids NULL | Yes | `NULL-SAFE — NOT NULL ENFORCED` |
| 4 | `sync_operations_status_chk` | `sync_operations` | `status` | `status VARCHAR(24) NOT NULL` | `status IN (...)` | Rejects invalid statuses; accepts valid; column NOT NULL forbids NULL | Yes | `NULL-SAFE — NOT NULL ENFORCED` |
| 5 | `sync_publish_state_last_seq_chk` | `sync_publish_state` | `last_seq` | `last_seq BIGINT NOT NULL` | `last_seq >= 0` | Rejects negative sequences; accepts `>= 0`; column NOT NULL forbids NULL | Yes | `NULL-SAFE — NOT NULL ENFORCED` |
| 6 | `sync_publish_state_min_seq_chk` | `sync_publish_state` | `min_retained_seq` | `min_retained_seq BIGINT NOT NULL` | `min_retained_seq >= 0` | Rejects negative sequences; accepts `>= 0`; column NOT NULL forbids NULL | Yes | `NULL-SAFE — NOT NULL ENFORCED` |
| 7 | `sync_event_registry_stateful_not_ignorable_chk` | `sync_event_registry` | `allow_ignorable`, `is_state_changing` | `allow_ignorable BOOLEAN NOT NULL`, `is_state_changing BOOLEAN NOT NULL` | `NOT (allow_ignorable AND is_state_changing)` | Rejects state-changing ignorable events; columns NOT NULL forbid NULL | Yes | `NULL-SAFE — NOT NULL ENFORCED` |
| 8 | `sync_change_log_publish_seq_chk` | `sync_change_log` | `publish_seq` | `publish_seq BIGINT NOT NULL UNIQUE` | `publish_seq >= 1` | Rejects `< 1`; accepts `>= 1`; column NOT NULL forbids NULL | Yes | `NULL-SAFE — NOT NULL ENFORCED` |
| 9 | `sync_change_log_envelope_version_chk` | `sync_change_log` | `envelope_version` | `envelope_version INTEGER NOT NULL` | `envelope_version >= 1` | Rejects `< 1`; accepts `>= 1`; column NOT NULL forbids NULL | Yes | `NULL-SAFE — NOT NULL ENFORCED` |
| 10 | `sync_change_log_schema_version_chk` | `sync_change_log` | `event_schema_version` | `event_schema_version INTEGER NOT NULL` | `event_schema_version >= 1` | Rejects `< 1`; accepts `>= 1`; column NOT NULL forbids NULL | Yes | `NULL-SAFE — NOT NULL ENFORCED` |
| 11 | `sync_change_log_entity_version_chk` | `sync_change_log` | `entity_version` | `entity_version INTEGER NOT NULL` | `entity_version >= 1` | Rejects `< 1`; accepts `>= 1`; column NOT NULL forbids NULL | Yes | `NULL-SAFE — NOT NULL ENFORCED` |
| 12 | `sync_change_log_lifecycle_not_ignorable_chk` | `sync_change_log` | `ignorable`, `event_type` | `ignorable BOOLEAN NOT NULL`, `event_type VARCHAR(32) NOT NULL` | `NOT (ignorable AND event_type IN (...))` | Rejects ignorable lifecycle events; columns NOT NULL forbid NULL | Yes | `NULL-SAFE — NOT NULL ENFORCED` |
| 13 | `group_lifecycle_audit_action_chk` | `group_lifecycle_audit_logs` | `action` | `action VARCHAR(32) NOT NULL` | `action IN ('GROUP_ARCHIVED', 'GROUP_RESTORED')` | Rejects invalid actions; accepts valid; column NOT NULL forbids NULL | Yes | `NULL-SAFE — NOT NULL ENFORCED` |
| 14 | `group_lifecycle_audit_source_chk` | `group_lifecycle_audit_logs` | `source` | `source VARCHAR(32) NOT NULL` | `source IN ('api', 'legacy_delete', 'direct_sql')` | Rejects invalid sources; accepts valid; column NOT NULL forbids NULL | Yes | `NULL-SAFE — NOT NULL ENFORCED` |
| 15 | `group_lifecycle_audit_version_progression_chk` | `group_lifecycle_audit_logs` | `previous_version`, `new_version` | `previous_version INTEGER NOT NULL`, `new_version INTEGER NOT NULL` | `previous_version >= 1 AND new_version = previous_version + 1` | Rejects invalid progression; columns NOT NULL forbid NULL | Yes | `NULL-SAFE — NOT NULL ENFORCED` |

---

## 6. Execution Authorization Boundaries

- **Preparation Phase:** Current state. Read-only design inspection and migration file correction only.
- **Execution Phase:** Strictly prohibited without separate explicit owner approval.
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
