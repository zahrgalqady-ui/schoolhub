import crypto from 'node:crypto';
import bcrypt from 'bcrypt';
import { and, desc, eq, ilike, or, sql } from 'drizzle-orm';
import { Router, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import {
  APPLICATION_STATUSES,
  applicationStatusLookupQuerySchema,
  enrollApplicationSchema,
  idParamSchema,
  listApplicationsQuerySchema,
  submitApplicationSchema,
  updateApplicationStatusSchema,
  type ApplicationGender,
  type ApplicationsListResponseDto,
  type ApplicationStatus,
  type PublicApplicationStatusDto,
  type StudentApplicationDto,
} from '../../shared/schemas.ts';
import { ensureBaseRoles, getDb } from '../db.ts';
import { getPgErrorCode } from '../lib/pgErrors.ts';
import { usersWithoutForcePasswordChange } from '../lib/userSchemaCompat.ts';
import { requireAuth, requireRole } from '../middleware/auth.ts';
import { validateRequest } from '../middleware/validate.ts';
import {
  groups,
  notifications,
  roles,
  studentApplications,
  students,
  users,
} from '../schema.ts';
import {
  assertAccountCreationAllowed,
  loadEffectiveAccountSettings,
} from '../services/accountSettings.service.ts';

export const admissionsRouter = Router();

const applyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many admission requests. Please try again later.' },
});

const statusLookupLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many status lookup requests. Please try again later.' },
});

function generateReferenceCode(): string {
  const year = new Date().getFullYear();
  const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `ADM-${year}-${suffix}`;
}

function handleMissingTableError(error: unknown, res: Response): boolean {
  if (getPgErrorCode(error) === '42P01') {
    res.status(503).json({
      error:
        'Admissions table is not initialized yet. Please apply migration supabase/migrations/20261219020000_student_applications.sql.',
      code: 'ADMISSIONS_TABLE_MISSING',
    });
    return true;
  }
  return false;
}

