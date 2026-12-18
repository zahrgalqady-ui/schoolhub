import path from 'node:path';
import { pathToFileURL } from 'node:url';
import bcrypt from 'bcryptjs';
import { and, eq, or, sql } from 'drizzle-orm';
import {
  ensureBaseRoles,
  getDb,
  getRawSqlClient,
  isDbDetached,
  type AppDatabase,
} from './db.ts';
import { env } from './env.ts';
import {
  academicYears,
  announcements,
  attendance,
  canteenItems,
  groups,
  lessonFiles,
  lessons,
  messages,
  notifications,
  parentStudents,
  periods,
  roles,
  rooms,
  schoolInvoices,
  studentGrades,
  studentPickups,
  students,
  subjects,
  teachers,
  teacherSubstitutions,
  teacherSubjects,
  timetableEntries,
  users,
} from './schema.ts';

export const MIN_SEED_PASSWORD_LENGTH = 8;

export interface SeedPolicyInput {
  nodeEnv: string;
  hasDatabaseUrl: boolean;
  dbDetached: boolean;
  allowDevSeed: string | undefined;
}

export type SeedDenyReason =
  | 'PRODUCTION_SEED_FORBIDDEN'
  | 'NON_DEVELOPMENT_ENVIRONMENT'
  | 'EXPLICIT_SEED_FLAG_REQUIRED'
  | 'DATABASE_NOT_CONFIGURED'
  | 'INVALID_SEED_ADMIN_PASSWORD'
  | 'INVALID_SEED_DEMO_PASSWORD';

export type SeedPolicyResult =
  | {
      allowed: true;
      reason: 'ALLOWED';
      message: string;
    }
  | {
      allowed: false;
      reason: Exclude<SeedDenyReason, 'INVALID_SEED_ADMIN_PASSWORD' | 'INVALID_SEED_DEMO_PASSWORD'>;
      message: string;
    };

export class SeedPolicyError extends Error {
  readonly reason: SeedDenyReason;

  constructor(reason: SeedDenyReason, message: string) {
    super(message);
    this.name = 'SeedPolicyError';
    this.reason = reason;
  }
}

export function evaluateSeedExecutionPolicy(input: SeedPolicyInput): SeedPolicyResult {
  if (input.nodeEnv === 'production') {
    return {
      allowed: false,
      reason: 'PRODUCTION_SEED_FORBIDDEN',
      message: 'Database seeding is forbidden in production.',
    };
  }

  if (input.nodeEnv !== 'development') {
    return {
      allowed: false,
      reason: 'NON_DEVELOPMENT_ENVIRONMENT',
      message: `Database seeding is forbidden when NODE_ENV="${input.nodeEnv}".`,
    };
  }

  if (String(input.allowDevSeed ?? '').trim().toLowerCase() !== 'true') {
    return {
      allowed: false,
      reason: 'EXPLICIT_SEED_FLAG_REQUIRED',
      message: 'Development database seeding requires ALLOW_DEV_SEED=true.',
    };
  }

  if (!input.hasDatabaseUrl || input.dbDetached) {
    return {
      allowed: false,
      reason: 'DATABASE_NOT_CONFIGURED',
      message: 'DATABASE_URL is not configured or database connection is detached.',
    };
  }

  return {
    allowed: true,
    reason: 'ALLOWED',
    message: 'Development database seeding explicitly authorized.',
  };
}

export function validateSeedPassword(
  rawPassword: string | undefined,
  kind: 'admin' | 'demo',
): string {
  const trimmed = (rawPassword ?? '').trim();
  const reason: SeedDenyReason =
    kind === 'admin' ? 'INVALID_SEED_ADMIN_PASSWORD' : 'INVALID_SEED_DEMO_PASSWORD';
  const envVarName = kind === 'admin' ? 'ADMIN_PASSWORD' : 'SEED_DEMO_PASSWORD';

  if (!trimmed) {
    throw new SeedPolicyError(
      reason,
      `${envVarName} is required for seeding (hardcoded or fallback passwords are forbidden).`,
    );
  }

  if (trimmed.length < MIN_SEED_PASSWORD_LENGTH || trimmed.length > 128) {
    throw new SeedPolicyError(
      reason,
      `${envVarName} must be between ${MIN_SEED_PASSWORD_LENGTH} and 128 characters.`,
    );
  }

  return trimmed;
}

export interface SeedAdminDeps {
  findExistingAdmin: () => Promise<{ id: string } | null>;
  insertAdmin: (values: {
    roleId: string;
    username: string;
    email: string;
    passwordHash: string;
    fullName: string;
    preferredLang: 'en' | 'ar';
    isActive: boolean;
  }) => Promise<{ id: string }>;
  adminRoleId: string;
  adminUsername: string;
  adminEmail: string;
  adminPassword: string | undefined;
}

