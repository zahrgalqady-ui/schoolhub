import bcrypt from 'bcrypt';
import { desc, eq, inArray, or } from 'drizzle-orm';
import { Router } from 'express';
import {
  bulkImportStudentsSchema,
  idParamSchema,
  type BackgroundJobDto,
  type BulkImportJobResult,
  type BulkImportStudentRow,
  type JobStatus,
} from '../../shared/schemas.ts';
import { ensureBaseRoles, getDb } from '../db.ts';
import { usersWithoutForcePasswordChange } from '../lib/userSchemaCompat.ts';
import { requireAuth, requireRole } from '../middleware/auth.ts';
import { validateRequest } from '../middleware/validate.ts';
import { backgroundJobs, groups, roles, students, users } from '../schema.ts';
import {
  assertAccountCreationAllowed,
  loadEffectiveAccountSettings,
} from '../services/accountSettings.service.ts';

export const jobsRouter = Router();

jobsRouter.use(requireAuth, requireRole('admin'));

function toJobDto(row: typeof backgroundJobs.$inferSelect): BackgroundJobDto {
  return {
    id: row.id,
    type: row.type,
    status: row.status as JobStatus,
    totalItems: row.totalItems,
    processedItems: row.processedItems,
    result: (row.result as BulkImportJobResult | null) ?? null,
    error: row.error,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function processBulkStudentImportJob(
  jobId: string,
  studentRoleId: string,
  rows: BulkImportStudentRow[],
): Promise<void> {
  const db = getDb();
  try {
    const usernames = rows.map((r) => r.username.toLowerCase());
    const emails = rows.map((r) => r.email.toLowerCase());
    const codes = rows.map((r) => r.studentCode);

    const [existingUsers, existingStudents] = await Promise.all([
      db
        .select({ username: users.username, email: users.email })
        .from(users)
        .where(or(inArray(users.username, usernames), inArray(users.email, emails))),
      db
        .select({ studentCode: students.studentCode })
        .from(students)
        .where(inArray(students.studentCode, codes)),
    ]);

    const takenUsernames = new Set(existingUsers.map((u) => u.username.toLowerCase()));
    const takenEmails = new Set(existingUsers.map((u) => u.email.toLowerCase()));
    const takenCodes = new Set(existingStudents.map((s) => s.studentCode));

    const errors: string[] = [];
    const validRows: Array<BulkImportStudentRow & { passwordHash: string }> = [];

    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      const normUser = row.username.toLowerCase();
      const normEmail = row.email.toLowerCase();

      if (takenUsernames.has(normUser)) {
        errors.push(`Row ${i + 1}: username "${row.username}" already exists`);
        continue;
      }
      if (takenEmails.has(normEmail)) {
        errors.push(`Row ${i + 1}: email "${row.email}" already exists`);
        continue;
      }
      if (takenCodes.has(row.studentCode)) {
        errors.push(`Row ${i + 1}: student code "${row.studentCode}" already exists`);
        continue;
      }

      takenUsernames.add(normUser);
      takenEmails.add(normEmail);
      takenCodes.add(row.studentCode);

      const passwordHash = await bcrypt.hash(row.password, 10);
      validRows.push({
        ...row,
        username: normUser,
        email: normEmail,
        passwordHash,
      });
    }

    if (validRows.length > 0) {
      await db.transaction(async (tx) => {
        const CHUNK_SIZE = 500;
        for (let i = 0; i < validRows.length; i += CHUNK_SIZE) {
          const chunk = validRows.slice(i, i + CHUNK_SIZE);
          const insertedUsers = await tx
            .insert(usersWithoutForcePasswordChange)
            .values(
              chunk.map((item) => ({
                roleId: studentRoleId,
                username: item.username,
                email: item.email,
                fullName: item.fullName,
                passwordHash: item.passwordHash,
                preferredLang: item.preferredLang,
                isActive: true,
              })),
            )
            .returning({
              id: usersWithoutForcePasswordChange.id,
              username: usersWithoutForcePasswordChange.username,
            });

          const userIdByUsername = new Map(insertedUsers.map((u) => [u.username, u.id]));

          await tx.insert(students).values(
            chunk.map((item) => ({
              userId: userIdByUsername.get(item.username)!,
              groupId: item.groupId ?? null,
              studentCode: item.studentCode,
              dateOfBirth: item.dateOfBirth || null,
            })),
          );
        }
      });
    }

    const result: BulkImportJobResult = {
      createdCount: validRows.length,
      skippedCount: rows.length - validRows.length,
      errors: errors.slice(0, 25),
    };

    await db
      .update(backgroundJobs)
      .set({
        status: 'completed',
        processedItems: rows.length,
        result,
        updatedAt: new Date(),
      })
      .where(eq(backgroundJobs.id, jobId));
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Bulk import failed';
    await db
      .update(backgroundJobs)
      .set({
        status: 'failed',
        error: message.slice(0, 500),
        updatedAt: new Date(),
      })
      .where(eq(backgroundJobs.id, jobId));
  }
}

jobsRouter.get('/', async (_req, res, next) => {
  try {
    const db = getDb();
    const rows = await db
      .select()
      .from(backgroundJobs)
      .orderBy(desc(backgroundJobs.createdAt))
      .limit(20);

    res.json({ items: rows.map(toJobDto) });
  } catch (error) {
    next(error);
  }
});

jobsRouter.get(
  '/:id',
  validateRequest({ params: idParamSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const { id } = idParamSchema.parse(req.params);

      const [row] = await db
        .select()
        .from(backgroundJobs)
        .where(eq(backgroundJobs.id, id))
        .limit(1);

      if (!row) {
        res.status(404).json({ error: 'Background job not found' });
        return;
      }

      res.json({ job: toJobDto(row) });
    } catch (error) {
      next(error);
    }
  },
);

jobsRouter.post(
  '/bulk-students',
  (req, res, next) => {
    const rawStudents =
      typeof req.body === 'object' &&
      req.body !== null &&
      Array.isArray((req.body as { students?: unknown[] }).students)
        ? (req.body as { students: unknown[] }).students
        : [];
    res.locals.studentLangProvided = rawStudents.map(
      (item) =>
        typeof item === 'object' &&
        item !== null &&
        (item as { preferredLang?: unknown }).preferredLang !== undefined,
    );
    next();
  },
  validateRequest({ body: bulkImportStudentsSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const authUser = req.authUser!;
      const input = bulkImportStudentsSchema.parse(req.body);
      const settings = await loadEffectiveAccountSettings(db);
      const creationGate = assertAccountCreationAllowed(settings, 'student');
      if (!creationGate.allowed) {
        res.status(creationGate.status).json({
          error: creationGate.error,
          code: creationGate.code,
        });
        return;
      }

      const langProvidedFlags = Array.isArray(res.locals.studentLangProvided)
        ? (res.locals.studentLangProvided as boolean[])
        : [];
      const normalizedStudents = input.students.map((student, idx) => ({
        ...student,
        preferredLang: langProvidedFlags[idx]
          ? student.preferredLang
          : settings.defaultPreferredLang,
      }));

      await ensureBaseRoles();
      const [studentRole] = await db
        .select({ id: roles.id })
        .from(roles)
        .where(eq(roles.name, 'student'))
        .limit(1);

      if (!studentRole) {
        res.status(500).json({ error: 'Student role is missing' });
        return;
      }

      const distinctGroupIds = Array.from(
        new Set(normalizedStudents.map((s) => s.groupId).filter((id): id is string => Boolean(id))),
      );
      if (distinctGroupIds.length > 0) {
        const validGroups = await db
          .select({ id: groups.id })
          .from(groups)
          .where(inArray(groups.id, distinctGroupIds));
        if (validGroups.length !== distinctGroupIds.length) {
          res.status(400).json({ error: 'One or more target student groups do not exist' });
          return;
        }
      }

      const [jobRow] = await db
        .insert(backgroundJobs)
        .values({
          type: 'bulk_student_import',
          status: 'processing',
          totalItems: normalizedStudents.length,
          processedItems: 0,
          createdBy: authUser.id,
        })
        .returning();

      setImmediate(() => {
        void processBulkStudentImportJob(jobRow.id, studentRole.id, normalizedStudents);
      });

      res.status(202).json({
        jobId: jobRow.id,
        job: toJobDto(jobRow),
      });
    } catch (error) {
      next(error);
    }
  },
);
