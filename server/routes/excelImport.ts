import crypto from 'node:crypto';
import { and, eq, or } from 'drizzle-orm';
import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { getDb, type AppDatabase } from '../db.ts';
import {
  PARENTS_TEMPLATE_DEF,
  STUDENTS_TEMPLATE_DEF,
  TEACHERS_TEMPLATE_DEF,
  generateExcelTemplateBuffer,
  parseExcelWorkbookBuffer,
} from '../lib/excelTemplates.ts';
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

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Existing placeholder preserved untouched under R1 scope (password lifecycle is out of scope for R1).
const IMPORTED_USER_PLACEHOLDER_HASH =
  '$2a$12$DummyHashForImportedUserPlaceholderNotDirectlyLoggableWithoutReset123456';

export function isValidUuid(value: string): boolean {
  return UUID_REGEX.test(value.trim());
}

export function parseStudentIdentifiers(raw: unknown): string[] {
  if (raw === null || raw === undefined) {
    return [];
  }
  const text = String(raw).trim();
  if (!text) {
    return [];
  }
  const parts = text
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  return Array.from(new Set(parts));
}

export function formatSafeImportError(err: unknown): string {
  const code = getPgErrorCode(err);
  if (code === '23505') {
    return 'Duplicate username, email, or code';
  }
  if (code === '22P02') {
    return 'Invalid identifier format';
  }
  if (code === '23503') {
    return 'Referenced record does not exist';
  }
  if (code === '22001') {
    return 'One or more field values exceed maximum allowed length';
  }
  return 'Failed to save row due to a database error';
}

function deriveSafeUsernameBase(raw: string, fallbackPrefix: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_.-]/g, '')
    .slice(0, 48);
  if (cleaned.length >= 3) {
    return cleaned;
  }
  return `${fallbackPrefix}_${crypto.randomUUID().slice(0, 8)}`;
}

