import bcrypt from 'bcrypt';
import { asc, count, eq, inArray, sql } from 'drizzle-orm';
import { Router } from 'express';
import {
  assignTeacherSubjectsSchema,
  createTeacherSchema,
  idParamSchema,
  paginationQuerySchema,
  updateTeacherSchema,
  type TeacherDto,
  type TeacherSubjectSummary,
} from '../../shared/schemas.ts';
import { ensureBaseRoles, getDb } from '../db.ts';
import { getPgErrorCode } from '../lib/pgErrors.ts';
import { usersWithoutForcePasswordChange } from '../lib/userSchemaCompat.ts';
import { requireAuth, requireRole } from '../middleware/auth.ts';
import { requirePermission } from '../middleware/rbac.ts';
import { validateRequest } from '../middleware/validate.ts';
import { roles, subjects, teachers, teacherSubjects, users } from '../schema.ts';
import {
  assertAccountCreationAllowed,
  loadEffectiveAccountSettings,
} from '../services/accountSettings.service.ts';

interface LimitedTeacherDto {
  id: string;
  fullName: string;
  specialization: string | null;
  subjects: TeacherSubjectSummary[];
}

export const teachersRouter = Router();

teachersRouter.use(requireAuth);

async function loadTeacherSubjectsMap(
  teacherIds: string[],
): Promise<Map<string, TeacherSubjectSummary[]>> {
  const result = new Map<string, TeacherSubjectSummary[]>();
  if (teacherIds.length === 0) {
    return result;
  }

  const db = getDb();
  const rows = await db
    .select({
      teacherId: teacherSubjects.teacherId,
      id: subjects.id,
      name: subjects.name,
      nameAr: subjects.nameAr,
      code: subjects.code,
      color: subjects.color,
    })
    .from(teacherSubjects)
    .innerJoin(subjects, eq(teacherSubjects.subjectId, subjects.id))
    .where(inArray(teacherSubjects.teacherId, teacherIds))
    .orderBy(asc(subjects.name));

  for (const row of rows) {
    const existing = result.get(row.teacherId) ?? [];
    existing.push({
      id: row.id,
      name: row.name,
      nameAr: row.nameAr,
      code: row.code,
      color: row.color,
    });
    result.set(row.teacherId, existing);
  }

  return result;
}

teachersRouter.get(
  '/',
  requirePermission('teachers.read', { legacyRoles: ['admin', 'teacher', 'student', 'parent'] }),
  validateRequest({ query: paginationQuerySchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const authUser = req.authUser!;
      const parsed = paginationQuerySchema.parse(req.query);

      const subjectsJsonSql = sql<TeacherSubjectSummary[]>`coalesce((
        SELECT json_agg(
          json_build_object(
            'id', s.id,
            'name', s.name,
            'nameAr', s.name_ar,
            'code', s.code,
            'color', s.color
          )
          ORDER BY s.name ASC
        )
        FROM schoolhub.teacher_subjects ts
        INNER JOIN schoolhub.subjects s ON s.id = ts.subject_id
        WHERE ts.teacher_id = ${teachers.id}
      ), '[]'::json)`;

      if (authUser.role !== 'admin') {
        // OD-02: Separate SQL column projection so sensitive fields are never fetched or serialized.
        // Only active teacher accounts are exposed to non-admin directory callers.
        const rows = await db
          .select({
            id: teachers.id,
            fullName: users.fullName,
            specialization: teachers.specialization,
            subjects: subjectsJsonSql,
            totalCount: sql<number>`count(*) over()::int`,
          })
          .from(teachers)
          .innerJoin(users, eq(teachers.userId, users.id))
          .where(eq(users.isActive, true))
          .orderBy(asc(users.fullName))
          .limit(parsed.limit)
          .offset(parsed.offset);

        let total = Number(rows[0]?.totalCount ?? 0);
        if (rows.length === 0 && parsed.offset > 0) {
          const [totalRow] = await db
            .select({ total: count() })
            .from(teachers)
            .innerJoin(users, eq(teachers.userId, users.id))
            .where(eq(users.isActive, true));
          total = Number(totalRow?.total ?? 0);
        }

        const items: LimitedTeacherDto[] = rows.map((row) => ({
          id: row.id,
          fullName: row.fullName,
          specialization: row.specialization,
          subjects: Array.isArray(row.subjects) ? row.subjects : [],
        }));

        res.json({
          items,
          total,
          limit: parsed.limit,
          offset: parsed.offset,
        });
        return;
      }

      const rows = await db
        .select({
          id: teachers.id,
          userId: teachers.userId,
          fullName: users.fullName,
          username: users.username,
          email: users.email,
          isActive: users.isActive,
          employeeCode: teachers.employeeCode,
          specialization: teachers.specialization,
          phone: teachers.phone,
          subjects: subjectsJsonSql,
          createdAt: teachers.createdAt,
          totalCount: sql<number>`count(*) over()::int`,
        })
        .from(teachers)
        .innerJoin(users, eq(teachers.userId, users.id))
        .orderBy(asc(users.fullName))
        .limit(parsed.limit)
        .offset(parsed.offset);

      let total = Number(rows[0]?.totalCount ?? 0);
      if (rows.length === 0 && parsed.offset > 0) {
        const [totalRow] = await db.select({ total: count() }).from(teachers);
        total = Number(totalRow?.total ?? 0);
      }

      const items: TeacherDto[] = rows.map((row) => ({
        id: row.id,
        userId: row.userId,
        fullName: row.fullName,
        username: row.username,
        email: row.email,
        isActive: row.isActive,
        employeeCode: row.employeeCode,
        specialization: row.specialization,
        phone: row.phone,
        subjects: Array.isArray(row.subjects) ? row.subjects : [],
        createdAt: row.createdAt.toISOString(),
      }));

      res.json({
        items,
        total,
        limit: parsed.limit,
        offset: parsed.offset,
      });
    } catch (error) {
      next(error);
    }
  },
);