export async function ensureSeedAdmin(deps: SeedAdminDeps): Promise<{
  id: string;
  created: boolean;
}> {
  const existingAdmin = await deps.findExistingAdmin();
  if (existingAdmin) {
    // R0-B: Preserve existing admin untouched (never overwrite passwordHash, isActive, role, or profile).
    return { id: existingAdmin.id, created: false };
  }

  const validAdminPassword = validateSeedPassword(deps.adminPassword, 'admin');
  const adminPasswordHash = await bcrypt.hash(validAdminPassword, 12);

  const inserted = await deps.insertAdmin({
    roleId: deps.adminRoleId,
    username: deps.adminUsername,
    email: deps.adminEmail,
    passwordHash: adminPasswordHash,
    fullName: 'School Administrator',
    preferredLang: 'en',
    isActive: true,
  });

  return { id: inserted.id, created: true };
}

export interface SeedExecutionOptions {
  nodeEnv?: string;
  hasDatabaseUrl?: boolean;
  dbDetached?: boolean;
  allowDevSeed?: string | undefined;
  adminPassword?: string | undefined;
  demoPassword?: string | undefined;
  adminUsername?: string;
  adminEmail?: string;
  dbProvider?: () => AppDatabase;
  ensureRoles?: () => Promise<void>;
}

