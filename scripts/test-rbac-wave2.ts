import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  isValidTeacherTimetableAssignment,
  type CurrentAcademicYear,
  type TimetableAssignmentCandidate,
} from '../server/lib/scope.ts';
import { env } from '../server/env.ts';

function stripCommentsAndStrings(source: string): string {
  // Remove block comments, line comments, and string literals (preserving newlines for clarity)
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
    .replace(/'(?:\\.|[^'\\])*'/g, "''")
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/`(?:\\.|[^`\\])*`/g, '``');
}

function extractBalancedBlock(source: string, openBraceIndex: number): string {
  assert.ok(openBraceIndex >= 0, 'Opening brace index must be valid');
  assert.equal(source[openBraceIndex], '{', 'Expected opening brace at openBraceIndex');
  let depth = 0;
  for (let i = openBraceIndex; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(openBraceIndex, i + 1);
      }
    }
  }
  throw new Error('Unbalanced braces while extracting structural block');
}

function assertGroupStudentsIdorOrder(source: string): void {
  const handlerStart = source.indexOf("'/:id/students'");
  assert.ok(handlerStart >= 0, "Route handler '/:id/students' must exist");

  const handlerSlice = source.slice(handlerStart);
  const authCheckIdx = handlerSlice.indexOf('!assignedGroupIds.includes(id)');
  assert.ok(authCheckIdx >= 0, 'Teacher IDOR authorization check must exist');

  const studentQueryIdx = handlerSlice.indexOf('.from(students)');
  assert.ok(studentQueryIdx >= 0, 'Student database query must exist');

  assert.ok(
    authCheckIdx < studentQueryIdx,
    'Teacher IDOR authorization check must occur strictly before the student database query',
  );
}

function assertScopeSourceRules(rawSource: string): void {
  const codeOnly = stripCommentsAndStrings(rawSource);

  assert.ok(codeOnly.includes('timetableEntries'), 'scope.ts must use timetableEntries');
  assert.ok(codeOnly.includes('isNull(groups.deletedAt)'), 'scope.ts must enforce groups.deletedAt IS NULL');
  assert.ok(
    codeOnly.includes('eq(academicYears.isCurrent, true)'),
    'scope.ts must verify academic_years.is_current = true',
  );
  assert.ok(codeOnly.includes('eq(users.isActive, true)'), 'scope.ts must verify users.is_active = true');

  // Verify `lessons` is never imported or referenced in code (ignoring comments/strings)
  assert.ok(
    !/\blessons\b/.test(codeOnly),
    'scope.ts must never import, query, or reference lessons as an assignment source',
  );
}

function assertTeacherNonAdminProjection(rawSource: string): void {
  const branchMarker = "if (authUser.role !== 'admin')";
  const branchStart = rawSource.indexOf(branchMarker);
  assert.ok(branchStart >= 0, 'Expected explicit non-admin branch in GET /api/teachers');

  const openBraceIdx = rawSource.indexOf('{', branchStart + branchMarker.length);
  assert.ok(openBraceIdx >= 0, 'Expected opening brace for non-admin branch');
  const nonAdminBranch = extractBalancedBlock(rawSource, openBraceIdx);

  const selectCallIdx = nonAdminBranch.indexOf('.select({');
  assert.ok(selectCallIdx >= 0, 'Expected explicit .select({...}) projection in non-admin branch');
  const selectBlock = extractBalancedBlock(nonAdminBranch, nonAdminBranch.indexOf('{', selectCallIdx));

  const dtoDeclIdx = nonAdminBranch.indexOf('const items: LimitedTeacherDto[]');
  assert.ok(dtoDeclIdx >= 0, 'Expected LimitedTeacherDto[] mapping in non-admin branch');
  const dtoMapReturnIdx = nonAdminBranch.indexOf('({', dtoDeclIdx);
  assert.ok(dtoMapReturnIdx >= 0, 'Expected object literal returned in LimitedTeacherDto map');
  const dtoBlock = extractBalancedBlock(nonAdminBranch, dtoMapReturnIdx + 1);

  const forbiddenFields = [
    'email',
    'phone',
    'username',
    'employeeCode',
    'userId',
    'isActive',
    'createdAt',
  ];
  for (const field of forbiddenFields) {
    assert.ok(
      !new RegExp(`\\b${field}\\b`).test(selectBlock),
      `Non-admin .select() must not fetch '${field}'`,
    );
    assert.ok(
      !new RegExp(`\\b${field}\\b`).test(dtoBlock),
      `Non-admin DTO mapping must not serialize '${field}'`,
    );
  }

  for (const field of ['id', 'fullName', 'specialization']) {
    assert.ok(
      new RegExp(`\\b${field}\\b`).test(selectBlock),
      `Non-admin .select() must include '${field}'`,
    );
    assert.ok(
      new RegExp(`\\b${field}\\b`).test(dtoBlock),
      `Non-admin DTO mapping must include '${field}'`,
    );
  }
  assert.ok(/\bsubjects\b/.test(dtoBlock), "Non-admin DTO mapping must include 'subjects'");

  const activeFilters = nonAdminBranch.match(/eq\(users\.isActive,\s*true\)/g) ?? [];
  assert.equal(
    activeFilters.length,
    2,
    'Non-admin rows and total count queries must both filter eq(users.isActive, true)',
  );
}

let passed = 0;
let failed = 0;

async function run(id: string, name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    passed += 1;
    console.info(`[PASS] ${id}: ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`[FAIL] ${id}: ${name}`);
    console.error(error);
  }
}