async function allocateUniqueUsername(
  tx: AppDatabase,
  preferredBase: string,
  fallbackPrefix: string,
): Promise<string> {
  const base = deriveSafeUsernameBase(preferredBase, fallbackPrefix);
  const [existing] = await tx
    .select({ id: users.id })
    .from(users)
    .where(eq(users.username, base))
    .limit(1);

  if (!existing) {
    return base;
  }

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const suffix = `_${crypto.randomUUID().slice(0, 6)}`;
    const candidate = `${base.slice(0, Math.max(1, 64 - suffix.length))}${suffix}`;
    const [collision] = await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.username, candidate))
      .limit(1);
    if (!collision) {
      return candidate;
    }
  }

  return `${fallbackPrefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

export interface ImportRowDetail {
  row: number;
  name: string;
  status: 'added' | 'duplicate' | 'rejected';
  reason?: string;
  warnings?: string[];
  createdLinks?: number;
  existingLinks?: number;
}

export interface StudentImportResult {
  summary: {
    total: number;
    added: number;
    rejected: number;
    duplicates: number;
  };
  groupName: string;
  details: ImportRowDetail[];
}

export interface TeacherImportResult {
  summary: {
    total: number;
    added: number;
    rejected: number;
    duplicates: number;
  };
  details: ImportRowDetail[];
}

export interface ParentImportResult {
  summary: {
    total: number;
    added: number;
    rejected: number;
    duplicates: number;
    createdParents: number;
    existingParents: number;
    createdLinks: number;
    existingLinks: number;
    missingStudents: number;
  };
  details: ImportRowDetail[];
}

function readCell(raw: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = raw[key];
    if (value !== undefined && value !== null) {
      const text = String(value).trim();
      if (text.length > 0) {
        return text;
      }
    }
  }
  return '';
}

function validateWorkbookColumns(
  rows: Record<string, unknown>[],
  requiredAliases: string[][],
): string | null {
  if (rows.length === 0) {
    return 'Excel file contains no data rows';
  }
  const availableKeys = new Set(Object.keys(rows[0] ?? {}));
  const missingGroups = requiredAliases.filter(
    (aliases) => !aliases.some((alias) => availableKeys.has(alias)),
  );
  if (missingGroups.length > 0) {
    const expected = missingGroups.map((g) => g[0]).join(', ');
    return `Missing required column(s): ${expected}`;
  }
  return null;
}

/**
 * Looks up a student using strictly separated UUID vs studentCode comparisons.
 * Never passes a non-UUID studentCode to the UUID `students.id` column.
 */
export async function findStudentByIdentifier(
  tx: AppDatabase,
  identifier: string,
): Promise<{ id: string; studentCode: string } | null> {
  const token = identifier.trim();
  if (!token) {
    return null;
  }

  const condition = isValidUuid(token)
    ? or(eq(students.studentCode, token), eq(students.id, token))
    : eq(students.studentCode, token);

  const [matched] = await tx
    .select({ id: students.id, studentCode: students.studentCode })
    .from(students)
    .where(condition)
    .limit(1);

  return matched ?? null;
}

export async function importStudentsRows(
  db: AppDatabase,
  group: { id: string; name: string },
  studentRoleId: string,
  rows: Record<string, unknown>[],
): Promise<StudentImportResult> {
  let added = 0;
  let rejected = 0;
  let duplicates = 0;
  const seenCodesInFile = new Set<string>();
  const details: ImportRowDetail[] = [];

  for (let i = 0; i < rows.length; i += 1) {
    const raw = rows[i] ?? {};
    const rowNum = i + 2;
    const name = readCell(raw, ['Student_Name', 'student_name', 'اسم الطالب']);
    const studentNum = readCell(raw, ['Student_Number', 'student_number', 'الرقم الطلابي']);

    if (!name || !studentNum) {
      rejected += 1;
      details.push({
        row: rowNum,
        name: name || `Row ${rowNum}`,
        status: 'rejected',
        reason: 'Missing Student_Name or Student_Number',
      });
      continue;
    }

    if (studentNum.length > 64 || name.length > 150) {
      rejected += 1;
      details.push({
        row: rowNum,
        name: name.slice(0, 150),
        status: 'rejected',
        reason: 'Student_Name or Student_Number exceeds maximum length',
      });
      continue;
    }

    if (seenCodesInFile.has(studentNum)) {
      duplicates += 1;
      details.push({
        row: rowNum,
        name,
        status: 'duplicate',
        reason: `Duplicate student number ${studentNum} in uploaded file`,
      });
      continue;
    }

    try {
      const outcome = await db.transaction(async (tx) => {
        const [existingCode] = await tx
          .select({ id: students.id })
          .from(students)
          .where(eq(students.studentCode, studentNum))
          .limit(1);

        if (existingCode) {
          return { status: 'duplicate' as const };
        }

        const sanitizedCode = studentNum.toLowerCase().replace(/[^a-z0-9]/g, '');
        const uniqueUsername = await allocateUniqueUsername(
          tx as unknown as AppDatabase,
          `stu_${sanitizedCode}_${crypto.randomUUID().slice(0, 4)}`,
          'stu',
        );
        const uniqueEmail = `${uniqueUsername}@schoolhub.local`;

        const [newUser] = await tx
          .insert(users)
          .values({
            roleId: studentRoleId,
            username: uniqueUsername,
            email: uniqueEmail,
            fullName: name,
            passwordHash: IMPORTED_USER_PLACEHOLDER_HASH,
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

        return { status: 'added' as const };
      });

      seenCodesInFile.add(studentNum);

      // Counters updated ONLY after the transaction has successfully committed.
      if (outcome.status === 'duplicate') {
        duplicates += 1;
        details.push({
          row: rowNum,
          name,
          status: 'duplicate',
          reason: `Student number ${studentNum} already exists`,
        });
      } else {
        added += 1;
        details.push({ row: rowNum, name, status: 'added' });
      }
    } catch (err) {
      rejected += 1;
      details.push({
        row: rowNum,
        name,
        status: 'rejected',
        reason: formatSafeImportError(err),
      });
    }
  }

  return {
    summary: { total: rows.length, added, rejected, duplicates },
    groupName: group.name,
    details,
  };
}

export async function importTeachersRows(
  db: AppDatabase,
  teacherRoleId: string,
  rows: Record<string, unknown>[],
): Promise<TeacherImportResult> {
  let added = 0;
  let rejected = 0;
  let duplicates = 0;
  const seenEmailsInFile = new Set<string>();
  const seenEmployeeCodesInFile = new Set<string>();
  const details: ImportRowDetail[] = [];

  for (let i = 0; i < rows.length; i += 1) {
    const raw = rows[i] ?? {};
    const rowNum = i + 2;
    const fullName = readCell(raw, ['Full_Name', 'full_name', 'اسم الأستاذ']);
    const employeeCode =
      readCell(raw, ['Employee_Code', 'employee_code', 'الرقم الوظيفي']) ||
      `TCH-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
    const specialization = readCell(raw, ['Specialization', 'specialization', 'الاختصاص']);
    const rawEmail = readCell(raw, ['Email', 'email', 'البريد الإلكتروني']);
    const email = (rawEmail || `tch_${crypto.randomUUID().slice(0, 8)}@schoolhub.local`).toLowerCase();

    if (!fullName) {
      rejected += 1;
      details.push({
        row: rowNum,
        name: `Row ${rowNum}`,
        status: 'rejected',
        reason: 'Missing Full_Name',
      });
      continue;
    }

    if (rawEmail && !EMAIL_REGEX.test(email)) {
      rejected += 1;
      details.push({
        row: rowNum,
        name: fullName,
        status: 'rejected',
        reason: 'Invalid Email format',
      });
      continue;
    }

    if (seenEmailsInFile.has(email) || seenEmployeeCodesInFile.has(employeeCode)) {
      duplicates += 1;
      details.push({
        row: rowNum,
        name: fullName,
        status: 'duplicate',
        reason: 'Duplicate Email or Employee_Code in uploaded file',
      });
      continue;
    }

    try {
      const outcome = await db.transaction(async (tx) => {
        const [existingUser] = await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.email, email))
          .limit(1);

        if (existingUser) {
          return { status: 'duplicate' as const, reason: 'Email already exists' };
        }

        const [existingTeacherCode] = await tx
          .select({ id: teachers.id })
          .from(teachers)
          .where(eq(teachers.employeeCode, employeeCode))
          .limit(1);

        if (existingTeacherCode) {
          return { status: 'duplicate' as const, reason: 'Employee code already exists' };
        }

        const preferredUsername = email.split('@')[0] ?? '';
        const username = await allocateUniqueUsername(
          tx as unknown as AppDatabase,
          preferredUsername,
          'tch',
        );

        const [newUser] = await tx
          .insert(users)
          .values({
            roleId: teacherRoleId,
            username,
            email,
            fullName,
            passwordHash: IMPORTED_USER_PLACEHOLDER_HASH,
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

        return { status: 'added' as const, reason: undefined };
      });

      seenEmailsInFile.add(email);
      seenEmployeeCodesInFile.add(employeeCode);

      // Counters updated ONLY after transaction commit.
      if (outcome.status === 'duplicate') {
        duplicates += 1;
        details.push({ row: rowNum, name: fullName, status: 'duplicate', reason: outcome.reason });
      } else {
        added += 1;
        details.push({ row: rowNum, name: fullName, status: 'added' });
      }
    } catch (err) {
      rejected += 1;
      details.push({
        row: rowNum,
        name: fullName,
        status: 'rejected',
        reason: formatSafeImportError(err),
      });
    }
  }

  return {
    summary: { total: rows.length, added, rejected, duplicates },
    details,
  };
}

