import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { GroupStudentDto } from '../shared/schemas.ts';
import {
  filterStudentsForLinking,
  sanitizeNewStudentIdsToLink,
} from '../src/lib/parentStudent.ts';

let passed = 0;
let failed = 0;

async function test(id: string, name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    passed += 1;
    console.info(`[PASS] ${id}: ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`[FAIL] ${id}: ${name}`);
    console.error(err);
  }
}

const SAMPLE_STUDENTS: GroupStudentDto[] = [
  {
    id: 's1',
    userId: 'u1',
    groupId: 'g1',
    groupName: 'Grade 10 - Section A',
    studentCode: 'STD-1001',
    dateOfBirth: null,
    fullName: 'Nour Al-Ali',
    username: 's.nour',
    email: 'nour@schoolhub.local',
    isActive: true,
  },
  {
    id: 's2',
    userId: 'u2',
    groupId: 'g2',
    groupName: 'Grade 10 - Section B',
    studentCode: 'STD-1002',
    dateOfBirth: null,
    fullName: 'Omar Al-Harbi',
    username: 's.omar',
    email: 'omar@schoolhub.local',
    isActive: true,
  },
  {
    id: 's3',
    userId: 'u3',
    groupId: null,
    groupName: null,
    studentCode: 'STD-1003',
    dateOfBirth: null,
    fullName: 'Yara Mansour',
    username: 's.yara',
    email: 'yara@schoolhub.local',
    isActive: true,
  },
];

async function main(): Promise<void> {
  await test('UI-FILTER-1', '[unit] filterStudentsForLinking filters by name, code, username, and group', () => {
    assert.equal(filterStudentsForLinking(SAMPLE_STUDENTS, '').length, 3);
    assert.deepEqual(
      filterStudentsForLinking(SAMPLE_STUDENTS, 'STD-1002').map((s) => s.id),
      ['s2'],
    );
    assert.deepEqual(
      filterStudentsForLinking(SAMPLE_STUDENTS, 'section a').map((s) => s.id),
      ['s1'],
    );
    assert.deepEqual(
      filterStudentsForLinking(SAMPLE_STUDENTS, 's.yara').map((s) => s.id),
      ['s3'],
    );
    assert.equal(filterStudentsForLinking(SAMPLE_STUDENTS, 'nonexistent').length, 0);
  });

  await test('UI-DEDUP-1', '[unit] sanitizeNewStudentIdsToLink deduplicates and excludes already-linked students', () => {
    const alreadyLinked = new Set(['s1']);
    assert.deepEqual(
      sanitizeNewStudentIdsToLink(['s1', 's2', 's2', 's3', ''], alreadyLinked),
      ['s2', 's3'],
    );
    assert.deepEqual(sanitizeNewStudentIdsToLink(['s1'], alreadyLinked), []);
  });

  await test('UI-I18N-1', '[source] en.json and ar.json define identical parentLinks translation keys', () => {
    const en = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'src/i18n/en.json'), 'utf8')) as {
      parentLinks?: Record<string, string>;
    };
    const ar = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'src/i18n/ar.json'), 'utf8')) as {
      parentLinks?: Record<string, string>;
    };

    assert.ok(en.parentLinks, 'en.json must define parentLinks');
    assert.ok(ar.parentLinks, 'ar.json must define parentLinks');

    const enKeys = Object.keys(en.parentLinks).sort();
    const arKeys = Object.keys(ar.parentLinks).sort();
    assert.deepEqual(enKeys, arKeys, 'en.json and ar.json parentLinks keys must match exactly');
    assert.ok(enKeys.length >= 25);

    for (const k of enKeys) {
      assert.ok(en.parentLinks[k].trim().length > 0, `en.json parentLinks.${k} must not be empty`);
      assert.ok(ar.parentLinks[k].trim().length > 0, `ar.json parentLinks.${k} must not be empty`);
    }
  });

  await test('UI-WIRING-1', '[source] Frontend components wire real APIs, confirmation dialog, and cache invalidation cleanly', () => {
    const panelSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/ParentStudentManagementPanel.tsx'),
      'utf8',
    );
    const helperSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/lib/parentStudent.ts'),
      'utf8',
    );
    const dashboardSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/pages/DashboardPage.tsx'),
      'utf8',
    );

    // Real endpoints used (no window.confirm/alert, no dangerouslySetInnerHTML)
    assert.ok(helperSrc.includes('/api/users/${parentUserId}/children'));
    assert.ok(helperSrc.includes('/api/students/${studentIdOrUserId}/parents'));
    assert.ok(panelSrc.includes('unlinkConfirmTitle'));
    assert.ok(!panelSrc.includes('window.confirm'));
    assert.ok(!panelSrc.includes('window.alert'));
    assert.ok(!panelSrc.includes('dangerouslySetInnerHTML'));

    // Cache invalidation covers parent, student, timetable, attendance, lessons, dashboard
    for (const key of [
      "'parent-children'",
      "'student-parents'",
      "'users'",
      "'students'",
      "'dashboard'",
      "'timetable'",
      "'lessons'",
      "'attendance-reports'",
    ]) {
      assert.ok(panelSrc.includes(key), `ParentStudentManagementPanel must invalidate ${key}`);
    }

    // Dashboard displays both linked children (for parent) and linked parents (for student)
    assert.ok(dashboardSrc.includes("user.role === 'parent'"));
    assert.ok(dashboardSrc.includes("user.role === 'student'"));
    assert.ok(dashboardSrc.includes('fetchParentChildren'));
    assert.ok(dashboardSrc.includes('fetchStudentParents'));
  });

  console.info('------------------------------------------------------------------');
  console.info(`Parent-Student UI Verification Summary: ${passed}/${passed + failed} passed, ${failed} failed.`);
  console.info('------------------------------------------------------------------');

  if (failed > 0) {
    process.exit(1);
  }
}

void main();
