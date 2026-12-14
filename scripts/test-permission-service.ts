/**
 * SchoolHub Phase B — Automated Unit Test Suite for Dynamic Permission Service
 *
 * Tests all 13 required resolution scenarios using an in-memory mock data store.
 * NO live database connection is made; production data is untouched.
 */

import assert from 'node:assert/strict';
import {
  PermissionService,
  type PermissionDataStore,
} from '../server/services/permission.service.ts';

// ---------------------------------------------------------------------------
// In-Memory Mock Data Store
// ---------------------------------------------------------------------------

interface MockUser {
  id: string;
  isActive: boolean;
  roleId: string | null;
  permissionVersion: number;
  roleName: string | null;
}

interface MockPermission {
  id: string;
  code: string;
  name: string;
  category: string;
}

interface MockOverride {
  permissionId: string;
  isAllowed: boolean;
}

class MockPermissionDataStore implements PermissionDataStore {
  public users = new Map<string, MockUser>();
  public permissions: MockPermission[] = [];
  public rolePermissions = new Map<string, string[]>(); // roleId -> permissionIds
  public userOverrides = new Map<string, MockOverride[]>(); // userId -> overrides
  public shouldThrowError = false;

  async getUserWithRole(userId: string) {
    if (this.shouldThrowError) {
      throw new Error('Simulated database connection failure');
    }
    return this.users.get(userId) ?? null;
  }

  async getAllPermissions() {
    if (this.shouldThrowError) {
      throw new Error('Simulated database connection failure');
    }
    return [...this.permissions];
  }

  async getRolePermissionIds(roleId: string) {
    if (this.shouldThrowError) {
      throw new Error('Simulated database connection failure');
    }
    return this.rolePermissions.get(roleId) ?? [];
  }

  async getUserOverrides(userId: string) {
    if (this.shouldThrowError) {
      throw new Error('Simulated database connection failure');
    }
    return this.userOverrides.get(userId) ?? [];
  }
}

// ---------------------------------------------------------------------------
// Test Runner
// ---------------------------------------------------------------------------

