import Dexie, { type Table } from 'dexie';
import {
  UnsupportedEntityError,
  type BaseSyncEntity,
  type SyncConflictRecord,
  type SyncCursorRecord,
  type SyncMetaRecord,
  type SyncQueueItem,
} from '../contracts.ts';

export const DEXIE_DB_VERSION = 4;

export interface LocalAcademicYear extends BaseSyncEntity {
  name: string;
  start_date: string;
  end_date: string;
  is_current: boolean;
  week_days: string[];
}

export interface LocalGroup extends BaseSyncEntity {
  name: string;
  grade_level: string;
  academic_year_id: string;
  academic_year: string;
}

export interface LocalStudent extends BaseSyncEntity {
  user_id: string;
  group_id: string | null;
  student_code: string;
  date_of_birth: string | null;
}

export interface LocalTeacher extends BaseSyncEntity {
  user_id: string;
  employee_code: string;
  specialization: string | null;
  phone: string | null;
}

export interface LocalSubject extends BaseSyncEntity {
  name: string;
  name_ar: string | null;
  code: string;
  color: string;
}

export interface LocalRoom extends BaseSyncEntity {
  name: string;
  building: string | null;
  capacity: number;
}

export interface LocalPeriod extends BaseSyncEntity {
  order_index: number;
  label: string;
  label_ar: string | null;
  start_time: string;
  end_time: string;
  is_break: boolean;
}

export interface LocalTimetableEntry extends BaseSyncEntity {
  academic_year_id?: string | null;
  group_id?: string | null;
  subject_id?: string | null;
  teacher_id?: string | null;
  room_id?: string | null;
  period_id?: string | null;
  day_of_week?: number | string;
}

export interface LocalLesson extends BaseSyncEntity {
  timetable_entry_id?: string | null;
  group_id?: string | null;
  subject_id?: string | null;
  teacher_id?: string | null;
  lesson_date?: string;
  title?: string | null;
  notes?: string | null;
}

export interface LocalAttendance extends BaseSyncEntity {
  lesson_id?: string | null;
  student_id?: string | null;
  status?: string;
  notes?: string | null;
}

export interface LocalMessage extends BaseSyncEntity {
  sender_id?: string | null;
  recipient_id?: string | null;
  subject?: string | null;
  body?: string | null;
  read_at?: string | null;
}

export interface LocalAnnouncement extends BaseSyncEntity {
  author_id?: string | null;
  title?: string | null;
  body?: string | null;
  audience?: string | null;
}

export const NEUTRAL_DB_NAME = 'schoolhub__neutral';
export const QUEUE_SEQ_META_KEY = 'sync_queue_seq';

export function getDatabaseNameForUser(userId: string | null | undefined): string {
  const trimmed = userId?.trim();
  return trimmed ? `schoolhub_${trimmed}` : NEUTRAL_DB_NAME;
}

export class SchoolHubDexieDatabase extends Dexie {
  academic_years!: Table<LocalAcademicYear, string>;
  groups!: Table<LocalGroup, string>;
  students!: Table<LocalStudent, string>;
  teachers!: Table<LocalTeacher, string>;
  subjects!: Table<LocalSubject, string>;
  rooms!: Table<LocalRoom, string>;
  periods!: Table<LocalPeriod, string>;
  timetable_entries!: Table<LocalTimetableEntry, string>;
  lessons!: Table<LocalLesson, string>;
  attendance!: Table<LocalAttendance, string>;
  messages!: Table<LocalMessage, string>;
  announcements!: Table<LocalAnnouncement, string>;
  sync_queue!: Table<SyncQueueItem, string>;
  sync_cursors!: Table<SyncCursorRecord, string>;
  sync_conflicts!: Table<SyncConflictRecord, string>;
  sync_meta!: Table<SyncMetaRecord, string>;

