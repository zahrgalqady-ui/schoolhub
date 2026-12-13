import crypto from 'node:crypto';
import { eq, or } from 'drizzle-orm';
import { Router, type Request, type Response, type NextFunction } from 'express';
import multer from 'multer';
import { getDb } from '../db.ts';
import { getPgErrorCode } from '../lib/pgErrors.ts';
import { requireAuth, requireRole } from '../middleware/auth.ts';
import {
  groups,
  parentStudents,
  roles,
  students,
  teachers,
  users,
} from '../schema.ts';
import {
  PARENTS_TEMPLATE_DEF,
  STUDENTS_TEMPLATE_DEF,
  TEACHERS_TEMPLATE_DEF,
  generateExcelTemplateBuffer,
  parseExcelWorkbookBuffer,
} from '../lib/excelTemplates.ts';

const upload = multer({
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB limit
  fileFilter: (_req: Request, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
    if (
      file.mimetype.includes('sheet') ||
      file.mimetype.includes('excel') ||
      file.originalname.match(/\.(xlsx|xls)$/i)
    ) {
      cb(null, true);
    } else {
      cb(new Error('Only Excel (.xlsx, .xls) files are allowed'));
    }
  },
});

export const excelImportRouter = Router();

excelImportRouter.use(requireAuth);

// 1. Download Templates
excelImportRouter.get('/templates/students', requireRole('admin'), (_req: Request, res: Response) => {
  const buf = generateExcelTemplateBuffer(STUDENTS_TEMPLATE_DEF);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${STUDENTS_TEMPLATE_DEF.filename}"`);
  res.send(buf);
});

excelImportRouter.get('/templates/teachers', requireRole('admin'), (_req: Request, res: Response) => {
  const buf = generateExcelTemplateBuffer(TEACHERS_TEMPLATE_DEF);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${TEACHERS_TEMPLATE_DEF.filename}"`);
  res.send(buf);
});

excelImportRouter.get('/templates/parents', requireRole('admin'), (_req: Request, res: Response) => {
  const buf = generateExcelTemplateBuffer(PARENTS_TEMPLATE_DEF);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${PARENTS_TEMPLATE_DEF.filename}"`);
  res.send(buf);
});

// 2. Import Students
excelImportRouter.post(
  '/import/students',
  requireRole('admin'),
  upload.single('file'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const file = (req as Request & { file?: Express.Multer.File }).file;
      if (!file) {
        res.status(400).json({ error: 'Excel file is required' });
        return;
      }
      const groupId = req.body?.groupId;
      if (!groupId || typeof groupId !== 'string') {
        res.status(400).json({ error: 'Target group ID is required' });
        return;
      }

      const db = getDb();
      const [group] = await db.select({ id: groups.id, name: groups.name }).from(groups).where(eq(groups.id, groupId)).limit(1);
      if (!group) {
        res.status(404).json({ error: 'Selected group does not exist' });
        return;
      }

      const [studentRole] = await db.select({ id: roles.id }).from(roles).where(eq(roles.name, 'student')).limit(1);
      if (!studentRole) {
        res.status(500).json({ error: 'Student role not configured in database' });
        return;
      }

      const rows = parseExcelWorkbookBuffer(file.buffer);
      let added = 0;
      let rejected = 0;
      let duplicates = 0;
      const details: Array<{ row: number; name: string; status: 'added' | 'duplicate' | 'rejected'; reason?: string }> = [];

      for (let i = 0; i < rows.length; i += 1) {
        const raw = rows[i] ?? {};
        const name = String(raw.Student_Name ?? raw.student_name ?? raw['اسم الطالب'] ?? '').trim();
        const studentNum = String(raw.Student_Number ?? raw.student_number ?? raw['الرقم الطلابي'] ?? '').trim();

        if (!name || !studentNum) {
          rejected += 1;
          details.push({ row: i + 2, name: name || `Row ${i + 2}`, status: 'rejected', reason: 'Missing Student_Name or Student_Number' });
          continue;
        }

        try {
          const [existingCode] = await db.select({ id: students.id }).from(students).where(eq(students.studentCode, studentNum)).limit(1);
          if (existingCode) {
            duplicates += 1;
            details.push({ row: i + 2, name, status: 'duplicate', reason: `Student number ${studentNum} already exists` });
            continue;
          }

          const uniqueUsername = `stu_${studentNum.toLowerCase().replace(/[^a-z0-9]/g, '')}_${crypto.randomUUID().slice(0, 4)}`;
          const uniqueEmail = `${uniqueUsername}@schoolhub.local`;
          const passwordHash = '$2a$12$DummyHashForImportedUserPlaceholderNotDirectlyLoggableWithoutReset123456';

          await db.transaction(async (tx) => {
            const [newUser] = await tx
              .insert(users)
              .values({
                roleId: studentRole.id,
                username: uniqueUsername,
                email: uniqueEmail,
                fullName: name,
                passwordHash,
                preferredLang: 'ar',
                isActive: true,
              })
              .returning({ id: users.id });

            await tx.insert(students).values({
              userId: newUser.id,
              groupId: group.id,
              studentCode: studentNum,
              dateOfBirth: null,
            });
          });

          added += 1;
          details.push({ row: i + 2, name, status: 'added' });
        } catch (err) {
          rejected += 1;
          details.push({ row: i + 2, name, status: 'rejected', reason: getPgErrorCode(err) === '23505' ? 'Duplicate username/email/code' : String(err) });
        }
      }

      res.json({
        summary: { total: rows.length, added, rejected, duplicates },
        groupName: group.name,
        details,
      });
    } catch (error) {
      next(error);
    }
  },
);