export async function importParentsRows(
  db: AppDatabase,
  parentRoleId: string,
  rows: Record<string, unknown>[],
): Promise<ParentImportResult> {
  let added = 0;
  let rejected = 0;
  let duplicates = 0;
  let createdParents = 0;
  let existingParents = 0;
  let createdLinks = 0;
  let existingLinks = 0;
  let missingStudents = 0;
  const details: ImportRowDetail[] = [];

  for (let i = 0; i < rows.length; i += 1) {
    const raw = rows[i] ?? {};
    const rowNum = i + 2;
    const parentName = readCell(raw, ['Parent_Name', 'parent_name', 'اسم ولي الأمر']);
    const rawEmail = readCell(raw, ['Email', 'email', 'البريد الإلكتروني']);
    const email = (rawEmail || `parent_${crypto.randomUUID().slice(0, 8)}@schoolhub.local`).toLowerCase();
    const rawStudentIdentifier =
      raw.Student_Identifier ?? raw.student_identifier ?? raw['رقم الطالب'] ?? '';
    const studentIdentifiers = parseStudentIdentifiers(rawStudentIdentifier);

    if (!parentName) {
      rejected += 1;
      details.push({
        row: rowNum,
        name: `Row ${rowNum}`,
        status: 'rejected',
        reason: 'Missing Parent_Name',
      });
      continue;
    }

    if (rawEmail && !EMAIL_REGEX.test(email)) {
      rejected += 1;
      details.push({
        row: rowNum,
        name: parentName,
        status: 'rejected',
        reason: 'Invalid Email format',
      });
      continue;
    }

    try {
      const outcome = await db.transaction(async (tx) => {
        const txDb = tx as unknown as AppDatabase;
        let [parentUser] = await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.email, email))
          .limit(1);

        let isNewParent = false;
        if (!parentUser) {
          const preferredUsername = email.split('@')[0] ?? '';
          const username = await allocateUniqueUsername(txDb, preferredUsername, 'parent');
          const [inserted] = await tx
            .insert(users)
            .values({
              roleId: parentRoleId,
              username,
              email,
              fullName: parentName,
              passwordHash: IMPORTED_USER_PLACEHOLDER_HASH,
              preferredLang: 'ar',
              isActive: true,
            })
            .returning({ id: users.id });
          parentUser = inserted;
          isNewParent = true;
        }

        let rowCreatedLinks = 0;
        let rowExistingLinks = 0;
        const rowMissingStudents: string[] = [];

        for (const identifier of studentIdentifiers) {
          const matchedStudent = await findStudentByIdentifier(txDb, identifier);
          if (!matchedStudent) {
            rowMissingStudents.push(identifier);
            continue;
          }

          const [existingLink] = await tx
            .select({ id: parentStudents.id })
            .from(parentStudents)
            .where(
              and(
                eq(parentStudents.parentUserId, parentUser.id),
                eq(parentStudents.studentId, matchedStudent.id),
              ),
            )
            .limit(1);

          if (existingLink) {
            rowExistingLinks += 1;
            continue;
          }

          const insertedLinks = await tx
            .insert(parentStudents)
            .values({
              parentUserId: parentUser.id,
              studentId: matchedStudent.id,
              relationship: 'parent',
            })
            .onConflictDoNothing()
            .returning({ id: parentStudents.id });

          if (insertedLinks.length > 0) {
            rowCreatedLinks += 1;
          } else {
            rowExistingLinks += 1;
          }
        }

        return {
          isNewParent,
          rowCreatedLinks,
          rowExistingLinks,
          rowMissingStudents,
        };
      });

      // All counters updated ONLY after transaction has successfully committed.
      if (outcome.isNewParent) {
        added += 1;
        createdParents += 1;
      } else {
        duplicates += 1;
        existingParents += 1;
      }
      createdLinks += outcome.rowCreatedLinks;
      existingLinks += outcome.rowExistingLinks;
      missingStudents += outcome.rowMissingStudents.length;

      const warnings: string[] = [];
      if (outcome.rowMissingStudents.length > 0) {
        warnings.push(`Student(s) not found: ${outcome.rowMissingStudents.join(', ')}`);
      }

      details.push({
        row: rowNum,
        name: parentName,
        status: outcome.isNewParent ? 'added' : 'duplicate',
        ...(outcome.isNewParent ? {} : { reason: 'Parent email already exists' }),
        ...(warnings.length > 0 ? { warnings } : {}),
        createdLinks: outcome.rowCreatedLinks,
        existingLinks: outcome.rowExistingLinks,
      });
    } catch (err) {
      rejected += 1;
      details.push({
        row: rowNum,
        name: parentName,
        status: 'rejected',
        reason: formatSafeImportError(err),
      });
    }
  }

  return {
    summary: {
      total: rows.length,
      added,
      rejected,
      duplicates,
      createdParents,
      existingParents,
      createdLinks,
      existingLinks,
      missingStudents,
    },
    details,
  };
}