  constructor(dbName: string = NEUTRAL_DB_NAME) {
    super(dbName);

    this.version(1).stores({
      academic_years: 'id, name, is_current, sync_status',
      groups: 'id, name, academic_year_id, sync_status',
      students: 'id, user_id, group_id, student_code, sync_status',
      teachers: 'id, user_id, employee_code, sync_status',
      subjects: 'id, code, sync_status',
      rooms: 'id, name, sync_status',
      periods: 'id, order_index, sync_status',
      sync_queue: 'operation_id, entity_type, entity_id, status, idempotency_key',
    });

    // Non-destructive v2 upgrade: add user-isolation indexes, sync cursors, and conflict store
    this.version(2).stores({
      academic_years: 'id, name, is_current, sync_status',
      groups: 'id, name, academic_year_id, sync_status',
      students: 'id, user_id, group_id, student_code, sync_status',
      teachers: 'id, user_id, employee_code, sync_status',
      subjects: 'id, code, sync_status',
      rooms: 'id, name, sync_status',
      periods: 'id, order_index, sync_status',
      sync_queue:
        'operation_id, entity_type, entity_id, status, idempotency_key, owner_user_id, next_retry_at',
      sync_cursors: 'key, user_id, entity_type',
      sync_conflicts: 'id, user_id, entity_type, entity_id, status',
    });

    // Non-destructive v3 upgrade:
    // - Add missing entity tables matching DEFAULT_CONFLICT_RULES (B1)
    // - Add `seq` and compound `[entity_type+entity_id]` indexes on `sync_queue` (A4, A6)
    // - Add `sync_meta` for persistent monotonic `seq` counter (A4)
    this.version(3)
      .stores({
        academic_years: 'id, name, is_current, sync_status',
        groups: 'id, name, academic_year_id, sync_status',
        students: 'id, user_id, group_id, student_code, sync_status',
        teachers: 'id, user_id, employee_code, sync_status',
        subjects: 'id, code, sync_status',
        rooms: 'id, name, sync_status',
        periods: 'id, order_index, sync_status',
        timetable_entries: 'id, academic_year_id, group_id, subject_id, teacher_id, sync_status',
        lessons: 'id, timetable_entry_id, group_id, subject_id, teacher_id, lesson_date, sync_status',
        attendance: 'id, lesson_id, student_id, status, sync_status',
        messages: 'id, sender_id, recipient_id, sync_status',
        announcements: 'id, author_id, audience, sync_status',
        sync_queue:
          'operation_id, seq, entity_type, entity_id, [entity_type+entity_id], status, idempotency_key, owner_user_id, next_retry_at',
        sync_cursors: 'key, user_id, entity_type',
        sync_conflicts: 'id, user_id, entity_type, entity_id, status',
        sync_meta: 'key',
      })
      .upgrade(async (tx) => {
        const queueTable = tx.table('sync_queue');
        const metaTable = tx.table('sync_meta');
        const items = (await queueTable.toArray()) as Array<
          Partial<SyncQueueItem> & { operation_id: string; created_at?: string }
        >;
        items.sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? ''));
        let seq = 0;
        for (const item of items) {
          seq += 1;
          await queueTable.update(item.operation_id, {
            seq: typeof item.seq === 'number' ? item.seq : seq,
            client_schema_version:
              typeof item.client_schema_version === 'number' ? item.client_schema_version : 1,
            idempotency_key: item.operation_id,
          });
        }
        const existingSeq = await metaTable.get(QUEUE_SEQ_META_KEY);
        if (!existingSeq) {
          await metaTable.put({ key: QUEUE_SEQ_META_KEY, value: seq });
        }
      });

    // Non-destructive v4 upgrade:
    // - Add compound `[entity_type+entity_id+status]` index on `sync_conflicts` for deduplication (R1)
    this.version(DEXIE_DB_VERSION).stores({
      academic_years: 'id, name, is_current, sync_status',
      groups: 'id, name, academic_year_id, sync_status',
      students: 'id, user_id, group_id, student_code, sync_status',
      teachers: 'id, user_id, employee_code, sync_status',
      subjects: 'id, code, sync_status',
      rooms: 'id, name, sync_status',
      periods: 'id, order_index, sync_status',
      timetable_entries: 'id, academic_year_id, group_id, subject_id, teacher_id, sync_status',
      lessons: 'id, timetable_entry_id, group_id, subject_id, teacher_id, lesson_date, sync_status',
      attendance: 'id, lesson_id, student_id, status, sync_status',
      messages: 'id, sender_id, recipient_id, sync_status',
      announcements: 'id, author_id, audience, sync_status',
      sync_queue:
        'operation_id, seq, entity_type, entity_id, [entity_type+entity_id], status, idempotency_key, owner_user_id, next_retry_at',
      sync_cursors: 'key, user_id, entity_type',
      sync_conflicts:
        'id, user_id, entity_type, entity_id, status, [entity_type+entity_id+status]',
      sync_meta: 'key',
    });
  }
}