teachersRouter.post(
  '/',
  requirePermission('teachers.create', { legacyRoles: ['admin'] }),
  requireRole('admin'),
  (req, res, next) => {
    res.locals.preferredLangProvided =
      typeof req.body === 'object' &&
      req.body !== null &&
      (req.body as { preferredLang?: unknown }).preferredLang !== undefined;
    next();
  },
  validateRequest({ body: createTeacherSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      await ensureBaseRoles();
      const input = createTeacherSchema.parse(req.body);
      const settings = await loadEffectiveAccountSettings(db);
      const creationGate = assertAccountCreationAllowed(settings, 'teacher');
      if (!creationGate.allowed) {
        res.status(creationGate.status).json({
          error: creationGate.error,
          code: creationGate.code,
        });
        return;
      }

      const effectiveLang = res.locals.preferredLangProvided
        ? input.preferredLang
        : settings.defaultPreferredLang;
      const uniqueSubjectIds = Array.from(new Set(input.subjectIds));

      const [teacherRole] = await db
        .select({ id: roles.id })
        .from(roles)
        .where(eq(roles.name, 'teacher'))
        .limit(1);

      if (!teacherRole) {
        res.status(500).json({ error: 'Teacher role is not initialized' });
        return;
      }

      if (uniqueSubjectIds.length > 0) {
        const matchedSubjects = await db
          .select({ id: subjects.id })
          .from(subjects)
          .where(inArray(subjects.id, uniqueSubjectIds));
        if (matchedSubjects.length !== uniqueSubjectIds.length) {
          res.status(400).json({ error: 'One or more selected subjects do not exist' });
          return;
        }
      }

      const passwordHash = await bcrypt.hash(input.password, 12);

      const created = await db.transaction(async (tx) => {
        const [insertedUser] = await tx
          .insert(usersWithoutForcePasswordChange)
          .values({
            roleId: teacherRole.id,
            username: input.username.toLowerCase(),
            email: input.email.toLowerCase(),
            fullName: input.fullName,
            passwordHash,
            preferredLang: effectiveLang,
            isActive: true,
          })
          .returning({
            id: usersWithoutForcePasswordChange.id,
            fullName: usersWithoutForcePasswordChange.fullName,
            username: usersWithoutForcePasswordChange.username,
            email: usersWithoutForcePasswordChange.email,
            isActive: usersWithoutForcePasswordChange.isActive,
          });

        const [insertedTeacher] = await tx
          .insert(teachers)
          .values({
            userId: insertedUser.id,
            employeeCode: input.employeeCode.toUpperCase(),
            specialization: input.specialization || null,
            phone: input.phone || null,
          })
          .returning();

        if (uniqueSubjectIds.length > 0) {
          await tx.insert(teacherSubjects).values(
            uniqueSubjectIds.map((subjectId) => ({
              teacherId: insertedTeacher.id,
              subjectId,
            })),
          );
        }

        return { insertedUser, insertedTeacher };
      });

      const subjectMap = await loadTeacherSubjectsMap([created.insertedTeacher.id]);

      const dto: TeacherDto = {
        id: created.insertedTeacher.id,
        userId: created.insertedUser.id,
        fullName: created.insertedUser.fullName,
        username: created.insertedUser.username,
        email: created.insertedUser.email,
        isActive: created.insertedUser.isActive,
        employeeCode: created.insertedTeacher.employeeCode,
        specialization: created.insertedTeacher.specialization,
        phone: created.insertedTeacher.phone,
        subjects: subjectMap.get(created.insertedTeacher.id) ?? [],
        createdAt: created.insertedTeacher.createdAt.toISOString(),
      };

      res.status(201).json({ teacher: dto });
    } catch (error) {
      if (getPgErrorCode(error) === '23505') {
        res.status(409).json({
          error: 'Username, email, or employee code already exists',
        });
        return;
      }
      next(error);
    }
  },
);

