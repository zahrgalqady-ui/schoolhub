import bcrypt from 'bcrypt';
import { and, asc, count, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { Router } from 'express';
import { z } from 'zod';
import {
  adminResetUserPasswordSchema,
  adminUpdateUserSchema,
  createUserSchema,
  linkParentStudentsSchema,
  paginationQuerySchema,
  userRoleSchema,
  uuidSchema,
  type AdminUserDto,
  type AuthUser,
  type LinkParentStudentsResponseDto,
  type ParentChildLinkDto,
  type ParentChildrenResponseDto,
  type StudentAccountProfileDto,
  type SupportedLang,
  type TeacherAccountProfileDto,
  type UpdateAccountSettingsInput,
  type UserAccountDetailsDto,
  type UserRole,
} from '../../shared/schemas.ts';
import { ensureBaseRoles, getDb, type AppDatabase } from '../db.ts';
import { getPgErrorCode } from '../lib/pgErrors.ts';
import { usersWithoutForcePasswordChange } from '../lib/userSchemaCompat.ts';
import { requireAuth, requireRole } from '../middleware/auth.ts';
import { requirePermission } from '../middleware/rbac.ts';
import { validateRequest } from '../middleware/validate.ts';
import {
  groups,
  parentStudents,
  permissionAuditLogs,
  roles,
  sessions,
  students,
  teachers,
  users,
} from '../schema.ts';
import {
  assertAccountCreationAllowed,
  loadEffectiveAccountSettings,
} from '../services/accountSettings.service.ts';
import { allocateUniqueUsername } from './excelImport.ts';

const listUsersQuerySchema = paginationQuerySchema.extend({
  role: userRoleSchema.optional(),
});

const toggleActiveBodySchema = z.object({
  isActive: z.boolean(),
});

const userIdParamSchema = z.object({
  id: uuidSchema,
});

const parentChildParamSchema = z.object({
  id: uuidSchema,
  studentId: uuidSchema,
});

async function fetchLinkedChildrenForParent(
  db: AppDatabase,
  parentUserId: string,
): Promise<ParentChildLinkDto[]> {
  const rows = await db
    .select({
      linkId: parentStudents.id,
      studentId: students.id,
      userId: students.userId,
      studentCode: students.studentCode,
      fullName: users.fullName,
      username: users.username,
      email: users.email,
      groupId: groups.id,
      groupName: groups.name,
      relationship: parentStudents.relationship,
      isActive: users.isActive,
      linkedAt: parentStudents.createdAt,
    })
    .from(parentStudents)
    .innerJoin(students, eq(parentStudents.studentId, students.id))
    .innerJoin(users, eq(students.userId, users.id))
    .leftJoin(groups, eq(students.groupId, groups.id))
    .where(eq(parentStudents.parentUserId, parentUserId))
    .orderBy(asc(users.fullName));

  return rows.map((row) => ({
    linkId: row.linkId,
    studentId: row.studentId,
    userId: row.userId,
    studentCode: row.studentCode,
    fullName: row.fullName,
    username: row.username,
    email: row.email,
    groupId: row.groupId ?? null,
    groupName: row.groupName ?? null,
    relationship: row.relationship,
    isActive: row.isActive,
    linkedAt: row.linkedAt.toISOString(),
  }));
}

export function createUsersRouter(
  dbProvider: () => AppDatabase = getDb,
  settingsLoader: (db: AppDatabase) => Promise<UpdateAccountSettingsInput> = loadEffectiveAccountSettings,
): Router {
  const router = Router();
  router.use(requireAuth);

  async function loadUserAccountDetails(
    db: AppDatabase,
    userId: string,
  ): Promise<UserAccountDetailsDto | null> {
    const [row] = await db
      .select({
        id: users.id,
        username: users.username,
        email: users.email,
        fullName: users.fullName,
        preferredLang: users.preferredLang,
        isActive: users.isActive,
        createdAt: users.createdAt,
        roleName: roles.name,
      })
      .from(users)
      .innerJoin(roles, eq(users.roleId, roles.id))
      .where(eq(users.id, userId))
      .limit(1);

    if (!row) {
      return null;
    }

    let teacherProfile: TeacherAccountProfileDto | null = null;
    let studentProfile: StudentAccountProfileDto | null = null;

    if (row.roleName === 'teacher') {
      const [teacherRow] = await db
        .select({
          teacherId: teachers.id,
          employeeCode: teachers.employeeCode,
          specialization: teachers.specialization,
          phone: teachers.phone,
        })
        .from(teachers)
        .where(eq(teachers.userId, row.id))
        .limit(1);

      if (teacherRow) {
        teacherProfile = teacherRow;
      }
    } else if (row.roleName === 'student') {
      const [studentRow] = await db
        .select({
          studentId: students.id,
          studentCode: students.studentCode,
          dateOfBirth: students.dateOfBirth,
          groupId: students.groupId,
          groupName: groups.name,
        })
        .from(students)
        .leftJoin(groups, eq(students.groupId, groups.id))
        .where(eq(students.userId, row.id))
        .limit(1);

      if (studentRow) {
        studentProfile = {
          studentId: studentRow.studentId,
          studentCode: studentRow.studentCode,
          dateOfBirth: studentRow.dateOfBirth,
          groupId: studentRow.groupId ?? null,
          groupName: studentRow.groupName ?? null,
        };
      }
    }

    return {
      id: row.id,
      username: row.username,
      email: row.email,
      fullName: row.fullName,
      role: row.roleName as UserRole,
      preferredLang: (row.preferredLang === 'ar' ? 'ar' : 'en') as SupportedLang,
      isActive: row.isActive,
      createdAt: row.createdAt.toISOString(),
      teacherProfile,
      studentProfile,
      emailVerificationSupported: false,
    };
  }

  router.get(
    '/',
    requireRole('admin'),
    validateRequest({ query: listUsersQuerySchema }),
    async (req, res, next) => {
      try {
        const db = dbProvider();
        const parsed = listUsersQuerySchema.parse(req.query);
        const whereClause = parsed.role ? eq(roles.name, parsed.role) : undefined;

        const [rows, totalRows] = await Promise.all([
          db
            .select({
              id: users.id,
              username: users.username,
              email: users.email,
              fullName: users.fullName,
              preferredLang: users.preferredLang,
              isActive: users.isActive,
              createdAt: users.createdAt,
              roleName: roles.name,
            })
            .from(users)
            .innerJoin(roles, eq(users.roleId, roles.id))
            .where(whereClause)
            .orderBy(desc(users.createdAt))
            .limit(parsed.limit)
            .offset(parsed.offset),
          db
            .select({ total: count() })
            .from(users)
            .innerJoin(roles, eq(users.roleId, roles.id))
            .where(whereClause),
        ]);

        const teacherUserIds = rows.filter((r) => r.roleName === 'teacher').map((r) => r.id);
        const studentUserIds = rows.filter((r) => r.roleName === 'student').map((r) => r.id);

        const teacherMap = new Map<string, TeacherAccountProfileDto>();
        if (teacherUserIds.length > 0) {
          const teacherRows = await db
            .select({
              userId: teachers.userId,
              teacherId: teachers.id,
              employeeCode: teachers.employeeCode,
              specialization: teachers.specialization,
              phone: teachers.phone,
            })
            .from(teachers)
            .where(inArray(teachers.userId, teacherUserIds));

          for (const tRow of teacherRows) {
            teacherMap.set(tRow.userId, {
              teacherId: tRow.teacherId,
              employeeCode: tRow.employeeCode,
              specialization: tRow.specialization,
              phone: tRow.phone,
            });
          }
        }

        const studentMap = new Map<string, StudentAccountProfileDto>();
        if (studentUserIds.length > 0) {
          const studentRows = await db
            .select({
              userId: students.userId,
              studentId: students.id,
              studentCode: students.studentCode,
              dateOfBirth: students.dateOfBirth,
              groupId: students.groupId,
              groupName: groups.name,
            })
            .from(students)
            .leftJoin(groups, eq(students.groupId, groups.id))
            .where(inArray(students.userId, studentUserIds));

          for (const sRow of studentRows) {
            studentMap.set(sRow.userId, {
              studentId: sRow.studentId,
              studentCode: sRow.studentCode,
              dateOfBirth: sRow.dateOfBirth,
              groupId: sRow.groupId ?? null,
              groupName: sRow.groupName ?? null,
            });
          }
        }

        const items: AdminUserDto[] = rows.map((row) => ({
          id: row.id,
          username: row.username,
          email: row.email,
          fullName: row.fullName,
          role: row.roleName as UserRole,
          preferredLang: (row.preferredLang === 'ar' ? 'ar' : 'en') as SupportedLang,
          isActive: row.isActive,
          createdAt: row.createdAt.toISOString(),
          teacherProfile:
            row.roleName === 'teacher' ? (teacherMap.get(row.id) ?? null) : null,
          studentProfile:
            row.roleName === 'student' ? (studentMap.get(row.id) ?? null) : null,
        }));

        res.json({
          items,
          total: Number(totalRows[0]?.total ?? 0),
          limit: parsed.limit,
          offset: parsed.offset,
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.get(
    '/:id',
    requireRole('admin'),
    validateRequest({ params: userIdParamSchema }),
    async (req, res, next) => {
      try {
        const db = dbProvider();
        const { id } = userIdParamSchema.parse(req.params);
        const user = await loadUserAccountDetails(db, id);
        if (!user) {
          res.status(404).json({ error: 'User not found' });
          return;
        }
        res.json({ user });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    '/',
    requireRole('admin'),
    (req, res, next) => {
      res.locals.preferredLangProvided =
        typeof req.body === 'object' &&
        req.body !== null &&
        (req.body as { preferredLang?: unknown }).preferredLang !== undefined;
      next();
    },
    validateRequest({ body: createUserSchema }),
    async (req, res, next) => {
      try {
        const db = dbProvider();
        await ensureBaseRoles();

        const input = req.body as {
          username?: string;
          email?: string;
          fullName: string;
          password: string;
          phone?: string;
          role: UserRole;
          preferredLang: SupportedLang;
        };

        const settings = await settingsLoader(db);
        const creationGate = assertAccountCreationAllowed(settings, input.role);
        if (!creationGate.allowed) {
          res.status(creationGate.status).json({
            error: creationGate.error,
            code: creationGate.code,
          });
          return;
        }

        const effectiveLang: SupportedLang = res.locals.preferredLangProvided
          ? input.preferredLang
          : settings.defaultPreferredLang;

        const [targetRole] = await db
          .select({ id: roles.id, name: roles.name })
          .from(roles)
          .where(eq(roles.name, input.role))
          .limit(1);

        if (!targetRole) {
          res.status(400).json({ error: 'Invalid role' });
          return;
        }

        const passwordHash = await bcrypt.hash(input.password, 12);

        const created = await db.transaction(async (tx) => {
          const baseName = input.username?.trim()
            ? input.username.trim()
            : input.fullName.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 32) || input.role;
          
          const uniqueUsername = await allocateUniqueUsername(
            tx as unknown as AppDatabase,
            baseName,
            input.role,
          );

          const uniqueEmail = input.email?.trim()
            ? input.email.trim().toLowerCase()
            : `${uniqueUsername}@schoolhub.local`;

          const [insertedUser] = await tx
            .insert(usersWithoutForcePasswordChange)
            .values({
              roleId: targetRole.id,
              username: uniqueUsername,
              email: uniqueEmail,
              fullName: input.fullName,
              passwordHash,
              preferredLang: effectiveLang,
              isActive: true,
            })
            .returning({
              id: usersWithoutForcePasswordChange.id,
              username: usersWithoutForcePasswordChange.username,
              email: usersWithoutForcePasswordChange.email,
              fullName: usersWithoutForcePasswordChange.fullName,
              preferredLang: usersWithoutForcePasswordChange.preferredLang,
              isActive: usersWithoutForcePasswordChange.isActive,
              createdAt: usersWithoutForcePasswordChange.createdAt,
            });

          if (input.role === 'teacher') {
            await tx.insert(teachers).values({
              userId: insertedUser.id,
              employeeCode: `TCH-${insertedUser.id.slice(0, 8).toUpperCase()}`,
              phone: input.phone?.trim() ? input.phone.trim() : null,
            });
          } else if (input.role === 'student') {
            await tx.insert(students).values({
              userId: insertedUser.id,
              studentCode: `STD-${insertedUser.id.slice(0, 8).toUpperCase()}`,
            });
          }

          return insertedUser;
        });

        res.status(201).json({
          user: {
            id: created.id,
            username: created.username,
            email: created.email,
            fullName: created.fullName,
            role: targetRole.name as UserRole,
            preferredLang: (created.preferredLang === 'ar' ? 'ar' : 'en') as SupportedLang,
            isActive: created.isActive,
            createdAt: created.createdAt.toISOString(),
          } satisfies AuthUser,
        });
      } catch (error: unknown) {
        const pgCode =
          typeof error === 'object' && error !== null && 'code' in error
            ? String((error as { code: unknown }).code)
            : '';
        if (pgCode === '23505') {
          res.status(409).json({ error: 'Username or email already exists' });
          return;
        }
        next(error);
      }
    },
  );

  router.patch(
    '/:id',
    requireRole('admin'),
    validateRequest({ params: userIdParamSchema, body: adminUpdateUserSchema }),
    async (req, res, next) => {
      try {
        const db = dbProvider();
        const authUser = req.authUser!;
        const { id } = userIdParamSchema.parse(req.params);
        const input = adminUpdateUserSchema.parse(req.body);

        const [existing] = await db
          .select({
            id: users.id,
            roleId: users.roleId,
            roleName: roles.name,
            username: users.username,
            email: users.email,
            fullName: users.fullName,
            preferredLang: users.preferredLang,
            isActive: users.isActive,
            createdAt: users.createdAt,
          })
          .from(users)
          .innerJoin(roles, eq(users.roleId, roles.id))
          .where(eq(users.id, id))
          .limit(1);

        if (!existing) {
          res.status(404).json({ error: 'User not found' });
          return;
        }

        if (id === authUser.id && input.isActive === false) {
          res.status(400).json({ error: 'Cannot deactivate your own account' });
          return;
        }

        const normalizedEmail =
          input.email !== undefined ? input.email.trim().toLowerCase() : undefined;

        if (normalizedEmail !== undefined && normalizedEmail !== existing.email.toLowerCase()) {
          const [duplicateEmail] = await db
            .select({ id: users.id })
            .from(users)
            .where(and(sql`lower(${users.email}) = ${normalizedEmail}`, ne(users.id, id)))
            .limit(1);

          if (duplicateEmail) {
            res.status(409).json({ error: 'Email address is already in use' });
            return;
          }
        }

        let resolvedGroupName: string | null = null;
        if (existing.roleName === 'student' && input.groupId) {
          const [validGroup] = await db
            .select({ id: groups.id, name: groups.name })
            .from(groups)
            .where(eq(groups.id, input.groupId))
            .limit(1);

          if (!validGroup) {
            res.status(400).json({ error: 'Selected student group does not exist' });
            return;
          }
          resolvedGroupName = validGroup.name;
        }

        const fallbackUser = await db.transaction(async (tx) => {
          const changedFields: string[] = [];
          const userPatch: Partial<typeof users.$inferInsert> = {};

          if (input.fullName !== undefined && input.fullName !== existing.fullName) {
            userPatch.fullName = input.fullName;
            changedFields.push('fullName');
          }
          if (normalizedEmail !== undefined && normalizedEmail !== existing.email.toLowerCase()) {
            userPatch.email = normalizedEmail;
            changedFields.push('email');
          }
          if (
            input.preferredLang !== undefined &&
            input.preferredLang !== existing.preferredLang
          ) {
            userPatch.preferredLang = input.preferredLang;
            changedFields.push('preferredLang');
          }
          if (input.isActive !== undefined && input.isActive !== existing.isActive) {
            userPatch.isActive = input.isActive;
            changedFields.push('isActive');
          }

          if (Object.keys(userPatch).length > 0) {
            userPatch.updatedAt = new Date();
            await tx.update(users).set(userPatch).where(eq(users.id, id));
          }

          if (input.isActive === false && existing.isActive) {
            await tx.delete(sessions).where(eq(sessions.userId, id));
          }

          let fallbackTeacherProfile: TeacherAccountProfileDto | null = null;
          let fallbackStudentProfile: StudentAccountProfileDto | null = null;

          if (
            existing.roleName === 'teacher' &&
            (input.employeeCode !== undefined ||
              input.specialization !== undefined ||
              input.phone !== undefined)
          ) {
            const [existingTeacher] = await tx
              .select({
                id: teachers.id,
                employeeCode: teachers.employeeCode,
                specialization: teachers.specialization,
                phone: teachers.phone,
              })
              .from(teachers)
              .where(eq(teachers.userId, id))
              .limit(1);

            if (existingTeacher) {
              const teacherPatch: Partial<typeof teachers.$inferInsert> = {};
              if (
                input.employeeCode !== undefined &&
                input.employeeCode.toUpperCase() !== existingTeacher.employeeCode
              ) {
                teacherPatch.employeeCode = input.employeeCode.toUpperCase();
                changedFields.push('employeeCode');
              }
              if (input.specialization !== undefined) {
                const nextSpec = input.specialization?.trim() || null;
                if (nextSpec !== existingTeacher.specialization) {
                  teacherPatch.specialization = nextSpec;
                  changedFields.push('specialization');
                }
              }
              if (input.phone !== undefined) {
                const nextPhone = input.phone?.trim() || null;
                if (nextPhone !== existingTeacher.phone) {
                  teacherPatch.phone = nextPhone;
                  changedFields.push('phone');
                }
              }

              if (Object.keys(teacherPatch).length > 0) {
                await tx
                  .update(teachers)
                  .set(teacherPatch)
                  .where(eq(teachers.id, existingTeacher.id));
              }

              fallbackTeacherProfile = {
                teacherId: existingTeacher.id,
                employeeCode: teacherPatch.employeeCode ?? existingTeacher.employeeCode,
                specialization:
                  teacherPatch.specialization !== undefined
                    ? teacherPatch.specialization
                    : existingTeacher.specialization,
                phone: teacherPatch.phone !== undefined ? teacherPatch.phone : existingTeacher.phone,
              };
            }
          }

          if (
            existing.roleName === 'student' &&
            (input.studentCode !== undefined ||
              input.dateOfBirth !== undefined ||
              input.groupId !== undefined)
          ) {
            const [existingStudent] = await tx
              .select({
                id: students.id,
                studentCode: students.studentCode,
                dateOfBirth: students.dateOfBirth,
                groupId: students.groupId,
              })
              .from(students)
              .where(eq(students.userId, id))
              .limit(1);

            if (existingStudent) {
              const studentPatch: Partial<typeof students.$inferInsert> = {};
              if (
                input.studentCode !== undefined &&
                input.studentCode.toUpperCase() !== existingStudent.studentCode
              ) {
                studentPatch.studentCode = input.studentCode.toUpperCase();
                changedFields.push('studentCode');
              }
              if (input.dateOfBirth !== undefined) {
                const nextDob = input.dateOfBirth?.trim() || null;
                if (nextDob !== existingStudent.dateOfBirth) {
                  studentPatch.dateOfBirth = nextDob;
                  changedFields.push('dateOfBirth');
                }
              }
              if (input.groupId !== undefined) {
                const nextGroupId = input.groupId ?? null;
                if (nextGroupId !== existingStudent.groupId) {
                  studentPatch.groupId = nextGroupId;
                  changedFields.push('groupId');
                }
              }

              if (Object.keys(studentPatch).length > 0) {
                await tx
                  .update(students)
                  .set(studentPatch)
                  .where(eq(students.id, existingStudent.id));
              }

              const nextGroupId =
                studentPatch.groupId !== undefined ? studentPatch.groupId : existingStudent.groupId;
              fallbackStudentProfile = {
                studentId: existingStudent.id,
                studentCode: studentPatch.studentCode ?? existingStudent.studentCode,
                dateOfBirth:
                  studentPatch.dateOfBirth !== undefined
                    ? studentPatch.dateOfBirth
                    : existingStudent.dateOfBirth,
                groupId: nextGroupId ?? null,
                groupName: nextGroupId ? resolvedGroupName : null,
              };
            }
          }

          if (id !== authUser.id && changedFields.length > 0) {
            await tx.insert(permissionAuditLogs).values({
              actorId: authUser.id,
              targetUserId: id,
              roleId: existing.roleId,
              permissionId: null,
              action: 'ADMIN_USER_UPDATED',
              targetType: 'user',
              details: {
                changedFields,
                emailChanged: changedFields.includes('email'),
                targetRole: existing.roleName,
                ...(userPatch.isActive !== undefined ? { isActive: userPatch.isActive } : {}),
              },
            });
          }

          return {
            id: existing.id,
            username: existing.username,
            email: userPatch.email ?? existing.email,
            fullName: userPatch.fullName ?? existing.fullName,
            role: existing.roleName as UserRole,
            preferredLang: ((userPatch.preferredLang ?? existing.preferredLang) === 'ar'
              ? 'ar'
              : 'en') as SupportedLang,
            isActive:
              userPatch.isActive !== undefined ? userPatch.isActive : existing.isActive,
            createdAt: existing.createdAt.toISOString(),
            teacherProfile: fallbackTeacherProfile,
            studentProfile: fallbackStudentProfile,
            emailVerificationSupported: false,
          } satisfies UserAccountDetailsDto;
        });

        let updatedUser: UserAccountDetailsDto | null = null;
        let responseRefreshFailed = false;
        try {
          updatedUser = await loadUserAccountDetails(db, id);
        } catch (refreshError) {
          responseRefreshFailed = true;
          console.error(
            `[USERS] Post-commit user reload failed for userId=${id}:`,
            refreshError,
          );
          updatedUser = fallbackUser;
        }

        if (!updatedUser) {
          res.status(404).json({ error: 'User not found' });
          return;
        }

        res.json({
          user: updatedUser,
          ...(responseRefreshFailed ? { partialResponse: true } : {}),
        });
      } catch (error) {
        if (getPgErrorCode(error) === '23505') {
          res.status(409).json({ error: 'Email or profile code already exists' });
          return;
        }
        next(error);
      }
    },
  );

  router.patch(
    '/:id/password',
    requireRole('admin'),
    validateRequest({ params: userIdParamSchema, body: adminResetUserPasswordSchema }),
    async (req, res, next) => {
      try {
        const db = dbProvider();
        const authUser = req.authUser!;
        const { id } = userIdParamSchema.parse(req.params);
        const { currentPassword, newPassword } = adminResetUserPasswordSchema.parse(req.body);

        const [target] = await db
          .select({
            id: users.id,
            roleId: users.roleId,
            passwordHash: users.passwordHash,
          })
          .from(users)
          .where(eq(users.id, id))
          .limit(1);

        if (!target) {
          res.status(404).json({ error: 'User not found' });
          return;
        }

        if (id === authUser.id) {
          if (!currentPassword) {
            res.status(400).json({
              error: 'Current password is required when changing your own password',
            });
            return;
          }
          const validCurrent = await bcrypt.compare(currentPassword, target.passwordHash);
          if (!validCurrent) {
            res.status(400).json({ error: 'Current password is incorrect' });
            return;
          }
          if (currentPassword === newPassword) {
            res.status(400).json({
              error: 'New password must be different from your current password',
            });
            return;
          }
        }

        const nextPasswordHash = await bcrypt.hash(newPassword, 12);

        await db.transaction(async (tx) => {
          await tx
            .update(users)
            .set({
              passwordHash: nextPasswordHash,
              updatedAt: new Date(),
            })
            .where(eq(users.id, id));

          if (id === authUser.id && req.sessionId) {
            await tx
              .delete(sessions)
              .where(and(eq(sessions.userId, id), ne(sessions.id, req.sessionId)));
          } else {
            await tx.delete(sessions).where(eq(sessions.userId, id));
          }

          if (id !== authUser.id) {
            await tx.insert(permissionAuditLogs).values({
              actorId: authUser.id,
              targetUserId: id,
              roleId: target.roleId,
              permissionId: null,
              action: 'ADMIN_PASSWORD_RESET',
              targetType: 'user',
              details: {
                passwordReset: true,
                sessionsRevoked: true,
              },
            });
          }
        });

        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    },
  );

  router.patch(
    '/:id/status',
    requireRole('admin'),
    validateRequest({ params: userIdParamSchema, body: toggleActiveBodySchema }),
    async (req, res, next) => {
      try {
        const db = dbProvider();
        const authUser = req.authUser!;
        const { id } = req.params as { id: string };
        const { isActive } = req.body as { isActive: boolean };

        if (id === authUser.id && !isActive) {
          res.status(400).json({ error: 'Cannot deactivate your own account' });
          return;
        }

        const [existing] = await db
          .select({
            id: users.id,
            roleId: users.roleId,
            isActive: users.isActive,
          })
          .from(users)
          .where(eq(users.id, id))
          .limit(1);

        if (!existing) {
          res.status(404).json({ error: 'User not found' });
          return;
        }

        const updated = await db.transaction(async (tx) => {
          const [row] = await tx
            .update(users)
            .set({ isActive, updatedAt: new Date() })
            .where(eq(users.id, id))
            .returning({ id: users.id, isActive: users.isActive });

          if (!isActive) {
            await tx.delete(sessions).where(eq(sessions.userId, id));
          }

          if (id !== authUser.id && existing.isActive !== isActive) {
            await tx.insert(permissionAuditLogs).values({
              actorId: authUser.id,
              targetUserId: id,
              roleId: existing.roleId,
              permissionId: null,
              action: 'ADMIN_USER_STATUS_UPDATED',
              targetType: 'user',
              details: {
                isActive,
              },
            });
          }

          return row;
        });

        res.json({ user: updated });
      } catch (error) {
        next(error);
      }
    },
  );

  router.get(
    '/:id/children',
    requirePermission('parent_students.view', { legacyRoles: ['admin', 'parent'] }),
    requireRole('admin', 'parent'),
    validateRequest({ params: userIdParamSchema }),
    async (req, res, next) => {
      try {
        const db = dbProvider();
        const authUser = req.authUser!;
        const { id } = userIdParamSchema.parse(req.params);

        if (authUser.role === 'parent' && id !== authUser.id) {
          res.status(403).json({ error: 'Parents may only view their own linked children' });
          return;
        }

        const [parentRow] = await db
          .select({
            id: users.id,
            fullName: users.fullName,
            username: users.username,
            email: users.email,
            isActive: users.isActive,
            roleName: roles.name,
          })
          .from(users)
          .innerJoin(roles, eq(users.roleId, roles.id))
          .where(eq(users.id, id))
          .limit(1);

        if (!parentRow) {
          res.status(404).json({ error: 'Parent user not found' });
          return;
        }

        if (parentRow.roleName !== 'parent') {
          res.status(400).json({ error: 'Selected user is not a parent account' });
          return;
        }

        const items = await fetchLinkedChildrenForParent(db, parentRow.id);

        res.json({
          parent: {
            id: parentRow.id,
            fullName: parentRow.fullName,
            username: parentRow.username,
            email: parentRow.email,
            isActive: parentRow.isActive,
          },
          items,
        } satisfies ParentChildrenResponseDto);
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    '/:id/children',
    requirePermission('parents.manage', { legacyRoles: ['admin'] }),
    requireRole('admin'),
    validateRequest({ params: userIdParamSchema, body: linkParentStudentsSchema }),
    async (req, res, next) => {
      try {
        const db = dbProvider();
        const { id } = userIdParamSchema.parse(req.params);
        const { studentIds } = linkParentStudentsSchema.parse(req.body);
        const uniqueStudentIds = Array.from(new Set(studentIds));

        const [parentRow] = await db
          .select({
            id: users.id,
            roleName: roles.name,
          })
          .from(users)
          .innerJoin(roles, eq(users.roleId, roles.id))
          .where(eq(users.id, id))
          .limit(1);

        if (!parentRow) {
          res.status(404).json({ error: 'Parent user not found' });
          return;
        }

        if (parentRow.roleName !== 'parent') {
          res.status(400).json({ error: 'Selected user must have the parent role' });
          return;
        }

        const foundStudents = await db
          .select({ id: students.id, userId: students.userId })
          .from(students)
          .where(inArray(students.id, uniqueStudentIds));

        if (foundStudents.length !== uniqueStudentIds.length) {
          res.status(400).json({ error: 'One or more selected students do not exist' });
          return;
        }

        if (foundStudents.some((s) => s.userId === parentRow.id)) {
          res.status(400).json({ error: 'Cannot link a user account to itself' });
          return;
        }

        const addedCount = await db.transaction(async (tx) => {
          const inserted = await tx
            .insert(parentStudents)
            .values(
              uniqueStudentIds.map((studentId) => ({
                parentUserId: parentRow.id,
                studentId,
                relationship: 'parent',
              })),
            )
            .onConflictDoNothing({
              target: [parentStudents.parentUserId, parentStudents.studentId],
            })
            .returning({ id: parentStudents.id });

          return inserted.length;
        });

        let items: ParentChildLinkDto[] = [];
        let responseRefreshFailed = false;
        try {
          items = await fetchLinkedChildrenForParent(db, parentRow.id);
        } catch (refreshError) {
          responseRefreshFailed = true;
          console.error(
            `[USERS] Post-commit children reload failed for parentUserId=${parentRow.id}:`,
            refreshError,
          );
        }
        const alreadyLinkedCount = uniqueStudentIds.length - addedCount;

        res.status(addedCount > 0 ? 201 : 200).json({
          ok: true,
          parentUserId: parentRow.id,
          addedCount,
          alreadyLinkedCount,
          items,
          ...(responseRefreshFailed ? { partialResponse: true } : {}),
        } satisfies LinkParentStudentsResponseDto & { partialResponse?: boolean });
      } catch (error) {
        next(error);
      }
    },
  );

  router.delete(
    '/:id/children/:studentId',
    requirePermission('parents.manage', { legacyRoles: ['admin'] }),
    requireRole('admin'),
    validateRequest({ params: parentChildParamSchema }),
    async (req, res, next) => {
      try {
        const db = dbProvider();
        const { id, studentId } = parentChildParamSchema.parse(req.params);

        const [parentRow] = await db
          .select({
            id: users.id,
            roleName: roles.name,
          })
          .from(users)
          .innerJoin(roles, eq(users.roleId, roles.id))
          .where(eq(users.id, id))
          .limit(1);

        if (!parentRow) {
          res.status(404).json({ error: 'Parent user not found' });
          return;
        }

        if (parentRow.roleName !== 'parent') {
          res.status(400).json({ error: 'Selected user is not a parent account' });
          return;
        }

        const deleted = await db
          .delete(parentStudents)
          .where(and(eq(parentStudents.parentUserId, id), eq(parentStudents.studentId, studentId)))
          .returning({ id: parentStudents.id });

        if (deleted.length === 0) {
          res.status(404).json({ error: 'Parent–student relationship not found' });
          return;
        }

        res.json({
          ok: true,
          parentUserId: id,
          studentId,
          removedLinkId: deleted[0].id,
        });
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}

export const usersRouter = createUsersRouter();


