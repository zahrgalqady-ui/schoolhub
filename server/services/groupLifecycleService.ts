import { and, eq, isNull, ne } from 'drizzle-orm';
import type { AppDatabase } from '../db.ts';
import { academicYears, groups, timetableEntries } from '../schema.ts';

export class GroupNotFoundError extends Error {
  public readonly statusCode = 404;
  constructor(message = 'Group not found') {
    super(message);
    this.name = 'GroupNotFoundError';
  }
}

export class GroupVersionConflictError extends Error {
  public readonly statusCode = 409;
  public readonly code = 'VERSION_CONFLICT';
  constructor(message = 'Group version mismatch or stale expectedVersion') {
    super(message);
    this.name = 'GroupVersionConflictError';
  }
}

export class GroupConflictError extends Error {
  public readonly statusCode = 409;
  public readonly code;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'GroupConflictError';
    this.code = code;
  }
}

export interface GroupLifecycleResult {
  ok: boolean;
  action: 'ARCHIVED' | 'RESTORED' | 'NO_OP';
  group: {
    id: string;
    name: string;
    gradeLevel: string;
    academicYearId: string | null;
    academicYear: string;
    version: number;
    deletedAt: string | null;
    createdAt: string;
    updatedAt: string;
  };
}

export async function archiveGroup(
  db: AppDatabase,
  groupId: string,
  expectedVersion: number,
): Promise<GroupLifecycleResult> {
  return db.transaction(async (tx) => {
    const [target] = await tx
      .select()
      .from(groups)
      .where(eq(groups.id, groupId))
      .for('update')
      .limit(1);

    if (!target) {
      throw new GroupNotFoundError('Group not found');
    }

    // Idempotency: if already archived, return 200 no-op without changing version or updated_at
    if (target.deletedAt !== null) {
      return {
        ok: true,
        action: 'NO_OP',
        group: {
          id: target.id,
          name: target.name,
          gradeLevel: target.gradeLevel,
          academicYearId: target.academicYearId ?? null,
          academicYear: target.academicYear,
          version: target.version,
          deletedAt: target.deletedAt.toISOString(),
          createdAt: target.createdAt.toISOString(),
          updatedAt: target.updatedAt.toISOString(),
        },
      };
    }

    // Version validation check
    if (target.version !== expectedVersion) {
      throw new GroupVersionConflictError(
        `Expected version ${expectedVersion}, but current group version is ${target.version}`,
      );
    }

    const now = new Date();
    const [updated] = await tx
      .update(groups)
      .set({
        deletedAt: now,
        // Trigger groups_before_write_fn will increment version and update updated_at atomically
      })
      .where(eq(groups.id, groupId))
      .returning();

    if (!updated) {
      throw new Error('Failed to archive group');
    }

    return {
      ok: true,
      action: 'ARCHIVED',
      group: {
        id: updated.id,
        name: updated.name,
        gradeLevel: updated.gradeLevel,
        academicYearId: updated.academicYearId ?? null,
        academicYear: updated.academicYear,
        version: updated.version,
        deletedAt: updated.deletedAt ? updated.deletedAt.toISOString() : null,
        createdAt: updated.createdAt.toISOString(),
        updatedAt: updated.updatedAt.toISOString(),
      },
    };
  });
}