function toApplicationDto(row: typeof studentApplications.$inferSelect): StudentApplicationDto {
  return {
    id: row.id,
    referenceCode: row.referenceCode,
    studentFullName: row.studentFullName,
    dateOfBirth: row.dateOfBirth,
    gender: (row.gender as ApplicationGender | null) ?? null,
    requestedGrade: row.requestedGrade,
    previousSchool: row.previousSchool,
    guardianName: row.guardianName,
    guardianPhone: row.guardianPhone,
    guardianEmail: row.guardianEmail,
    address: row.address,
    notes: row.notes,
    status: row.status as ApplicationStatus,
    reviewNotes: row.reviewNotes,
    reviewedBy: row.reviewedBy,
    reviewedAt: row.reviewedAt ? row.reviewedAt.toISOString() : null,
    enrolledStudentId: row.enrolledStudentId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function normalizePhone(raw: string): string {
  return raw.replace(/[\s()-]+/g, '').trim();
}

// 1. Public: submit a new student admission application
admissionsRouter.post(
  '/apply',
  applyLimiter,
  validateRequest({ body: submitApplicationSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const input = submitApplicationSchema.parse(req.body);
      const normalizedPhone = normalizePhone(input.guardianPhone);
      const normalizedEmail = input.guardianEmail.toLowerCase();

      let created: typeof studentApplications.$inferSelect | null = null;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const referenceCode = generateReferenceCode();
        try {
          const [inserted] = await db
            .insert(studentApplications)
            .values({
              referenceCode,
              studentFullName: input.studentFullName,
              dateOfBirth: input.dateOfBirth || null,
              gender: input.gender || null,
              requestedGrade: input.requestedGrade,
              previousSchool: input.previousSchool || null,
              guardianName: input.guardianName,
              guardianPhone: normalizedPhone,
              guardianEmail: normalizedEmail,
              address: input.address || null,
              notes: input.notes || null,
              status: 'pending',
            })
            .returning();
          created = inserted ?? null;
          break;
        } catch (insertError) {
          if (getPgErrorCode(insertError) === '23505' && attempt < 2) {
            continue;
          }
          throw insertError;
        }
      }

      if (!created) {
        res.status(500).json({ error: 'Could not generate a unique reference code.' });
        return;
      }

      // Best-effort notification to active administrators
      try {
        const adminRows = await db
          .select({ id: users.id })
          .from(users)
          .innerJoin(roles, eq(users.roleId, roles.id))
          .where(and(eq(roles.name, 'admin'), eq(users.isActive, true)));

        if (adminRows.length > 0) {
          await db.insert(notifications).values(
            adminRows.map((admin) => ({
              userId: admin.id,
              type: 'announcement' as const,
              title: `New Admission Application (${created!.referenceCode})`,
              body: `${created!.studentFullName} — ${created!.requestedGrade}`,
              link: '/admissions',
              isRead: false,
            })),
          );
        }
      } catch (notifyError) {
        console.warn('[ADMISSIONS] admin notification failed:', notifyError);
      }

      res.status(201).json({
        ok: true,
        application: {
          referenceCode: created.referenceCode,
          studentFullName: created.studentFullName,
          requestedGrade: created.requestedGrade,
          status: created.status as ApplicationStatus,
          reviewNotes: created.reviewNotes,
          createdAt: created.createdAt.toISOString(),
          updatedAt: created.updatedAt.toISOString(),
        } satisfies PublicApplicationStatusDto,
      });
    } catch (error) {
      if (handleMissingTableError(error, res)) return;
      next(error);
    }
  },
);

// 2. Public: check application status by reference code and guardian phone
admissionsRouter.get(
  '/status',
  statusLookupLimiter,
  validateRequest({ query: applicationStatusLookupQuerySchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const query = applicationStatusLookupQuerySchema.parse(req.query);
      const code = query.code.trim().toUpperCase();
      const phone = normalizePhone(query.phone);

      const [row] = await db
        .select({
          referenceCode: studentApplications.referenceCode,
          studentFullName: studentApplications.studentFullName,
          requestedGrade: studentApplications.requestedGrade,
          guardianPhone: studentApplications.guardianPhone,
          status: studentApplications.status,
          reviewNotes: studentApplications.reviewNotes,
          createdAt: studentApplications.createdAt,
          updatedAt: studentApplications.updatedAt,
        })
        .from(studentApplications)
        .where(eq(studentApplications.referenceCode, code))
        .limit(1);

      if (!row || normalizePhone(row.guardianPhone) !== phone) {
        res.status(404).json({
          error: 'No matching application found for this reference code and phone number.',
        });
        return;
      }

      res.json({
        application: {
          referenceCode: row.referenceCode,
          studentFullName: row.studentFullName,
          requestedGrade: row.requestedGrade,
          status: row.status as ApplicationStatus,
          reviewNotes: row.reviewNotes,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        } satisfies PublicApplicationStatusDto,
      });
    } catch (error) {
      if (handleMissingTableError(error, res)) return;
      next(error);
    }
  },
);

// 3. Admin: list all admission applications with counts and filters
admissionsRouter.get(
  '/',
  requireAuth,
  requireRole('admin'),
  validateRequest({ query: listApplicationsQuerySchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const query = listApplicationsQuerySchema.parse(req.query);

      const conditions = [];
      if (query.status) {
        conditions.push(eq(studentApplications.status, query.status));
      }
      if (query.search) {
        const pattern = `%${query.search}%`;
        conditions.push(
          or(
            ilike(studentApplications.referenceCode, pattern),
            ilike(studentApplications.studentFullName, pattern),
            ilike(studentApplications.guardianName, pattern),
            ilike(studentApplications.guardianPhone, pattern),
            ilike(studentApplications.guardianEmail, pattern),
          ),
        );
      }

      const [rows, countRows] = await Promise.all([
        db
          .select()
          .from(studentApplications)
          .where(conditions.length > 0 ? and(...conditions) : undefined)
          .orderBy(desc(studentApplications.createdAt))
          .limit(200),
        db
          .select({
            status: studentApplications.status,
            cnt: sql<number>`count(*)::int`,
          })
          .from(studentApplications)
          .groupBy(studentApplications.status),
      ]);

      const counts: Record<ApplicationStatus, number> = {
        pending: 0,
        under_review: 0,
        approved: 0,
        rejected: 0,
        enrolled: 0,
      };
      for (const row of countRows) {
        if ((APPLICATION_STATUSES as readonly string[]).includes(row.status)) {
          counts[row.status as ApplicationStatus] = Number(row.cnt ?? 0);
        }
      }

      res.json({
        items: rows.map(toApplicationDto),
        counts,
      } satisfies ApplicationsListResponseDto);
    } catch (error) {
      if (handleMissingTableError(error, res)) return;
      next(error);
    }
  },
);

// 4. Admin: update application review status & notes
admissionsRouter.patch(
  '/:id',
  requireAuth,
  requireRole('admin'),
  validateRequest({ params: idParamSchema, body: updateApplicationStatusSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const { id } = idParamSchema.parse(req.params);
      const input = updateApplicationStatusSchema.parse(req.body);

      const [existing] = await db
        .select({ id: studentApplications.id, status: studentApplications.status })
        .from(studentApplications)
        .where(eq(studentApplications.id, id))
        .limit(1);

      if (!existing) {
        res.status(404).json({ error: 'Application not found.' });
        return;
      }

      if (existing.status === 'enrolled') {
        res.status(400).json({ error: 'Enrolled applications cannot change status.' });
        return;
      }

      const [updated] = await db
        .update(studentApplications)
        .set({
          status: input.status,
          reviewNotes: input.reviewNotes ? input.reviewNotes.trim() : null,
          reviewedBy: req.authUser!.id,
          reviewedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(studentApplications.id, id))
        .returning();

      res.json({ application: toApplicationDto(updated) });
    } catch (error) {
      if (handleMissingTableError(error, res)) return;
      next(error);
    }
  },
);

// 5. Admin: convert an admission application into an active student account
admissionsRouter.post(
  '/:id/enroll',
  requireAuth,
  requireRole('admin'),
  validateRequest({ params: idParamSchema, body: enrollApplicationSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const { id } = idParamSchema.parse(req.params);
      const input = enrollApplicationSchema.parse(req.body);

      const settings = await loadEffectiveAccountSettings(db);
      const gate = assertAccountCreationAllowed(settings, 'student');
      if (!gate.allowed) {
        res.status(gate.status).json({ error: gate.error, code: gate.code });
        return;
      }

      await ensureBaseRoles();
      const [studentRole] = await db
        .select({ id: roles.id })
        .from(roles)
        .where(eq(roles.name, 'student'))
        .limit(1);

      if (!studentRole) {
        res.status(500).json({ error: 'Student role is missing.' });
        return;
      }

      const [application] = await db
        .select()
        .from(studentApplications)
        .where(eq(studentApplications.id, id))
        .limit(1);

      if (!application) {
        res.status(404).json({ error: 'Application not found.' });
        return;
      }
      if (application.status === 'enrolled') {
        res.status(409).json({ error: 'Application has already been enrolled.' });
        return;
      }
      if (application.status === 'rejected') {
        res.status(400).json({ error: 'Rejected applications must be reopened before enrolling.' });
        return;
      }

      const targetGroupId = input.groupId || null;
      if (targetGroupId) {
        const [groupExists] = await db
          .select({ id: groups.id })
          .from(groups)
          .where(eq(groups.id, targetGroupId))
          .limit(1);
        if (!groupExists) {
          res.status(400).json({ error: 'Selected student group does not exist.' });
          return;
        }
      }

      const normalizedUsername = input.username.toLowerCase();
      const normalizedEmail = input.email.toLowerCase();
      const passwordHash = await bcrypt.hash(input.password, 12);

      const result = await db.transaction(async (tx) => {
        const [createdUser] = await tx
          .insert(usersWithoutForcePasswordChange)
          .values({
            roleId: studentRole.id,
            username: normalizedUsername,
            email: normalizedEmail,
            passwordHash,
            fullName: application.studentFullName,
            preferredLang: input.preferredLang,
            isActive: true,
          })
          .returning({ id: usersWithoutForcePasswordChange.id });

        const [createdStudent] = await tx
          .insert(students)
          .values({
            userId: createdUser.id,
            groupId: targetGroupId,
            studentCode: input.studentCode,
            dateOfBirth: application.dateOfBirth || null,
          })
          .returning({ id: students.id });

        const [updatedApp] = await tx
          .update(studentApplications)
          .set({
            status: 'enrolled',
            enrolledStudentId: createdStudent.id,
            reviewNotes:
              input.reviewNotes !== undefined
                ? input.reviewNotes
                  ? input.reviewNotes.trim()
                  : null
                : application.reviewNotes,
            reviewedBy: req.authUser!.id,
            reviewedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(studentApplications.id, application.id))
          .returning();

        return { createdUserId: createdUser.id, createdStudentId: createdStudent.id, updatedApp };
      });

      res.status(201).json({
        ok: true,
        userId: result.createdUserId,
        studentId: result.createdStudentId,
        application: toApplicationDto(result.updatedApp),
      });
    } catch (error) {
      if (handleMissingTableError(error, res)) return;
      if (getPgErrorCode(error) === '23505') {
        res.status(409).json({
          error: 'Username, email, or student code is already in use.',
        });
        return;
      }
      next(error);
    }
  },
);