// 3. Import Teachers
excelImportRouter.post(
  '/import/teachers',
  requireRole('admin'),
  upload.single('file'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const file = (req as Request & { file?: Express.Multer.File }).file;
      if (!file) {
        res.status(400).json({ error: 'Excel file is required' });
        return;
      }

      const db = getDb();
      const [teacherRole] = await db.select({ id: roles.id }).from(roles).where(eq(roles.name, 'teacher')).limit(1);
      if (!teacherRole) {
        res.status(500).json({ error: 'Teacher role not configured in database' });
        return;
      }

      const rows = parseExcelWorkbookBuffer(file.buffer);
      let added = 0;
      let rejected = 0;
      let duplicates = 0;
      const details: Array<{ row: number; name: string; status: 'added' | 'duplicate' | 'rejected'; reason?: string }> = [];

      for (let i = 0; i < rows.length; i += 1) {
        const raw = rows[i] ?? {};
        const fullName = String(raw.Full_Name ?? raw.full_name ?? raw['اسم الأستاذ'] ?? '').trim();
        const employeeCode = String(raw.Employee_Code ?? raw.employee_code ?? raw['الرقم الوظيفي'] ?? `TCH-${crypto.randomUUID().slice(0, 6).toUpperCase()}`).trim();
        const specialization = String(raw.Specialization ?? raw.specialization ?? raw['الاختصاص'] ?? '').trim();
        const email = String(raw.Email ?? raw.email ?? raw['البريد الإلكتروني'] ?? `tch_${crypto.randomUUID().slice(0, 6)}@schoolhub.local`).trim().toLowerCase();

        if (!fullName) {
          rejected += 1;
          details.push({ row: i + 2, name: `Row ${i + 2}`, status: 'rejected', reason: 'Missing Full_Name' });
          continue;
        }

        try {
          const [existingUser] = await db.select({ id: users.id }).from(users).where(or(eq(users.email, email), eq(users.username, email))).limit(1);
          if (existingUser) {
            duplicates += 1;
            details.push({ row: i + 2, name: fullName, status: 'duplicate', reason: 'Email or username already exists' });
            continue;
          }

          const username = email.split('@')[0] ?? `tch_${crypto.randomUUID().slice(0, 6)}`;
          const passwordHash = '$2a$12$DummyHashForImportedUserPlaceholderNotDirectlyLoggableWithoutReset123456';

          await db.transaction(async (tx) => {
            const [newUser] = await tx
              .insert(users)
              .values({
                roleId: teacherRole.id,
                username,
                email,
                fullName,
                passwordHash,
                preferredLang: 'ar',
                isActive: true,
              })
              .returning({ id: users.id });

            await tx.insert(teachers).values({
              userId: newUser.id,
              employeeCode,
              specialization: specialization || null,
              phone: null,
            });
          });

          added += 1;
          details.push({ row: i + 2, name: fullName, status: 'added' });
        } catch (err) {
          rejected += 1;
          details.push({ row: i + 2, name: fullName, status: 'rejected', reason: String(err) });
        }
      }

      res.json({
        summary: { total: rows.length, added, rejected, duplicates },
        details,
      });
    } catch (error) {
      next(error);
    }
  },
);

