import { and, asc, count, desc, eq, inArray, isNull, ne, or } from 'drizzle-orm';
import { Router } from 'express';
import {
  createAnnouncementSchema,
  idParamSchema,
  listAnnouncementsQuerySchema,
  type AnnouncementDto,
  type AnnouncementsListResponseDto,
  type TimetableScopeGroupSummary,
  type UserRole,
} from '../../shared/schemas.ts';
import { getDb } from '../db.ts';
import { requireAuth, requireRole } from '../middleware/auth.ts';
import { validateRequest } from '../middleware/validate.ts';
import {
  announcements,
  groups,
  notifications,
  parentStudents,
  roles,
  students,
  users,
} from '../schema.ts';

export const announcementsRouter = Router();

announcementsRouter.use(requireAuth);

announcementsRouter.get(
  '/',
  validateRequest({ query: listAnnouncementsQuerySchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const authUser = req.authUser!;
      const query = listAnnouncementsQuerySchema.parse(req.query);

      const conditions = [];
      let scopedGroups: TimetableScopeGroupSummary[] = [];

      if (authUser.role === 'student') {
        const [studentRow] = await db
          .select({
            groupId: students.groupId,
            groupName: groups.name,
            gradeLevel: groups.gradeLevel,
            academicYear: groups.academicYear,
          })
          .from(students)
          .leftJoin(groups, eq(students.groupId, groups.id))
          .where(eq(students.userId, authUser.id))
          .limit(1);

        if (studentRow?.groupId && studentRow.groupName) {
          scopedGroups = [
            {
              id: studentRow.groupId,
              name: studentRow.groupName,
              gradeLevel: studentRow.gradeLevel ?? '',
              academicYear: studentRow.academicYear ?? '',
            },
          ];
          if (query.groupId) {
            if (query.groupId !== studentRow.groupId) {
              res.status(403).json({ error: 'Access denied for this student group' });
              return;
            }
            conditions.push(eq(announcements.groupId, studentRow.groupId));
          } else {
            conditions.push(
              or(isNull(announcements.groupId), eq(announcements.groupId, studentRow.groupId))!,
            );
          }
        } else {
          if (query.groupId) {
            res.status(403).json({ error: 'Access denied for this student group' });
            return;
          }
          conditions.push(isNull(announcements.groupId));
        }
      } else if (authUser.role === 'parent') {
        const childRows = await db
          .select({
            groupId: students.groupId,
            groupName: groups.name,
            gradeLevel: groups.gradeLevel,
            academicYear: groups.academicYear,
            studentName: users.fullName,
          })
          .from(parentStudents)
          .innerJoin(students, eq(parentStudents.studentId, students.id))
          .innerJoin(users, eq(students.userId, users.id))
          .leftJoin(groups, eq(students.groupId, groups.id))
          .where(eq(parentStudents.parentUserId, authUser.id));

        const allowedGroupIds = new Set<string>();
        const groupMap = new Map<string, TimetableScopeGroupSummary>();

        for (const c of childRows) {
          if (c.groupId && c.groupName) {
            allowedGroupIds.add(c.groupId);
            if (!groupMap.has(c.groupId)) {
              groupMap.set(c.groupId, {
                id: c.groupId,
                name: c.groupName,
                gradeLevel: c.gradeLevel ?? '',
                academicYear: c.academicYear ?? '',
                studentName: c.studentName,
              });
            }
          }
        }
        scopedGroups = Array.from(groupMap.values());

        if (query.groupId) {
          if (!allowedGroupIds.has(query.groupId)) {
            res.status(403).json({ error: 'Access denied for this student group' });
            return;
          }
          conditions.push(eq(announcements.groupId, query.groupId));
        } else if (allowedGroupIds.size > 0) {
          conditions.push(
            or(
              isNull(announcements.groupId),
              inArray(announcements.groupId, Array.from(allowedGroupIds)),
            )!,
          );
        } else {
          conditions.push(isNull(announcements.groupId));
        }
      }

      const isStaff = authUser.role !== 'student' && authUser.role !== 'parent';

      if (isStaff && query.groupId) {
        conditions.push(eq(announcements.groupId, query.groupId));
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

      const [staffGroups, rows, totalRows] = await Promise.all([
        isStaff
          ? db
              .select({
                id: groups.id,
                name: groups.name,
                gradeLevel: groups.gradeLevel,
                academicYear: groups.academicYear,
              })
              .from(groups)
              .orderBy(asc(groups.gradeLevel), asc(groups.name))
          : Promise.resolve(scopedGroups),
        db
          .select({
            id: announcements.id,
            authorId: announcements.authorId,
            authorName: users.fullName,
            authorRole: roles.name,
            groupId: announcements.groupId,
            groupName: groups.name,
            title: announcements.title,
            body: announcements.body,
            createdAt: announcements.createdAt,
          })
          .from(announcements)
          .innerJoin(users, eq(announcements.authorId, users.id))
          .innerJoin(roles, eq(users.roleId, roles.id))
          .leftJoin(groups, eq(announcements.groupId, groups.id))
          .where(whereClause)
          .orderBy(desc(announcements.createdAt))
          .limit(query.limit)
          .offset(query.offset),
        db.select({ total: count() }).from(announcements).where(whereClause),
      ]);

      scopedGroups = staffGroups;

      const items: AnnouncementDto[] = rows.map((row) => ({
        id: row.id,
        authorId: row.authorId,
        authorName: row.authorName,
        authorRole: row.authorRole as UserRole,
        groupId: row.groupId,
        groupName: row.groupName,
        title: row.title,
        body: row.body,
        createdAt: row.createdAt.toISOString(),
      }));

      res.json({
        items,
        total: Number(totalRows[0]?.total ?? 0),
        limit: query.limit,
        offset: query.offset,
        scopedGroups,
      } satisfies AnnouncementsListResponseDto);
    } catch (error) {
      next(error);
    }
  },
);

announcementsRouter.post(
  '/',
  requireRole('admin', 'teacher'),
  validateRequest({ body: createAnnouncementSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const authUser = req.authUser!;
      const input = createAnnouncementSchema.parse(req.body);

      let groupName: string | null = null;
      if (input.groupId) {
        const [groupRow] = await db
          .select({ id: groups.id, name: groups.name })
          .from(groups)
          .where(eq(groups.id, input.groupId))
          .limit(1);
        if (!groupRow) {
          res.status(400).json({ error: 'Selected student group does not exist' });
          return;
        }
        groupName = groupRow.name;
      }

      const created = await db.transaction(async (tx) => {
        const [inserted] = await tx
          .insert(announcements)
          .values({
            authorId: authUser.id,
            groupId: input.groupId ?? null,
            title: input.title,
            body: input.body,
          })
          .returning();

        // Gather target user IDs for notifications
        const targetUserIds = new Set<string>();
        if (input.groupId) {
          const groupStudents = await tx
            .select({ id: students.id, userId: students.userId })
            .from(students)
            .where(eq(students.groupId, input.groupId));

          const studentIds: string[] = [];
          for (const st of groupStudents) {
            studentIds.push(st.id);
            if (st.userId !== authUser.id) targetUserIds.add(st.userId);
          }

          if (studentIds.length > 0) {
            const parentRows = await tx
              .select({ parentUserId: parentStudents.parentUserId })
              .from(parentStudents)
              .where(inArray(parentStudents.studentId, studentIds));
            for (const pr of parentRows) {
              if (pr.parentUserId !== authUser.id) targetUserIds.add(pr.parentUserId);
            }
          }
        } else {
          const activeUsers = await tx
            .select({ id: users.id })
            .from(users)
            .where(and(eq(users.isActive, true), ne(users.id, authUser.id)));
          for (const u of activeUsers) {
            targetUserIds.add(u.id);
          }
        }

        const recipientIds = Array.from(targetUserIds);
        const CHUNK_SIZE = 500;
        for (let i = 0; i < recipientIds.length; i += CHUNK_SIZE) {
          const chunk = recipientIds.slice(i, i + CHUNK_SIZE);
          await tx.insert(notifications).values(
            chunk.map((uid) => ({
              userId: uid,
              type: 'announcement',
              title: input.title,
              body: input.body.slice(0, 140),
              link: '/messages',
              isRead: false,
            })),
          );
        }

        return inserted;
      });

      const dto: AnnouncementDto = {
        id: created.id,
        authorId: authUser.id,
        authorName: authUser.fullName,
        authorRole: authUser.role,
        groupId: created.groupId,
        groupName,
        title: created.title,
        body: created.body,
        createdAt: created.createdAt.toISOString(),
      };

      res.status(201).json({ announcement: dto });
    } catch (error) {
      next(error);
    }
  },
);

announcementsRouter.delete(
  '/:id',
  requireRole('admin', 'teacher'),
  validateRequest({ params: idParamSchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const authUser = req.authUser!;
      const { id } = idParamSchema.parse(req.params);

      const [existing] = await db
        .select({ id: announcements.id, authorId: announcements.authorId })
        .from(announcements)
        .where(eq(announcements.id, id))
        .limit(1);

      if (!existing) {
        res.status(404).json({ error: 'Announcement not found' });
        return;
      }

      if (authUser.role === 'teacher' && existing.authorId !== authUser.id) {
        res.status(403).json({ error: 'Teachers may only delete their own announcements' });
        return;
      }

      await db.delete(announcements).where(eq(announcements.id, id));
      res.json({ ok: true, id });
    } catch (error) {
      next(error);
    }
  },
);