const upload = multer({
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB limit
  fileFilter: (_req: Request, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
    if (
      file.mimetype.includes('sheet') ||
      file.mimetype.includes('excel') ||
      /\.(xlsx|xls)$/i.test(file.originalname)
    ) {
      cb(null, true);
    } else {
      cb(new Error('Only Excel (.xlsx, .xls) files are allowed'));
    }
  },
});

function handleUploadSingleExcel(req: Request, res: Response, next: NextFunction): void {
  upload.single('file')(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    if (err instanceof multer.MulterError) {
      const message =
        err.code === 'LIMIT_FILE_SIZE'
          ? 'Excel file exceeds maximum allowed size (5MB)'
          : 'Invalid file upload request';
      res.status(400).json({ error: message });
      return;
    }
    const message =
      err instanceof Error && err.message === 'Only Excel (.xlsx, .xls) files are allowed'
        ? err.message
        : 'Invalid Excel upload';
    res.status(400).json({ error: message });
  });
}

function parseUploadedRowsOrRespond(
  fileBuffer: Buffer,
  res: Response,
): Record<string, unknown>[] | null {
  try {
    return parseExcelWorkbookBuffer(fileBuffer);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Unable to parse uploaded Excel file';
    res.status(400).json({ error: message });
    return null;
  }
}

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
  handleUploadSingleExcel,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const file = (req as Request & { file?: Express.Multer.File }).file;
      if (!file) {
        res.status(400).json({ error: 'Excel file is required' });
        return;
      }
      const groupId = req.body?.groupId;
      if (!groupId || typeof groupId !== 'string' || !isValidUuid(groupId)) {
        res.status(400).json({ error: 'A valid target group ID (UUID) is required' });
        return;
      }

      const rows = parseUploadedRowsOrRespond(file.buffer, res);
      if (!rows) {
        return;
      }

      const columnError = validateWorkbookColumns(rows, [
        ['Student_Name', 'student_name', 'اسم الطالب'],
        ['Student_Number', 'student_number', 'الرقم الطلابي'],
      ]);
      if (columnError) {
        res.status(400).json({ error: columnError });
        return;
      }

      const db = getDb();
      const [group] = await db
        .select({ id: groups.id, name: groups.name })
        .from(groups)
        .where(eq(groups.id, groupId.trim()))
        .limit(1);
      if (!group) {
        res.status(404).json({ error: 'Selected group does not exist' });
        return;
      }

      const [studentRole] = await db
        .select({ id: roles.id })
        .from(roles)
        .where(eq(roles.name, 'student'))
        .limit(1);
      if (!studentRole) {
        res.status(500).json({ error: 'Student role not configured in database' });
        return;
      }

      const result = await importStudentsRows(db, group, studentRole.id, rows);
      res.json(result);
    } catch (error) {
      next(error);
    }
  },
);