async function main(): Promise<void> {
  const currentYear: CurrentAcademicYear = { id: 'year-2026', name: '2026-2027' };

  await run('W2-MODE-1', '[unit] Default env.rbacMode remains strictly legacy', () => {
    assert.equal(env.rbacMode, 'legacy');
  });

  await run(
    'W2-OD08-1',
    '[unit] Valid current-year non-deleted timetable entry grants teacher group scope',
    () => {
      const entry: TimetableAssignmentCandidate = {
        teacherId: 'teacher-1',
        groupId: 'group-A',
        groupDeletedAt: null,
        groupAcademicYearId: 'year-2026',
        groupAcademicYear: '2026-2027',
      };
      assert.equal(isValidTeacherTimetableAssignment(entry, 'teacher-1', currentYear), true);

      const legacyEntry: TimetableAssignmentCandidate = {
        teacherId: 'teacher-1',
        groupId: 'group-A',
        groupDeletedAt: null,
        groupAcademicYearId: null,
        groupAcademicYear: '2026-2027',
      };
      assert.equal(isValidTeacherTimetableAssignment(legacyEntry, 'teacher-1', currentYear), true);
    },
  );

  await run(
    'W2-OD08-2',
    '[unit] Previous academic year, soft-deleted group, or wrong teacher are denied',
    () => {
      assert.equal(
        isValidTeacherTimetableAssignment(
          {
            teacherId: 'teacher-1',
            groupId: 'group-A',
            groupDeletedAt: null,
            groupAcademicYearId: 'year-2025',
            groupAcademicYear: '2025-2026',
          },
          'teacher-1',
          currentYear,
        ),
        false,
      );
      assert.equal(
        isValidTeacherTimetableAssignment(
          {
            teacherId: 'teacher-1',
            groupId: 'group-A',
            groupDeletedAt: null,
            groupAcademicYearId: null,
            groupAcademicYear: '2025-2026',
          },
          'teacher-1',
          currentYear,
        ),
        false,
      );
      assert.equal(
        isValidTeacherTimetableAssignment(
          {
            teacherId: 'teacher-1',
            groupId: 'group-A',
            groupDeletedAt: new Date('2026-10-01T00:00:00Z'),
            groupAcademicYearId: 'year-2026',
            groupAcademicYear: '2026-2027',
          },
          'teacher-1',
          currentYear,
        ),
        false,
      );
      assert.equal(
        isValidTeacherTimetableAssignment(
          {
            teacherId: 'teacher-2',
            groupId: 'group-B',
            groupDeletedAt: null,
            groupAcademicYearId: 'year-2026',
            groupAcademicYear: '2026-2027',
          },
          'teacher-1',
          currentYear,
        ),
        false,
      );
    },
  );

  await run(
    'W2-OD08-3',
    '[unit] Missing current academic year or empty teacherId fails closed',
    () => {
      const entry: TimetableAssignmentCandidate = {
        teacherId: 'teacher-1',
        groupId: 'group-A',
        groupDeletedAt: null,
        groupAcademicYearId: 'year-2026',
        groupAcademicYear: '2026-2027',
      };
      assert.equal(isValidTeacherTimetableAssignment(entry, 'teacher-1', null), false);
      assert.equal(isValidTeacherTimetableAssignment(entry, '', currentYear), false);
    },
  );

  // A2: Strengthened W2-SRC-SCOPE + negative self-tests
  await run(
    'W2-SRC-SCOPE',
    '[source] scope.ts strictly uses timetableEntries and never imports/queries lessons (with negative checks)',
    () => {
      const src = fs.readFileSync(path.resolve(process.cwd(), 'server/lib/scope.ts'), 'utf8');
      assertScopeSourceRules(src);

      // Negative: missing timetableEntries must fail
      assert.throws(() => assertScopeSourceRules(src.replaceAll('timetableEntries', 'otherTable')));
      // Negative: importing/querying lessons must fail
      assert.throws(() =>
        assertScopeSourceRules(`${src}\nimport { lessons } from '../schema.ts';`),
      );
      assert.throws(() => assertScopeSourceRules(`${src}\ndb.select().from(lessons);`));
      // Negative: comment mentioning lessons must NOT trigger false positive
      assertScopeSourceRules(`${src}\n// Note: lessons are intentionally excluded`);
    },
  );

  await run(
    'W2-SRC-STUDENTS',
    '[source] GET /api/students applies SQL inArray filter for teachers, rejects foreign groupId with 403, and mounts students.read',
    () => {
      const src = fs.readFileSync(path.resolve(process.cwd(), 'server/routes/students.ts'), 'utf8');
      assert.ok(src.includes("requirePermission('students.read'"));
      assert.ok(src.includes('resolveTeacherAssignedGroupIds(db, authUser.id)'));
      assert.ok(src.includes('inArray(students.groupId, assignedGroupIds)'));
      assert.ok(src.includes('!assignedGroupIds.includes(parsed.groupId)'));
      assert.ok(src.includes('res.status(403)'));
      assert.ok(src.includes("parsed.unassigned === 'true'"));
    },
  );

  // A1: Fixed W2-SRC-GROUPS IDOR assertion + negative self-tests
  await run(
    'W2-SRC-GROUPS',
    '[source] groups.ts enforces role scoping, deletedAt IS NULL, pre-query IDOR check on /:id/students (with negative checks)',
    () => {
      const src = fs.readFileSync(path.resolve(process.cwd(), 'server/routes/groups.ts'), 'utf8');
      assert.ok(src.includes("requirePermission('groups.read'"));
      assert.ok(src.includes("requirePermission('groups.create'"));
      assert.ok(src.includes("requirePermission('groups.update'"));
      assert.ok(src.includes("requirePermission('groups.delete'"));
      assert.ok(src.includes("requirePermission('students.read'"));
      assert.ok(src.includes("requirePermission('groups.assign_students'"));
      assert.ok(src.includes('isNull(groups.deletedAt)'));
      assert.ok(src.includes('resolveTeacherAssignedGroupIds(db, authUser.id)'));
      assert.ok(src.includes('getGroupIdForStudent(db, authUser.id)'));
      assert.ok(src.includes('getAllowedGroupIdsForParent(db, authUser.id)'));

      assertGroupStudentsIdorOrder(src);

      // Negative: missing IDOR check must fail
      assert.throws(() =>
        assertGroupStudentsIdorOrder("'/:id/students' db.select().from(students);"),
      );
      // Negative: auth check AFTER student query must fail
      assert.throws(() =>
        assertGroupStudentsIdorOrder(
          "'/:id/students' db.select().from(students); if (!assignedGroupIds.includes(id)) {}",
        ),
      );
    },
  );

  // A3: Strengthened W2-SRC-TEACHERS using balanced-brace extraction + negative self-tests
  await run(
    'W2-SRC-TEACHERS',
    '[source] teachers.ts uses separate non-admin SQL projection excluding all sensitive fields (with negative checks)',
    () => {
      const src = fs.readFileSync(path.resolve(process.cwd(), 'server/routes/teachers.ts'), 'utf8');
      assert.ok(src.includes("requirePermission('teachers.read'"));
      assert.ok(src.includes("requirePermission('teachers.create'"));
      assert.ok(src.includes("requirePermission('teachers.update'"));
      assert.ok(src.includes("requirePermission('teachers.assign_subjects'"));

      assertTeacherNonAdminProjection(src);

      // Negative: missing non-admin branch must fail
      assert.throws(() => assertTeacherNonAdminProjection('export const teachersRouter = Router();'));
      // Negative: leaking email in select or DTO must fail
      assert.throws(() =>
        assertTeacherNonAdminProjection(
          src.replace(
            'specialization: teachers.specialization,',
            'specialization: teachers.specialization,\n              email: users.email,',
          ),
        ),
      );
      // Negative: malformed unbalanced braces must fail
      assert.throws(() => extractBalancedBlock('{ unclosed', 0));
    },
  );

  await run(
    'W2-C2-STUDENT-PROJECTION',
    '[source] Both student endpoints use explicit 5-field teacher SQL projections and exclude all 5 forbidden fields (with negative checks)',
    () => {
      const excluded = ['userId', 'dateOfBirth', 'username', 'email', 'isActive'];
      const assertTeacherProjection = (
        source: string,
        branchSearchFrom: number,
        expectedSelectFields: string[],
        expectedDtoFields: string[],
        label: string,
      ) => {
        const marker = "if (authUser.role === 'teacher')";
        const branchStart = source.indexOf(marker, branchSearchFrom);
        assert.ok(branchStart >= 0, `${label}: expected teacher projection branch`);
        const openBraceIdx = source.indexOf('{', branchStart + marker.length);
        assert.ok(openBraceIdx >= 0, `${label}: expected opening brace`);
        const branch = extractBalancedBlock(source, openBraceIdx);

        const selectCallIdx = branch.indexOf('.select({');
        assert.ok(selectCallIdx >= 0, `${label}: expected explicit .select({...})`);
        const selectBlock = extractBalancedBlock(branch, branch.indexOf('{', selectCallIdx));

        const dtoIdx = branch.indexOf('rows.map((row) => ({');
        assert.ok(dtoIdx >= 0, `${label}: expected explicit DTO mapping`);
        const dtoBlock = extractBalancedBlock(branch, branch.indexOf('({', dtoIdx) + 1);

        for (const field of excluded) {
          assert.ok(
            !new RegExp(`\\b${field}\\b`).test(selectBlock),
            `${label}: teacher .select() must not fetch '${field}'`,
          );
          assert.ok(
            !new RegExp(`\\b${field}\\b`).test(dtoBlock),
            `${label}: teacher DTO must not serialize '${field}'`,
          );
        }
        for (const field of expectedSelectFields) {
          assert.ok(
            new RegExp(`\\b${field}\\b`).test(selectBlock),
            `${label}: teacher .select() must include '${field}'`,
          );
        }
        for (const field of expectedDtoFields) {
          assert.ok(
            new RegExp(`\\b${field}\\b`).test(dtoBlock),
            `${label}: teacher DTO must include '${field}'`,
          );
        }
      };

      // 1. GET /api/students (teacher branch sits after `whereClause = ...`)
      const studentsSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'server/routes/students.ts'),
        'utf8',
      );
      const whereClauseIdx = studentsSrc.indexOf('const whereClause =');
      assert.ok(whereClauseIdx >= 0, 'students.ts must define whereClause');
      assertTeacherProjection(
        studentsSrc,
        whereClauseIdx,
        ['id', 'groupId', 'groupName', 'studentCode', 'fullName'],
        ['id', 'groupId', 'groupName', 'studentCode', 'fullName'],
        'GET /api/students',
      );
      // Admin full GroupStudentDto path remains intact
      assert.ok(studentsSrc.includes('const items: GroupStudentDto[] = rows;'));

      // 2. GET /api/groups/:id/students (teacher projection branch sits after `if (!group)`)
      const groupsSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'server/routes/groups.ts'),
        'utf8',
      );
      const groupStudentsRouteIdx = groupsSrc.indexOf("'/:id/students'");
      assert.ok(groupStudentsRouteIdx >= 0, "groups.ts must define '/:id/students'");
      const afterGroupCheckIdx = groupsSrc.indexOf('if (!group)', groupStudentsRouteIdx);
      assert.ok(afterGroupCheckIdx >= 0, 'groups.ts must check if (!group)');
      assertTeacherProjection(
        groupsSrc,
        afterGroupCheckIdx,
        ['id', 'groupId', 'studentCode', 'fullName'],
        ['id', 'groupId', 'groupName', 'studentCode', 'fullName'],
        'GET /api/groups/:id/students',
      );
      // Admin full GroupStudentDto path remains intact
      assert.ok(groupsSrc.includes('const items: GroupStudentDto[] = rows.map'));

      // Negative self-test: leaking email in teacher .select() must fail
      assert.throws(() =>
        assertTeacherProjection(
          studentsSrc.replace(
            'fullName: users.fullName,',
            'fullName: users.fullName,\n              email: users.email,',
          ),
          whereClauseIdx,
          ['id', 'groupId', 'groupName', 'studentCode', 'fullName'],
          ['id', 'groupId', 'groupName', 'studentCode', 'fullName'],
          'negative-leak-test',
        ),
      );
    },
  );

  console.info('------------------------------------------------------------------');
  console.info(`R3.2.3-C2 Wave 2 Test Summary: ${passed}/${passed + failed} passed, ${failed} failed.`);
  console.info(
    'Live PostgreSQL & HTTP integration tests: BLOCKED (no PostgreSQL instance in container).',
  );
  console.info('------------------------------------------------------------------');

  if (failed > 0) {
    process.exit(1);
  }
}

void main();