export async function seed(options?: SeedExecutionOptions): Promise<void> {
  const nodeEnv = options?.nodeEnv ?? env.nodeEnv;
  const hasDatabaseUrl = options?.hasDatabaseUrl ?? Boolean(env.databaseUrl);
  const effectiveDetached = options?.dbDetached ?? isDbDetached();
  const allowDevSeed =
    options && 'allowDevSeed' in options ? options.allowDevSeed : process.env.ALLOW_DEV_SEED;

  const policy = evaluateSeedExecutionPolicy({
    nodeEnv,
    hasDatabaseUrl,
    dbDetached: effectiveDetached,
    allowDevSeed,
  });

  if (!policy.allowed) {
    throw new SeedPolicyError(policy.reason, policy.message);
  }

  console.info('[SchoolHub Seed] Starting explicitly authorized development database seeding...');

  const db = (options?.dbProvider ?? getDb)();
  const ensureRolesFn = options?.ensureRoles ?? ensureBaseRoles;

  // 1. Ensure base roles only (never automatically apply DDL migrations during seed).
  await ensureRolesFn();

  const roleRows = await db.select().from(roles);
  const roleMap = new Map(roleRows.map((r) => [r.name, r.id]));
  const adminRoleId = roleMap.get('admin')!;
  const teacherRoleId = roleMap.get('teacher')!;
  const studentRoleId = roleMap.get('student')!;
  const parentRoleId = roleMap.get('parent')!;

  const adminEmail = options?.adminEmail ?? env.adminEmail;
  const adminUsername = options?.adminUsername ?? env.adminUsername;
  const adminPassword =
    options && 'adminPassword' in options ? options.adminPassword : env.adminPassword;
  const demoPassword =
    options && 'demoPassword' in options ? options.demoPassword : process.env.SEED_DEMO_PASSWORD;

  // 2. Initial Admin (create only if absent; never modify existing admin credentials/state)
  const adminResult = await ensureSeedAdmin({
    adminRoleId,
    adminUsername,
    adminEmail,
    adminPassword,
    findExistingAdmin: async () => {
      const [existing] = await db
        .select({ id: users.id })
        .from(users)
        .where(
          or(
            eq(users.roleId, adminRoleId),
            eq(users.username, adminUsername),
            eq(users.email, adminEmail),
          ),
        )
        .limit(1);
      return existing ?? null;
    },
    insertAdmin: async (values) => {
      const [inserted] = await db
        .insert(users)
        .values(values)
        .returning({ id: users.id });
      return inserted;
    },
  });

  const adminUser = { id: adminResult.id };
  if (adminResult.created) {
    console.info(`[SchoolHub Seed] Created administrator (${adminUsername} / ${adminEmail})`);
  } else {
    console.info(`[SchoolHub Seed] Existing administrator (${adminUsername}) preserved untouched.`);
  }

  const validDemoPassword = validateSeedPassword(demoPassword, 'demo');
  const sharedPasswordHash = await bcrypt.hash(validDemoPassword, 10);

  // 3. Academic Year (2026-2027)
  let [currentYear] = await db
    .select()
    .from(academicYears)
    .where(eq(academicYears.name, '2026-2027'))
    .limit(1);

  if (!currentYear) {
    const [insertedYear] = await db
      .insert(academicYears)
      .values({
        name: '2026-2027',
        startDate: '2026-09-01',
        endDate: '2027-06-30',
        isCurrent: true,
        weekDays: ['sun', 'mon', 'tue', 'wed', 'thu'],
      })
      .returning();
    currentYear = insertedYear;
    console.info('[SchoolHub Seed] Created academic year 2026-2027 (Sun-Thu)');
  }

  // 4. Rooms
  const roomDefinitions = [
    { name: 'Room 101', building: 'Building A', capacity: 32 },
    { name: 'Room 102', building: 'Building A', capacity: 30 },
    { name: 'Science Lab', building: 'Building B', capacity: 28 },
    { name: 'Computer Lab', building: 'Building C', capacity: 26 },
  ];

  for (const r of roomDefinitions) {
    await db.insert(rooms).values(r).onConflictDoNothing({ target: rooms.name });
  }
  const roomRows = await db.select().from(rooms);
  const roomMap = new Map(roomRows.map((r) => [r.name, r.id]));
  console.info(`[SchoolHub Seed] Verified ${roomRows.length} rooms.`);

  // 5. Periods
  const periodDefinitions = [
    { orderIndex: 1, label: 'Period 1', labelAr: 'الحصة الأولى', startTime: '08:00', endTime: '08:45', isBreak: false },
    { orderIndex: 2, label: 'Period 2', labelAr: 'الحصة الثانية', startTime: '08:50', endTime: '09:35', isBreak: false },
    { orderIndex: 3, label: 'Morning Break', labelAr: 'الفسحة الصباحية', startTime: '09:35', endTime: '09:55', isBreak: true },
    { orderIndex: 4, label: 'Period 3', labelAr: 'الحصة الثالثة', startTime: '10:00', endTime: '10:45', isBreak: false },
    { orderIndex: 5, label: 'Period 4', labelAr: 'الحصة الرابعة', startTime: '10:50', endTime: '11:35', isBreak: false },
    { orderIndex: 6, label: 'Period 5', labelAr: 'الحصة الخامسة', startTime: '11:40', endTime: '12:25', isBreak: false },
  ];

  for (const p of periodDefinitions) {
    await db.insert(periods).values(p).onConflictDoNothing({ target: periods.orderIndex });
  }
  const periodRows = await db.select().from(periods).orderBy(periods.orderIndex);
  const periodMap = new Map(periodRows.map((p) => [p.orderIndex, p.id]));
  console.info(`[SchoolHub Seed] Verified ${periodRows.length} periods.`);

  // 6. Subjects
  const subjectDefinitions = [
    { name: 'Mathematics', nameAr: 'الرياضيات', code: 'MATH101', color: '#2563EB' },
    { name: 'Physics', nameAr: 'الفيزياء', code: 'PHYS101', color: '#059669' },
    { name: 'Chemistry', nameAr: 'الكيمياء', code: 'CHEM101', color: '#0D9488' },
    { name: 'Biology', nameAr: 'الأحياء', code: 'BIO101', color: '#16A34A' },
    { name: 'Arabic Language', nameAr: 'اللغة العربية', code: 'ARAB101', color: '#D97706' },
    { name: 'English Language', nameAr: 'اللغة الإنجليزية', code: 'ENG101', color: '#9333EA' },
    { name: 'Computer Science', nameAr: 'علوم الحاسب', code: 'CS101', color: '#4F46E5' },
    { name: 'History', nameAr: 'التاريخ', code: 'HIST101', color: '#E11D48' },
  ];

  for (const s of subjectDefinitions) {
    await db.insert(subjects).values(s).onConflictDoNothing({ target: subjects.code });
  }
  const subjectRows = await db.select().from(subjects);
  const subjectMap = new Map(subjectRows.map((s) => [s.code, s.id]));
  console.info(`[SchoolHub Seed] Verified ${subjectRows.length} subjects.`);

  // 7. Student Groups
  const groupDefinitions = [
    { name: 'Grade 10 - Section A', gradeLevel: 'Grade 10', academicYearId: currentYear.id, academicYear: '2026-2027' },
    { name: 'Grade 10 - Section B', gradeLevel: 'Grade 10', academicYearId: currentYear.id, academicYear: '2026-2027' },
    { name: 'Grade 11 - Section A', gradeLevel: 'Grade 11', academicYearId: currentYear.id, academicYear: '2026-2027' },
  ];

  for (const g of groupDefinitions) {
    const existing = await db
      .select({ id: groups.id })
      .from(groups)
      .where(and(eq(groups.name, g.name), eq(groups.academicYear, g.academicYear)))
      .limit(1);
    if (existing.length === 0) {
      await db.execute(sql`
        INSERT INTO schoolhub.groups (name, grade_level, academic_year_id, academic_year)
        VALUES (${g.name}, ${g.gradeLevel}, ${g.academicYearId}, ${g.academicYear})
      `);
    }
  }
  const groupRows = await db
    .select({
      id: groups.id,
      name: groups.name,
    })
    .from(groups);
  const groupMap = new Map(groupRows.map((g) => [g.name, g.id]));
  console.info(`[SchoolHub Seed] Verified ${groupRows.length} student groups.`);

  // 8. Teachers
  const teacherDefinitions = [
    { fullName: 'Layla Hassan', username: 'layla.hassan', email: 'layla.hassan@schoolhub.edu', employeeCode: 'TCH-1001', specialization: 'Pure Mathematics', phone: '+966 50 111 0001', subjects: ['MATH101'] },
    { fullName: 'Omar Mansour', username: 'omar.mansour', email: 'omar.mansour@schoolhub.edu', employeeCode: 'TCH-1002', specialization: 'Physics', phone: '+966 50 111 0002', subjects: ['PHYS101'] },
    { fullName: 'Fatimah Al-Zahrani', username: 'fatimah.zahrani', email: 'fatimah.zahrani@schoolhub.edu', employeeCode: 'TCH-1003', specialization: 'Chemistry & Biology', phone: '+966 50 111 0003', subjects: ['CHEM101', 'BIO101'] },
    { fullName: 'Tariq Al-Hashimi', username: 'tariq.hashimi', email: 'tariq.hashimi@schoolhub.edu', employeeCode: 'TCH-1004', specialization: 'Arabic Literature', phone: '+966 50 111 0004', subjects: ['ARAB101', 'HIST101'] },
    { fullName: 'Sarah Jenkins', username: 'sarah.jenkins', email: 'sarah.jenkins@schoolhub.edu', employeeCode: 'TCH-1005', specialization: 'English Language', phone: '+966 50 111 0005', subjects: ['ENG101'] },
    { fullName: 'Zaid Al-Qadi', username: 'zaid.qadi', email: 'zaid.qadi@schoolhub.edu', employeeCode: 'TCH-1006', specialization: 'Computer Science', phone: '+966 50 111 0006', subjects: ['CS101'] },
  ];

  const teacherIdMap = new Map<string, string>(); // employeeCode -> teachers.id

  for (const t of teacherDefinitions) {
    let [u] = await db
      .select({ id: users.id })
      .from(users)
      .where(or(eq(users.username, t.username), eq(users.email, t.email)))
      .limit(1);
    if (!u) {
      const [newU] = await db
        .insert(users)
        .values({
          roleId: teacherRoleId,
          username: t.username,
          email: t.email,
          fullName: t.fullName,
          passwordHash: sharedPasswordHash,
          preferredLang: 'ar',
          isActive: true,
        })
        .returning({ id: users.id });
      u = newU;
    }

    let [tch] = await db.select({ id: teachers.id }).from(teachers).where(eq(teachers.employeeCode, t.employeeCode)).limit(1);
    if (!tch) {
      const [newTch] = await db
        .insert(teachers)
        .values({
          userId: u.id,
          employeeCode: t.employeeCode,
          specialization: t.specialization,
          phone: t.phone,
        })
        .returning({ id: teachers.id });
      tch = newTch;
    }
    teacherIdMap.set(t.employeeCode, tch.id);

    // Link subjects
    for (const code of t.subjects) {
      const subId = subjectMap.get(code);
      if (subId) {
        await db
          .insert(teacherSubjects)
          .values({ teacherId: tch.id, subjectId: subId })
          .onConflictDoNothing();
      }
    }
  }
  console.info(`[SchoolHub Seed] Verified ${teacherDefinitions.length} teachers and subject assignments.`);

  // 9. Students & Parents
  const studentDefinitions = [
    { fullName: 'Youssef Kareem', username: 'youssef.kareem', email: 'youssef.kareem@schoolhub.edu', studentCode: 'STU-1001', groupName: 'Grade 10 - Section A', dob: '2010-04-12' },
    { fullName: 'Noura Al-Qahtani', username: 'noura.qahtani', email: 'noura.qahtani@schoolhub.edu', studentCode: 'STU-1002', groupName: 'Grade 10 - Section A', dob: '2010-08-25' },
    { fullName: 'Tariq Al-Mansoor', username: 'tariq.mansoor', email: 'tariq.mansoor@schoolhub.edu', studentCode: 'STU-1003', groupName: 'Grade 10 - Section B', dob: '2010-01-15' },
    { fullName: 'Reem Al-Ghamdi', username: 'reem.ghamdi', email: 'reem.ghamdi@schoolhub.edu', studentCode: 'STU-1004', groupName: 'Grade 10 - Section B', dob: '2010-06-30' },
    { fullName: 'Bilal Al-Sabah', username: 'bilal.sabah', email: 'bilal.sabah@schoolhub.edu', studentCode: 'STU-1005', groupName: 'Grade 11 - Section A', dob: '2009-11-04' },
  ];

  const studentIdMap = new Map<string, string>(); // studentCode -> students.id

  for (const st of studentDefinitions) {
    let [u] = await db
      .select({ id: users.id })
      .from(users)
      .where(or(eq(users.username, st.username), eq(users.email, st.email)))
      .limit(1);
    if (!u) {
      const [newU] = await db
        .insert(users)
        .values({
          roleId: studentRoleId,
          username: st.username,
          email: st.email,
          fullName: st.fullName,
          passwordHash: sharedPasswordHash,
          preferredLang: 'ar',
          isActive: true,
        })
        .returning({ id: users.id });
      u = newU;
    }

    let [stud] = await db.select({ id: students.id }).from(students).where(eq(students.studentCode, st.studentCode)).limit(1);
    if (!stud) {
      const [newStud] = await db
        .insert(students)
        .values({
          userId: u.id,
          groupId: groupMap.get(st.groupName) ?? null,
          studentCode: st.studentCode,
          dateOfBirth: st.dob,
        })
        .returning({ id: students.id });
      stud = newStud;
    }
    studentIdMap.set(st.studentCode, stud.id);
  }

  // Parents
  const parentDefinitions = [
    { fullName: 'Kareem Youssef (Parent)', username: 'parent.kareem', email: 'parent.kareem@schoolhub.edu', childrenCodes: ['STU-1001'] },
    { fullName: 'Salma Al-Qahtani (Parent)', username: 'parent.salma', email: 'parent.salma@schoolhub.edu', childrenCodes: ['STU-1002'] },
  ];

  for (const p of parentDefinitions) {
    let [u] = await db
      .select({ id: users.id })
      .from(users)
      .where(or(eq(users.username, p.username), eq(users.email, p.email)))
      .limit(1);
    if (!u) {
      const [newU] = await db
        .insert(users)
        .values({
          roleId: parentRoleId,
          username: p.username,
          email: p.email,
          fullName: p.fullName,
          passwordHash: sharedPasswordHash,
          preferredLang: 'ar',
          isActive: true,
        })
        .returning({ id: users.id });
      u = newU;
    }

    for (const code of p.childrenCodes) {
      const sId = studentIdMap.get(code);
      if (sId) {
        await db
          .insert(parentStudents)
          .values({ parentUserId: u.id, studentId: sId, relationship: 'parent' })
          .onConflictDoNothing();
      }
    }
  }
  console.info(`[SchoolHub Seed] Verified ${studentDefinitions.length} students and parent relationships.`);

  // 10. Weekly Timetable Entries (Conflict-Free Grid)
  const g10A = groupMap.get('Grade 10 - Section A')!;
  const g10B = groupMap.get('Grade 10 - Section B')!;
  const g11A = groupMap.get('Grade 11 - Section A')!;

  const tLayla = teacherIdMap.get('TCH-1001')!; // Math
  const tOmar = teacherIdMap.get('TCH-1002')!; // Physics
  const tFatimah = teacherIdMap.get('TCH-1003')!; // Chem & Bio
  const tTariq = teacherIdMap.get('TCH-1004')!; // Arab & Hist
  const tSarah = teacherIdMap.get('TCH-1005')!; // English
  const tZaid = teacherIdMap.get('TCH-1006')!; // CS

  const r101 = roomMap.get('Room 101')!;
  const r102 = roomMap.get('Room 102')!;
  const rSci = roomMap.get('Science Lab')!;
  const rComp = roomMap.get('Computer Lab')!;

  const subMath = subjectMap.get('MATH101')!;
  const subPhys = subjectMap.get('PHYS101')!;
  const subChem = subjectMap.get('CHEM101')!;
  const subArab = subjectMap.get('ARAB101')!;
  const subEng = subjectMap.get('ENG101')!;
  const subCs = subjectMap.get('CS101')!;

  const p1 = periodMap.get(1)!;
  const p2 = periodMap.get(2)!;
  const p4 = periodMap.get(4)!;

  // Conflict-free grid for Sunday to Thursday
  const timetableSlots = [
    // Sunday
    { groupId: g10A, day: 'sun', periodId: p1, subjectId: subMath, teacherId: tLayla, roomId: r101 },
    { groupId: g10A, day: 'sun', periodId: p2, subjectId: subPhys, teacherId: tOmar, roomId: rSci },
    { groupId: g10A, day: 'sun', periodId: p4, subjectId: subArab, teacherId: tTariq, roomId: r101 },
    { groupId: g10B, day: 'sun', periodId: p1, subjectId: subArab, teacherId: tTariq, roomId: r102 },
    { groupId: g10B, day: 'sun', periodId: p2, subjectId: subMath, teacherId: tLayla, roomId: r102 },
    { groupId: g10B, day: 'sun', periodId: p4, subjectId: subCs, teacherId: tZaid, roomId: rComp },
    { groupId: g11A, day: 'sun', periodId: p1, subjectId: subCs, teacherId: tZaid, roomId: rComp },
    { groupId: g11A, day: 'sun', periodId: p2, subjectId: subChem, teacherId: tFatimah, roomId: r101 },
    { groupId: g11A, day: 'sun', periodId: p4, subjectId: subEng, teacherId: tSarah, roomId: r102 },

    // Monday
    { groupId: g10A, day: 'mon', periodId: p1, subjectId: subEng, teacherId: tSarah, roomId: r101 },
    { groupId: g10A, day: 'mon', periodId: p2, subjectId: subMath, teacherId: tLayla, roomId: r101 },
    { groupId: g10A, day: 'mon', periodId: p4, subjectId: subCs, teacherId: tZaid, roomId: rComp },
    { groupId: g10B, day: 'mon', periodId: p1, subjectId: subChem, teacherId: tFatimah, roomId: rSci },
    { groupId: g10B, day: 'mon', periodId: p2, subjectId: subEng, teacherId: tSarah, roomId: r102 },
    { groupId: g10B, day: 'mon', periodId: p4, subjectId: subMath, teacherId: tLayla, roomId: r102 },
    { groupId: g11A, day: 'mon', periodId: p1, subjectId: subPhys, teacherId: tOmar, roomId: r102 },
    { groupId: g11A, day: 'mon', periodId: p2, subjectId: subCs, teacherId: tZaid, roomId: rComp },
    { groupId: g11A, day: 'mon', periodId: p4, subjectId: subArab, teacherId: tTariq, roomId: r101 },

    // Tuesday
    { groupId: g10A, day: 'tue', periodId: p1, subjectId: subPhys, teacherId: tOmar, roomId: rSci },
    { groupId: g10A, day: 'tue', periodId: p2, subjectId: subChem, teacherId: tFatimah, roomId: r101 },
    { groupId: g10B, day: 'tue', periodId: p1, subjectId: subMath, teacherId: tLayla, roomId: r102 },
    { groupId: g10B, day: 'tue', periodId: p2, subjectId: subArab, teacherId: tTariq, roomId: r102 },
    { groupId: g11A, day: 'tue', periodId: p1, subjectId: subArab, teacherId: tTariq, roomId: r101 },
    { groupId: g11A, day: 'tue', periodId: p2, subjectId: subPhys, teacherId: tOmar, roomId: rSci },

    // Wednesday
    { groupId: g10A, day: 'wed', periodId: p1, subjectId: subMath, teacherId: tLayla, roomId: r101 },
    { groupId: g10A, day: 'wed', periodId: p2, subjectId: subArab, teacherId: tTariq, roomId: r101 },
    { groupId: g10B, day: 'wed', periodId: p1, subjectId: subPhys, teacherId: tOmar, roomId: rSci },
    { groupId: g10B, day: 'wed', periodId: p2, subjectId: subChem, teacherId: tFatimah, roomId: r102 },
    { groupId: g11A, day: 'wed', periodId: p1, subjectId: subEng, teacherId: tSarah, roomId: r102 },
    { groupId: g11A, day: 'wed', periodId: p2, subjectId: subMath, teacherId: tLayla, roomId: r101 },

    // Thursday
    { groupId: g10A, day: 'thu', periodId: p1, subjectId: subMath, teacherId: tLayla, roomId: r101 },
    { groupId: g10A, day: 'thu', periodId: p2, subjectId: subPhys, teacherId: tOmar, roomId: rSci },
    { groupId: g10A, day: 'thu', periodId: p4, subjectId: subCs, teacherId: tZaid, roomId: rComp },
    { groupId: g10B, day: 'thu', periodId: p1, subjectId: subEng, teacherId: tSarah, roomId: r102 },
    { groupId: g10B, day: 'thu', periodId: p2, subjectId: subMath, teacherId: tLayla, roomId: r102 },
    { groupId: g11A, day: 'thu', periodId: p1, subjectId: subCs, teacherId: tZaid, roomId: rComp },
    { groupId: g11A, day: 'thu', periodId: p2, subjectId: subChem, teacherId: tFatimah, roomId: r101 },
  ];

  for (const slot of timetableSlots) {
    const existing = await db
      .select({ id: timetableEntries.id })
      .from(timetableEntries)
      .where(
        and(
          eq(timetableEntries.groupId, slot.groupId),
          eq(timetableEntries.day, slot.day),
          eq(timetableEntries.periodId, slot.periodId),
        ),
      )
      .limit(1);

    if (existing.length === 0) {
      await db.insert(timetableEntries).values(slot).onConflictDoNothing();
    }
  }
  console.info('[SchoolHub Seed] Verified weekly conflict-free timetable entries.');

  // 11. Lessons & Attendance
  const todayStr = new Date().toISOString().slice(0, 10);
  const sampleLessons = [
    {
      title: 'Quadratic Equations & Vertex Form',
      lessonDate: todayStr,
      subjectId: subMath,
      groupId: g10A,
      teacherId: tLayla,
      periodId: p1,
      objectives: 'Solve quadratic equations by factoring and converting to vertex form.',
      notes: 'Reviewed standard form vs vertex form on the smartboard.',
      homework: 'Complete problems 1–15 on page 88 before Sunday.',
      status: 'completed',
      files: [
        { title: 'Quadratic Practice Worksheet', url: 'https://example.com/math/quadratics.pdf', fileType: 'worksheet' },
        { title: 'Interactive Graphing Tool', url: 'https://example.com/math/graphing', fileType: 'link' },
      ],
    },
    {
      title: 'Newton’s Second Law & Net Force Lab',
      lessonDate: todayStr,
      subjectId: subPhys,
      groupId: g10A,
      teacherId: tOmar,
      periodId: p2,
      objectives: 'Investigate mass vs acceleration under constant force using dynamic carts.',
      notes: 'Lab groups recorded data in digital sensors.',
      homework: 'Plot acceleration against net force and calculate slope.',
      status: 'planned',
      files: [
        { title: 'Dynamics Cart Lab Guide', url: 'https://example.com/physics/lab-guide.pdf', fileType: 'document' },
      ],
    },
  ];

  for (const l of sampleLessons) {
    let [lessonRow] = await db
      .select({ id: lessons.id })
      .from(lessons)
      .where(
        and(
          eq(lessons.title, l.title),
          eq(lessons.lessonDate, l.lessonDate),
          eq(lessons.groupId, l.groupId),
        ),
      )
      .limit(1);

    if (!lessonRow) {
      const [inserted] = await db
        .insert(lessons)
        .values({
          title: l.title,
          lessonDate: l.lessonDate,
          subjectId: l.subjectId,
          groupId: l.groupId,
          teacherId: l.teacherId,
          periodId: l.periodId,
          objectives: l.objectives,
          notes: l.notes,
          homework: l.homework,
          status: l.status,
        })
        .returning({ id: lessons.id });
      lessonRow = inserted;

      if (l.files.length > 0) {
        await db.insert(lessonFiles).values(
          l.files.map((f) => ({
            lessonId: lessonRow.id,
            title: f.title,
            url: f.url,
            fileType: f.fileType,
          })),
        );
      }

      // If completed, record attendance
      if (l.status === 'completed') {
        const groupStudents = await db
          .select({ id: students.id })
          .from(students)
          .where(eq(students.groupId, l.groupId));

        for (let idx = 0; idx < groupStudents.length; idx += 1) {
          const st = groupStudents[idx];
          const stStatus = idx === 0 ? 'present' : idx === 1 ? 'late' : 'present';
          const remarks = idx === 1 ? 'Arrived 5m late' : null;
          await db
            .insert(attendance)
            .values({
              lessonId: lessonRow.id,
              studentId: st.id,
              status: stStatus,
              remarks,
              recordedBy: adminUser.id,
              recordedAt: new Date(),
            })
            .onConflictDoNothing();
        }
      }
    }
  }
  console.info('[SchoolHub Seed] Verified sample lessons and attendance records.');

  // 12. Announcements & Notifications
  const sampleAnnouncements = [
    {
      authorId: adminUser.id,
      groupId: null,
      title: 'Welcome to SchoolHub 2026-2027',
      body: 'Welcome students, teachers, and parents to the academic year. Weekly schedules, lesson coursework, and attendance records are now live.',
    },
    {
      authorId: adminUser.id,
      groupId: g10A,
      title: 'Grade 10 Science Lab Safety Requirement',
      body: 'All Grade 10 Section A students must wear lab coats and safety goggles during Thursday Period 2.',
    },
  ];

  for (const ann of sampleAnnouncements) {
    const existing = await db
      .select({ id: announcements.id })
      .from(announcements)
      .where(eq(announcements.title, ann.title))
      .limit(1);

    if (existing.length === 0) {
      await db.insert(announcements).values(ann);
    }
  }

  // 13. Direct Messages
  const [laylaUser] = await db.select({ id: users.id }).from(users).where(eq(users.username, 'layla.hassan')).limit(1);
  const [youssefUser] = await db.select({ id: users.id }).from(users).where(eq(users.username, 'youssef.kareem')).limit(1);

  if (laylaUser && youssefUser) {
    const existingMsg = await db
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.senderId, laylaUser.id), eq(messages.recipientId, youssefUser.id)))
      .limit(1);

    if (existingMsg.length === 0) {
      await db.insert(messages).values({
        senderId: laylaUser.id,
        recipientId: youssefUser.id,
        subject: 'Welcome to Grade 10 Mathematics',
        body: 'Welcome Youssef! Please check the resources tab on our Mathematics lessons page to download the vertex form practice sheets.',
        isRead: false,
      });

      await db.insert(notifications).values({
        userId: youssefUser.id,
        type: 'message',
        title: 'Welcome to Grade 10 Mathematics',
        body: 'Layla Hassan: Welcome Youssef! Please check the resources tab...',
        link: '/messages',
        isRead: false,
      });
    }
  }

  // 14. EduPage Modules Initial Records (idempotent)
  const todayIso = new Date().toISOString().slice(0, 10);
  const stu1001 = studentIdMap.get('STU-1001');
  const stu1002 = studentIdMap.get('STU-1002');

  const existingSubs = await db.select({ id: teacherSubstitutions.id }).from(teacherSubstitutions).limit(1);
  if (existingSubs.length === 0) {
    await db.insert(teacherSubstitutions).values([
      {
        substitutionDate: todayIso,
        periodId: p2,
        groupId: g10A,
        subjectId: subPhys,
        absentTeacherId: tOmar,
        substituteTeacherId: tLayla,
        roomId: rSci,
        reason: 'Science conference',
        status: 'confirmed',
        createdBy: adminUser.id,
      },
      {
        substitutionDate: todayIso,
        periodId: p4,
        groupId: g10B,
        subjectId: subEng,
        absentTeacherId: tSarah,
        substituteTeacherId: tTariq,
        roomId: r102,
        reason: 'Training workshop',
        status: 'confirmed',
        createdBy: adminUser.id,
      },
    ]);
  }

  if (stu1001) {
    const existingGrades = await db.select({ id: studentGrades.id }).from(studentGrades).limit(1);
    if (existingGrades.length === 0) {
      await db.insert(studentGrades).values([
        {
          studentId: stu1001,
          subjectId: subMath,
          academicYearId: currentYear.id,
          term: 'Term 1',
          courseworkScore: 18,
          midtermScore: 28,
          oralLabScore: 10,
          finalScore: 37,
          remarks: 'Excellent problem solving',
          gradedBy: adminUser.id,
        },
        {
          studentId: stu1001,
          subjectId: subPhys,
          academicYearId: currentYear.id,
          term: 'Term 1',
          courseworkScore: 17,
          midtermScore: 27,
          oralLabScore: 9,
          finalScore: 36,
          remarks: 'Strong lab participation',
          gradedBy: adminUser.id,
        },
      ]);
    }
  }

  const existingInvoices = await db.select({ id: schoolInvoices.id }).from(schoolInvoices).limit(1);
  if (existingInvoices.length === 0) {
    await db.insert(schoolInvoices).values([
      {
        invoiceNumber: '04-26-007191',
        studentId: stu1001 ?? null,
        title: 'Term 2 Tuition Fees 2026/2027',
        titleAr: 'رسوم الفصل الدراسي الثاني 2026/2027',
        amountCents: 345000,
        currency: 'AED',
        dueDate: '2026-12-30',
        status: 'unpaid',
      },
      {
        invoiceNumber: '03-26-005122',
        studentId: stu1001 ?? null,
        title: 'Textbooks & Uniform Fee',
        titleAr: 'رسوم الكتب والزي المدرسي',
        amountCents: 85000,
        currency: 'AED',
        dueDate: '2026-10-15',
        status: 'paid',
        paidAt: new Date(),
      },
    ]);
  }

  const existingCanteen = await db.select({ id: canteenItems.id }).from(canteenItems).limit(1);
  if (existingCanteen.length === 0) {
    await db.insert(canteenItems).values([
      {
        name: 'Grilled Chicken Breast with Basmati Rice',
        nameAr: 'صدر دجاج مشوي مع أرز بسمتي وسلطة خضراء',
        description: 'Balanced healthy school lunch with fresh juice',
        descriptionAr: 'وجبة غداء صحية متوازنة مع عصير طازج',
        calories: 540,
        priceCents: 2200,
        currency: 'AED',
        isDailySpecial: true,
        isAvailable: true,
      },
      {
        name: 'Grilled Halloumi Sandwich',
        nameAr: 'سندويش جبنة حلومي مشوية',
        calories: 280,
        priceCents: 1200,
        currency: 'AED',
        isDailySpecial: false,
        isAvailable: true,
      },
      {
        name: 'Fresh Seasonal Fruit Bowl',
        nameAr: 'طبق فواكه موسمية طازجة',
        calories: 110,
        priceCents: 800,
        currency: 'AED',
        isDailySpecial: false,
        isAvailable: true,
      },
    ]);
  }

  if (stu1001 && stu1002) {
    const existingPickups = await db.select({ id: studentPickups.id }).from(studentPickups).limit(1);
    if (existingPickups.length === 0) {
      await db.insert(studentPickups).values([
        {
          studentId: stu1001,
          pickupDate: todayIso,
          guardianName: 'Kareem Youssef (Parent)',
          gateName: 'Gate 2 - Main Gate',
          status: 'ready',
          updatedBy: adminUser.id,
        },
        {
          studentId: stu1002,
          pickupDate: todayIso,
          guardianName: 'Salma Al-Qahtani (Parent)',
          gateName: 'Gate 4 - Bus Area',
          status: 'arrived',
          updatedBy: adminUser.id,
        },
      ]);
    }
  }

  console.info('[SchoolHub Seed] Seeding completed successfully.');
}

async function main(): Promise<void> {
  try {
    await seed();
  } catch (err) {
    console.error('[SchoolHub Seed] Seeding failed:', err);
    process.exitCode = 1;
  } finally {
    const rawSql = getRawSqlClient();
    if (rawSql) {
      try {
        await rawSql.end({ timeout: 5 });
      } catch {
        // Ignore close error on exit
      }
    }
  }
}

function isDirectEntrypoint(): boolean {
  const entryArg = process.argv[1];
  if (!entryArg) {
    return false;
  }
  return import.meta.url === pathToFileURL(path.resolve(entryArg)).href;
}

if (isDirectEntrypoint()) {
  void main();
}