teachersRouter.patch(
  '/:id',
  requirePermission('teachers.update', { legacyRoles: ['admin'] }),
  requireRole('admin'),
  validateRequest({ params: idParamSchema, body: updateTeacherSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const { id } = idParamSchema.parse(req.params);
      const input = updateTeacherSchema.parse(req.body);

      const [existing] = await db
        .select({
          teacher: teachers,
          user: {
            id: users.id,
            fullName: users.fullName,
            username: users.username,
            email: users.email,
            isActive: users.isActive,
          },
        })
        .from(teachers)
        .innerJoin(users, eq(teachers.userId, users.id))
        .where(eq(teachers.id, id))
        .limit(1);

      if (!existing) {
        res.status(404).json({ error: 'Teacher not found' });
        return;
      }

      const uniqueSubjectIds =
        input.subjectIds !== undefined ? Array.from(new Set(input.subjectIds)) : undefined;

      if (uniqueSubjectIds && uniqueSubjectIds.length > 0) {
        const matchedSubjects = await db
          .select({ id: subjects.id })
          .from(subjects)
          .where(inArray(subjects.id, uniqueSubjectIds));
        if (matchedSubjects.length !== uniqueSubjectIds.length) {
          res.status(400).json({ error: 'One or more selected subjects do not exist' });
          return;
        }
      }

      const updated = await db.transaction(async (tx) => {
        if (input.fullName) {
          await tx
            .update(users)
            .set({ fullName: input.fullName, updatedAt: new Date() })
            .where(eq(users.id, existing.user.id));
        }

        const [updatedTeacher] = await tx
          .update(teachers)
          .set({
            employeeCode: input.employeeCode
              ? input.employeeCode.toUpperCase()
              : existing.teacher.employeeCode,
            specialization:
              input.specialization !== undefined
                ? input.specialization || null
                : existing.teacher.specialization,
            phone: input.phone !== undefined ? input.phone || null : existing.teacher.phone,
          })
          .where(eq(teachers.id, id))
          .returning();

        if (uniqueSubjectIds !== undefined) {
          await tx.delete(teacherSubjects).where(eq(teacherSubjects.teacherId, id));
          if (uniqueSubjectIds.length > 0) {
            await tx.insert(teacherSubjects).values(
              uniqueSubjectIds.map((subjectId) => ({
                teacherId: id,
                subjectId,
              })),
            );
          }
        }

        return updatedTeacher;
      });

      const subjectMap = await loadTeacherSubjectsMap([id]);

      res.json({
        teacher: {
          id: updated.id,
          userId: existing.user.id,
          fullName: input.fullName ?? existing.user.fullName,
          username: existing.user.username,
          email: existing.user.email,
          isActive: existing.user.isActive,
          employeeCode: updated.employeeCode,
          specialization: updated.specialization,
          phone: updated.phone,
          subjects: subjectMap.get(id) ?? [],
          createdAt: updated.createdAt.toISOString(),
        } satisfies TeacherDto,
      });
    } catch (error) {
      if (getPgErrorCode(error) === '23505') {
        res.status(409).json({ error: 'Employee code already exists' });
        return;
      }
      next(error);
    }
  },
);

teachersRouter.put(
  '/:id/subjects',
  requirePermission('teachers.assign_subjects', { legacyRoles: ['admin'] }),
  requireRole('admin'),
  validateRequest({ params: idParamSchema, body: assignTeacherSubjectsSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const { id } = idParamSchema.parse(req.params);
      const { subjectIds } = assignTeacherSubjectsSchema.parse(req.body);
      const uniqueSubjectIds = Array.from(new Set(subjectIds));

      const [existing] = await db
        .select({ id: teachers.id })
        .from(teachers)
        .where(eq(teachers.id, id))
        .limit(1);

      if (!existing) {
        res.status(404).json({ error: 'Teacher not found' });
        return;
      }

      if (uniqueSubjectIds.length > 0) {
        const matchedSubjects = await db
          .select({ id: subjects.id })
          .from(subjects)
          .where(inArray(subjects.id, uniqueSubjectIds));
        if (matchedSubjects.length !== uniqueSubjectIds.length) {
          res.status(400).json({ error: 'One or more selected subjects do not exist' });
          return;
        }
      }

      await db.transaction(async (tx) => {
        await tx.delete(teacherSubjects).where(eq(teacherSubjects.teacherId, id));
        if (uniqueSubjectIds.length > 0) {
          await tx.insert(teacherSubjects).values(
            uniqueSubjectIds.map((subjectId) => ({
              teacherId: id,
              subjectId,
            })),
          );
        }
      });

      const subjectMap = await loadTeacherSubjectsMap([id]);
      res.json({ ok: true, subjects: subjectMap.get(id) ?? [] });
    } catch (error) {
      next(error);
    }
  },
);