// 4. Import Parents
excelImportRouter.post(
  '/import/parents',
  requireRole('admin'),
  upload.single('file'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const file = (req as Request & { file?: Express.Multer.File }).file;
      if (!file) {
        res.status(400).json({ error: 'Excel file is required' });
        return;
      }

      const db = getDb();
      const [parentRole] = await db.select({ id: roles.id }).from(roles).where(eq(roles.name, 'parent')).limit(1);
      if (!parentRole) {
        res.status(500).json({ error: 'Parent role not configured in database' });
        return;
      }

      const rows = parseExcelWorkbookBuffer(file.buffer);
      let added = 0;
      let rejected = 0;
      let duplicates = 0;
      const details: Array<{ row: number; name: string; status: 'added' | 'duplicate' | 'rejected'; reason?: string }> = [];

      for (let i = 0; i < rows.length; i += 1) {
        const raw = rows[i] ?? {};
        const parentName = String(raw.Parent_Name ?? raw.parent_name ?? raw['اسم ولي الأمر'] ?? '').trim();
        const email = String(raw.Email ?? raw.email ?? raw['البريد الإلكتروني'] ?? `parent_${crypto.randomUUID().slice(0, 6)}@schoolhub.local`).trim().toLowerCase();
        const studentIdentifier = String(raw.Student_Identifier ?? raw.student_identifier ?? raw['رقم الطالب'] ?? '').trim();

        if (!parentName) {
          rejected += 1;
          details.push({ row: i + 2, name: `Row ${i + 2}`, status: 'rejected', reason: 'Missing Parent_Name' });
          continue;
        }

        try {
          let [parentUser] = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);

          await db.transaction(async (tx) => {
            if (!parentUser) {
              const username = email.split('@')[0] ?? `parent_${crypto.randomUUID().slice(0, 6)}`;
              const passwordHash = '$2a$12$DummyHashForImportedUserPlaceholderNotDirectlyLoggableWithoutReset123456';
              const [inserted] = await tx
                .insert(users)
                .values({
                  roleId: parentRole.id,
                  username,
                  email,
                  fullName: parentName,
                  passwordHash,
                  preferredLang: 'ar',
                  isActive: true,
                })
                .returning({ id: users.id });
              parentUser = inserted;
              added += 1;
            } else {
              duplicates += 1;
            }

            if (studentIdentifier && parentUser) {
              const [matchedStudent] = await tx
                .select({ id: students.id })
                .from(students)
                .where(or(eq(students.studentCode, studentIdentifier), eq(students.id, studentIdentifier)))
                .limit(1);

              if (matchedStudent) {
                await tx
                  .insert(parentStudents)
                  .values({
                    parentUserId: parentUser.id,
                    studentId: matchedStudent.id,
                    relationship: 'parent',
                  })
                  .onConflictDoNothing();
              }
            }
          });

          details.push({ row: i + 2, name: parentName, status: parentUser ? 'added' : 'duplicate' });
        } catch (err) {
          rejected += 1;
          details.push({ row: i + 2, name: parentName, status: 'rejected', reason: String(err) });
        }
      }

      res.json({
        summary: { total: rows.length, added, rejected, duplicates },
        details,
      });
    } catch (error) {
      next(error);
    }
  },
);