export type SyncTableName =
  | 'academic_years'
  | 'groups'
  | 'students'
  | 'teachers'
  | 'subjects'
  | 'rooms'
  | 'periods'
  | 'timetable_entries'
  | 'lessons'
  | 'attendance'
  | 'messages'
  | 'announcements';

export const ENTITY_TABLE_MAP: Record<string, SyncTableName> = {
  academic_year: 'academic_years',
  group: 'groups',
  student: 'students',
  teacher: 'teachers',
  subject: 'subjects',
  room: 'rooms',
  period: 'periods',
  timetable_entry: 'timetable_entries',
  lesson: 'lessons',
  attendance: 'attendance',
  message: 'messages',
  announcement: 'announcements',
};

export function assertSupportedEntityType(entityType: string): SyncTableName {
  const tableName = ENTITY_TABLE_MAP[entityType];
  if (!tableName) {
    throw new UnsupportedEntityError(entityType);
  }
  return tableName;
}

/**
 * Allocates the next monotonic sequence number inside an active rw transaction
 * that includes `db.sync_meta`.
 */
export async function allocateNextQueueSeq(db: SchoolHubDexieDatabase): Promise<number> {
  const current = await db.sync_meta.get(QUEUE_SEQ_META_KEY);
  const prevValue = typeof current?.value === 'number' ? current.value : 0;
  const nextValue = prevValue + 1;
  await db.sync_meta.put({ key: QUEUE_SEQ_META_KEY, value: nextValue });
  return nextValue;
}

const dbRegistry = new Map<string, SchoolHubDexieDatabase>();
let activeUserIdForDb: string | null = null;

function getOrCreateDb(dbName: string): SchoolHubDexieDatabase {
  let db = dbRegistry.get(dbName);
  if (!db) {
    db = new SchoolHubDexieDatabase(dbName);
    dbRegistry.set(dbName, db);
  }
  return db;
}

export const dbInstance: SchoolHubDexieDatabase = getOrCreateDb(NEUTRAL_DB_NAME);

export function getDbForUser(userId: string | null | undefined): SchoolHubDexieDatabase {
  return getOrCreateDb(getDatabaseNameForUser(userId));
}

export function setActiveDbUser(userId: string | null): SchoolHubDexieDatabase {
  activeUserIdForDb = userId?.trim() || null;
  return getDbForUser(activeUserIdForDb);
}

export function getActiveDb(): SchoolHubDexieDatabase {
  return getDbForUser(activeUserIdForDb);
}

export async function closeDbForUser(userId: string): Promise<void> {
  const dbName = getDatabaseNameForUser(userId);
  const existing = dbRegistry.get(dbName);
  if (existing) {
    existing.close();
    dbRegistry.delete(dbName);
  }
}

export async function deleteDbForUser(userId: string): Promise<void> {
  const dbName = getDatabaseNameForUser(userId);
  const existing = dbRegistry.get(dbName);
  if (existing) {
    existing.close();
    dbRegistry.delete(dbName);
  }
  await Dexie.delete(dbName);
}

export async function deleteAllTrackedDbs(): Promise<void> {
  const entries = Array.from(dbRegistry.entries());
  dbRegistry.clear();
  activeUserIdForDb = null;
  for (const [name, db] of entries) {
    db.close();
    await Dexie.delete(name);
  }
  const freshNeutral = getOrCreateDb(NEUTRAL_DB_NAME);
  await freshNeutral.open();
}