export async function restoreGroup(
  db: AppDatabase,
  groupId: string,
  expectedVersion: number,
): Promise<GroupLifecycleResult> {
  return db.transaction(async (tx) => {
    const [target] = await tx
      .select()
      .from(groups)
      .where(eq(groups.id, groupId))
      .for('update')
      .limit(1);

    if (!target) {
      throw new GroupNotFoundError('Group not found');
    }

    // Idempotency: if already active, return 200 no-op without changing version or updated_at
    if (target.deletedAt === null) {
      return {
        ok: true,
        action: 'NO_OP',
        group: {
          id: target.id,
          name: target.name,
          gradeLevel: target.gradeLevel,
          academicYearId: target.academicYearId ?? null,
          academicYear: target.academicYear,
          version: target.version,
          deletedAt: null,
          createdAt: target.createdAt.toISOString(),
          updatedAt: target.updatedAt.toISOString(),
        },
      };
    }

    // Version validation check
    if (target.version !== expectedVersion) {
      throw new GroupVersionConflictError(
        `Expected version ${expectedVersion}, but current group version is ${target.version}`,
      );
    }

    // Academic Year reconciliation checks per OD-E-02
    if (!target.academicYearId) {
      throw new GroupConflictError(
        'ACADEMIC_YEAR_RECONCILIATION_REQUIRED',
        'Archived group has a null academic_year_id; manual reconciliation required before restore',
      );
    }

    const [yearRow] = await tx
      .select({ id: academicYears.id, name: academicYears.name })
      .from(academicYears)
      .where(eq(academicYears.id, target.academicYearId))
      .limit(1);

    if (!yearRow) {
      throw new GroupConflictError(
        'ACADEMIC_YEAR_NOT_FOUND',
        'The academic year referenced by this archived group no longer exists',
      );
    }

    // Active-only uniqueness check: (name, academic_year) must not collide with another active group
    const [nameConflict] = await tx
      .select({ id: groups.id })
      .from(groups)
      .where(
        and(
          eq(groups.name, target.name),
          eq(groups.academicYear, target.academicYear),
          isNull(groups.deletedAt),
          ne(groups.id, groupId),
        ),
      )
      .limit(1);

    if (nameConflict) {
      throw new GroupConflictError(
        'DUPLICATE_ACTIVE_GROUP',
        'An active group with the same name and academic year already exists',
      );
    }

    // Timetable conflict validation against active groups per OD-E-03:
    // Check if any timetable entry for this group conflicts with an active group occupying the same slot.
    const groupTimetableSlots = await tx
      .select({ day: timetableEntries.day, periodId: timetableEntries.periodId })
      .from(timetableEntries)
      .where(eq(timetableEntries.groupId, groupId));

    if (groupTimetableSlots.length > 0) {
      for (const slot of groupTimetableSlots) {
        const [slotConflict] = await tx
          .select({ id: timetableEntries.id })
          .from(timetableEntries)
          .innerJoin(groups, eq(timetableEntries.groupId, groups.id))
          .where(
            and(
              eq(timetableEntries.day, slot.day),
              eq(timetableEntries.periodId, slot.periodId),
              isNull(groups.deletedAt),
              ne(groups.id, groupId),
            ),
          )
          .limit(1);

        if (slotConflict) {
          throw new GroupConflictError(
            'TIMETABLE_SLOT_CONFLICT',
            `Restoration blocked: timetable slot conflict on ${slot.day} period ${slot.periodId} with an active group`,
          );
        }
      }
    }

    const [updated] = await tx
      .update(groups)
      .set({
        deletedAt: null,
      })
      .where(eq(groups.id, groupId))
      .returning();

    if (!updated) {
      throw new Error('Failed to restore group');
    }

    return {
      ok: true,
      action: 'RESTORED',
      group: {
        id: updated.id,
        name: updated.name,
        gradeLevel: updated.gradeLevel,
        academicYearId: updated.academicYearId ?? null,
        academicYear: updated.academicYear,
        version: updated.version,
        deletedAt: null,
        createdAt: updated.createdAt.toISOString(),
        updatedAt: updated.updatedAt.toISOString(),
      },
    };
  });
}

export async function softDeleteGroup(
  db: AppDatabase,
  groupId: string,
  expectedVersion?: number,
): Promise<GroupLifecycleResult> {
  return db.transaction(async (tx) => {
    const [target] = await tx
      .select()
      .from(groups)
      .where(eq(groups.id, groupId))
      .for('update')
      .limit(1);

    if (!target) {
      throw new GroupNotFoundError('Group not found');
    }

    if (expectedVersion !== undefined && target.version !== expectedVersion) {
      throw new GroupVersionConflictError(
        `Expected version ${expectedVersion}, but current group version is ${target.version}`,
      );
    }

    if (target.deletedAt !== null) {
      return {
        ok: true,
        action: 'NO_OP',
        group: {
          id: target.id,
          name: target.name,
          gradeLevel: target.gradeLevel,
          academicYearId: target.academicYearId ?? null,
          academicYear: target.academicYear,
          version: target.version,
          deletedAt: target.deletedAt.toISOString(),
          createdAt: target.createdAt.toISOString(),
          updatedAt: target.updatedAt.toISOString(),
        },
      };
    }

    const now = new Date();
    const [updated] = await tx
      .update(groups)
      .set({
        deletedAt: now,
      })
      .where(eq(groups.id, groupId))
      .returning();

    if (!updated) {
      throw new Error('Failed to soft delete group');
    }

    return {
      ok: true,
      action: 'ARCHIVED',
      group: {
        id: updated.id,
        name: updated.name,
        gradeLevel: updated.gradeLevel,
        academicYearId: updated.academicYearId ?? null,
        academicYear: updated.academicYear,
        version: updated.version,
        deletedAt: updated.deletedAt ? updated.deletedAt.toISOString() : null,
        createdAt: updated.createdAt.toISOString(),
        updatedAt: updated.updatedAt.toISOString(),
      },
    };
  });
}