// 3. Import Teachers
excelImportRouter.post(
  '/import/teachers',
  requireRole('admin'),
  handleUploadSingleExcel,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const file = (req as Request & { file?: Express.Multer.File }).file;
      if (!file) {
        res.status(400).json({ error: 'Excel file is required' });
        return;
      }

      const rows = parseUploadedRowsOrRespond(file.buffer, res);
      if (!rows) {
        return;
      }

      const columnError = validateWorkbookColumns(rows, [
        ['Full_Name', 'full_name', 'اسم الأستاذ'],
      ]);
      if (columnError) {
        res.status(400).json({ error: columnError });
        return;
      }

      const db = getDb();
      const [teacherRole] = await db
        .select({ id: roles.id })
        .from(roles)
        .where(eq(roles.name, 'teacher'))
        .limit(1);
      if (!teacherRole) {
        res.status(500).json({ error: 'Teacher role not configured in database' });
        return;
      }

      const result = await importTeachersRows(db, teacherRole.id, rows);
      res.json(result);
    } catch (error) {
      next(error);
    }
  },
);

// 4. Import Parents
excelImportRouter.post(
  '/import/parents',
  requireRole('admin'),
  handleUploadSingleExcel,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const file = (req as Request & { file?: Express.Multer.File }).file;
      if (!file) {
        res.status(400).json({ error: 'Excel file is required' });
        return;
      }

      const rows = parseUploadedRowsOrRespond(file.buffer, res);
      if (!rows) {
        return;
      }

      const columnError = validateWorkbookColumns(rows, [
        ['Parent_Name', 'parent_name', 'اسم ولي الأمر'],
      ]);
      if (columnError) {
        res.status(400).json({ error: columnError });
        return;
      }

      const db = getDb();
      const [parentRole] = await db
        .select({ id: roles.id })
        .from(roles)
        .where(eq(roles.name, 'parent'))
        .limit(1);
      if (!parentRole) {
        res.status(500).json({ error: 'Parent role not configured in database' });
        return;
      }

      const result = await importParentsRows(db, parentRole.id, rows);
      res.json(result);
    } catch (error) {
      next(error);
    }
  },
);