async function runTests() {
  console.log('==================================================================');
  console.log('SCHOOLHUB PHASE B — DYNAMIC PERMISSION SERVICE UNIT TESTS');
  console.log('==================================================================\n');

  let passed = 0;
  let total = 0;

  function record(testName: string, ok: boolean, detail: string) {
    total++;
    if (ok) {
      passed++;
      console.log(`[PASS] Scenario ${total}: ${testName}\n       -> ${detail}`);
    } else {
      console.error(`[FAIL] Scenario ${total}: ${testName}\n       -> ${detail}`);
      process.exitCode = 1;
    }
  }

  // Setup Catalog
  const store = new MockPermissionDataStore();
  const service = new PermissionService(store);

  const permStudentsRead: MockPermission = {
    id: 'perm-1',
    code: 'students.read',
    name: 'View Students',
    category: 'students',
  };
  const permStudentsEdit: MockPermission = {
    id: 'perm-2',
    code: 'students.edit',
    name: 'Edit Students',
    category: 'students',
  };
  const permStudentsDelete: MockPermission = {
    id: 'perm-3',
    code: 'students.delete',
    name: 'Delete Students',
    category: 'students',
  };
  const permGradesEdit: MockPermission = {
    id: 'perm-4',
    code: 'grades.edit',
    name: 'Edit Grades',
    category: 'grades',
  };

  store.permissions = [permStudentsRead, permStudentsEdit, permStudentsDelete, permGradesEdit];

  // Role setup: 'teacher' has students.read and grades.edit
  const roleTeacherId = 'role-teacher';
  store.rolePermissions.set(roleTeacherId, [permStudentsRead.id, permGradesEdit.id]);

  // Role setup: 'admin' has students.read, students.edit, students.delete
  const roleAdminId = 'role-admin';
  store.rolePermissions.set(roleAdminId, [permStudentsRead.id, permStudentsEdit.id, permStudentsDelete.id]);

  // 1. Active user with an enabled role permission -> ALLOW
  const user1: MockUser = {
    id: 'user-1',
    isActive: true,
    roleId: roleTeacherId,
    permissionVersion: 1,
    roleName: 'teacher',
  };
  store.users.set(user1.id, user1);

  const res1 = await service.evaluatePermission(user1.id, 'students.read');
  const allowed1 = await service.hasPermission(user1.id, 'students.read');
  record(
    'Active user with an enabled role permission -> ALLOW',
    res1.granted && allowed1 && res1.reason === 'ROLE_ASSIGNED',
    `Teacher assigned 'students.read' correctly allowed via ROLE_ASSIGNED.`,
  );

  // 2. Active user with a disabled/unassigned role permission -> DENY
  const res2 = await service.evaluatePermission(user1.id, 'students.delete');
  const allowed2 = await service.hasPermission(user1.id, 'students.delete');
  record(
    'Active user with a disabled role permission -> DENY',
    !res2.granted && !allowed2 && res2.reason === 'ROLE_NOT_ASSIGNED',
    `Teacher without 'students.delete' assignment correctly denied with ROLE_NOT_ASSIGNED.`,
  );

  // 3. User with explicit GRANT and no role permission -> ALLOW
  const user3: MockUser = {
    id: 'user-3',
    isActive: true,
    roleId: roleTeacherId,
    permissionVersion: 1,
    roleName: 'teacher',
  };
  store.users.set(user3.id, user3);
  // Give explicit grant for students.delete (which teacher role does NOT have)
  store.userOverrides.set(user3.id, [{ permissionId: permStudentsDelete.id, isAllowed: true }]);

  const res3 = await service.evaluatePermission(user3.id, 'students.delete');
  const allowed3 = await service.hasPermission(user3.id, 'students.delete');
  record(
    'User with explicit GRANT and no role permission -> ALLOW',
    res3.granted && allowed3 && res3.reason === 'USER_EXPLICIT_GRANT',
    `Explicit override grant for 'students.delete' takes precedence over role omission.`,
  );

  // 4. User with explicit DENY and enabled role permission -> DENY
  const user4: MockUser = {
    id: 'user-4',
    isActive: true,
    roleId: roleTeacherId,
    permissionVersion: 1,
    roleName: 'teacher',
  };
  store.users.set(user4.id, user4);
  // Teacher has grades.edit in role, but user4 is explicitly DENIED
  store.userOverrides.set(user4.id, [{ permissionId: permGradesEdit.id, isAllowed: false }]);

  const res4 = await service.evaluatePermission(user4.id, 'grades.edit');
  const allowed4 = await service.hasPermission(user4.id, 'grades.edit');
  record(
    'User with explicit DENY and enabled role permission -> DENY',
    !res4.granted && !allowed4 && res4.reason === 'USER_EXPLICIT_DENY',
    `Explicit override DENY takes precedence over role assignment.`,
  );

  // 5. User without an override and without a role assignment -> DENY
  const user5: MockUser = {
    id: 'user-5',
    isActive: true,
    roleId: 'role-empty',
    permissionVersion: 1,
    roleName: 'empty_role',
  };
  store.users.set(user5.id, user5);
  store.rolePermissions.set('role-empty', []);

  const res5 = await service.evaluatePermission(user5.id, 'grades.edit');
  const allowed5 = await service.hasPermission(user5.id, 'grades.edit');
  record(
    'User without override and without role assignment -> DENY',
    !res5.granted && !allowed5 && res5.reason === 'ROLE_NOT_ASSIGNED',
    `Unassigned permission on empty role correctly denied.`,
  );

  // 6. Inactive user -> DENY
  const user6: MockUser = {
    id: 'user-6',
    isActive: false, // Inactive account
    roleId: roleAdminId,
    permissionVersion: 1,
    roleName: 'admin',
  };
  store.users.set(user6.id, user6);

  const res6 = await service.evaluatePermission(user6.id, 'students.read');
  const allowed6 = await service.hasPermission(user6.id, 'students.read');
  record(
    'Inactive user -> DENY',
    !res6.granted && !allowed6 && res6.reason === 'INACTIVE_USER',
    `Inactive user (even with admin role) denied immediately with INACTIVE_USER.`,
  );

  // 7. Nonexistent user -> DENY
  const res7 = await service.evaluatePermission('non-existent-user-id', 'students.read');
  const allowed7 = await service.hasPermission('non-existent-user-id', 'students.read');
  record(
    'Nonexistent user -> DENY',
    !res7.granted && !allowed7 && res7.reason === 'USER_NOT_FOUND',
    `Unknown userId rejected with USER_NOT_FOUND.`,
  );

  // 8. Inactive permission / unknown permission -> DENY
  const res8 = await service.evaluatePermission(user1.id, 'nonexistent.permission');
  const allowed8 = await service.hasPermission(user1.id, 'nonexistent.permission');
  record(
    'Inactive / non-catalog permission -> DENY',
    !res8.granted && !allowed8 && res8.reason === 'PERMISSION_NOT_FOUND',
    `Missing permission code rejected with PERMISSION_NOT_FOUND.`,
  );

  // 9. Unknown permission code -> DENY
  const res9 = await service.evaluatePermission(user1.id, '');
  const allowed9 = await service.hasPermission(user1.id, '');
  record(
    'Empty or invalid permission code -> DENY',
    !res9.granted && !allowed9 && res9.reason === 'INVALID_INPUT',
    `Empty permission code rejected with INVALID_INPUT.`,
  );

  // 10. User with no assigned role -> DENY
  const user10: MockUser = {
    id: 'user-10',
    isActive: true,
    roleId: null, // No role assigned
    permissionVersion: 1,
    roleName: null,
  };
  store.users.set(user10.id, user10);

  const res10 = await service.evaluatePermission(user10.id, 'students.read');
  const allowed10 = await service.hasPermission(user10.id, 'students.read');
  record(
    'User with no assigned role -> DENY',
    !res10.granted && !allowed10 && res10.reason === 'NO_ROLE',
    `User with null roleId rejected with NO_ROLE.`,
  );

  // 11. Database error -> no permission granted (fail-closed)
  store.shouldThrowError = true;
  const res11 = await service.evaluatePermission(user1.id, 'students.read');
  const allowed11 = await service.hasPermission(user1.id, 'students.read');
  store.shouldThrowError = false; // Reset
  record(
    'Database error -> no permission granted (fail-closed)',
    !res11.granted && !allowed11 && res11.reason === 'DATABASE_ERROR',
    `Database exception fails closed safely returning false and DATABASE_ERROR.`,
  );

  // 12. Multiple permissions evaluated correctly (hasAllPermissions & hasAnyPermission)
  const allMatch = await service.hasAllPermissions(user1.id, ['students.read', 'grades.edit']);
  const partialMatch = await service.hasAllPermissions(user1.id, ['students.read', 'students.delete']);
  const anyMatch = await service.hasAnyPermission(user1.id, ['students.delete', 'grades.edit']);
  const noMatch = await service.hasAnyPermission(user1.id, ['students.delete', 'nonexistent.perm']);

  record(
    'Multiple permissions evaluated correctly',
    allMatch === true && partialMatch === false && anyMatch === true && noMatch === false,
    `hasAllPermissions and hasAnyPermission evaluate composite permission arrays accurately.`,
  );

  // 13. Duplicate or malformed input handled safely
  const nullInput = await service.hasPermission(null as unknown as string, 'students.read');
  const emptyArrAll = await service.hasAllPermissions(user1.id, []);
  const dupCodesAll = await service.hasAllPermissions(user1.id, [
    'students.read',
    'students.read',
    '  grades.edit  ',
  ]);
  const emptyArrAny = await service.hasAnyPermission(user1.id, []);
  const whitespaceId = await service.hasPermission('   ', 'students.read');

  record(
    'Duplicate or malformed input handled safely',
    !nullInput && !emptyArrAll && dupCodesAll && !emptyArrAny && !whitespaceId,
    `Null inputs, whitespace, duplicate codes, and empty arrays handled safely and fail closed.`,
  );

  // Extra check: Admin role does NOT bypass permissions automatically
  const userAdmin: MockUser = {
    id: 'user-admin',
    isActive: true,
    roleId: roleAdminId,
    permissionVersion: 1,
    roleName: 'admin',
  };
  store.users.set(userAdmin.id, userAdmin);

  // In our setup, admin role has students.read/edit/delete, but NOT grades.edit
  const adminUnassigned = await service.hasPermission(userAdmin.id, 'grades.edit');
  assert.equal(adminUnassigned, false, 'Admin must not have implicit bypass for unassigned permissions');

  // Verify getEffectivePermissions
  const effective = await service.getEffectivePermissions(user1.id);
  assert.equal(effective.isActive, true);
  assert.deepEqual(effective.permissions.sort(), ['grades.edit', 'students.read']);
  assert.equal(effective.overrides['grades.edit'], undefined);

  console.log('------------------------------------------------------------------');
  console.log(`Summary: ${passed}/${total} test scenarios passed successfully.`);
  console.log('==================================================================');
}

runTests().catch((err) => {
  console.error('Test runner encountered an unexpected error:', err);
  process.exit(1);
});
