import { eq } from 'drizzle-orm';
import { getDb, type AppDatabase } from '../db.ts';
import {
  permissions,
  rolePermissions,
  roles,
  userPermissionOverrides,
  users,
} from '../schema.ts';

export type PermissionDenialReason =
  | 'INVALID_INPUT'
  | 'USER_NOT_FOUND'
  | 'INACTIVE_USER'
  | 'NO_ROLE'
  | 'PERMISSION_NOT_FOUND'
  | 'USER_EXPLICIT_DENY'
  | 'ROLE_NOT_ASSIGNED'
  | 'DATABASE_ERROR';

export type PermissionGrantReason =
  | 'USER_EXPLICIT_GRANT'
  | 'ROLE_ASSIGNED';

export type PermissionEvaluationReason = PermissionDenialReason | PermissionGrantReason;

export interface PermissionEvaluationResult {
  granted: boolean;
  reason: PermissionEvaluationReason;
  permissionCode: string;
  userId: string;
  details?: string;
}

export interface UserEffectivePermissions {
  userId: string;
  isActive: boolean;
  roleId: string | null;
  roleName: string | null;
  permissionVersion: number;
  permissions: string[];
  deniedPermissions: string[];
  overrides: Record<string, boolean>;
  rolePermissions: string[];
}

export class PermissionServiceError extends Error {
  public readonly code: string;
  public override readonly cause?: unknown;

  constructor(message: string, code = 'PERMISSION_SERVICE_ERROR', cause?: unknown) {
    super(message);
    this.name = 'PermissionServiceError';
    this.code = code;
    this.cause = cause;
  }
}

/**
 * Interface defining the minimal data store operations required by the PermissionService.
 * Enables clean dependency injection and isolated testing without touching live databases.
 */
export interface PermissionDataStore {
  getUserWithRole(userId: string): Promise<{
    id: string;
    isActive: boolean;
    roleId: string | null;
    permissionVersion: number;
    roleName: string | null;
  } | null>;

  getAllPermissions(): Promise<Array<{
    id: string;
    code: string;
    name: string;
    category: string;
  }>>;

  getRolePermissionIds(roleId: string): Promise<string[]>;

  getUserOverrides(userId: string): Promise<Array<{
    permissionId: string;
    isAllowed: boolean;
  }>>;
}

/**
 * Default production implementation using Drizzle ORM.
 */
export class DrizzlePermissionDataStore implements PermissionDataStore {
  private dbProvider: () => AppDatabase;

  constructor(dbProvider: () => AppDatabase = getDb) {
    this.dbProvider = dbProvider;
  }

  private get db(): AppDatabase {
    return this.dbProvider();
  }

  async getUserWithRole(userId: string) {
    const [row] = await this.db
      .select({
        id: users.id,
        isActive: users.isActive,
        roleId: users.roleId,
        permissionVersion: users.permissionVersion,
        roleName: roles.name,
      })
      .from(users)
      .leftJoin(roles, eq(users.roleId, roles.id))
      .where(eq(users.id, userId))
      .limit(1);

    return row ?? null;
  }

  async getAllPermissions() {
    return this.db
      .select({
        id: permissions.id,
        code: permissions.code,
        name: permissions.name,
        category: permissions.category,
      })
      .from(permissions);
  }

  async getRolePermissionIds(roleId: string) {
    const rows = await this.db
      .select({
        permissionId: rolePermissions.permissionId,
      })
      .from(rolePermissions)
      .where(eq(rolePermissions.roleId, roleId));

    return rows.map((r) => r.permissionId);
  }

  async getUserOverrides(userId: string) {
    return this.db
      .select({
        permissionId: userPermissionOverrides.permissionId,
        isAllowed: userPermissionOverrides.isAllowed,
      })
      .from(userPermissionOverrides)
      .where(eq(userPermissionOverrides.userId, userId));
  }
}

/**
 * Centralized Dynamic Permission Service.
 * Resolves permissions using strict hierarchical precedence:
 *   1. Inactive or nonexistent user -> DENY
 *   2. Missing or unknown permission -> DENY
 *   3. Explicit user DENY override -> DENY
 *   4. Explicit user GRANT override -> ALLOW
 *   5. No user override: evaluate role assignment
 *   6. Missing or disabled role assignment -> DENY
 *
 * NOTE: Admin role is NOT automatically granted permissions;
 * all checks evaluate permissions explicitly.
 * Fail-closed design ensures unexpected errors result in DENY.
 */
export class PermissionService {
  private dataStore: PermissionDataStore;

  constructor(dataStoreOrDb?: PermissionDataStore | (() => AppDatabase)) {
    if (!dataStoreOrDb) {
      this.dataStore = new DrizzlePermissionDataStore();
    } else if (typeof dataStoreOrDb === 'function') {
      this.dataStore = new DrizzlePermissionDataStore(dataStoreOrDb);
    } else {
      this.dataStore = dataStoreOrDb;
    }
  }

  /**
   * Evaluates a single permission for a user with comprehensive reason reporting.
   * Never throws on internal error; instead fails closed and reports DATABASE_ERROR.
   */
  async evaluatePermission(
    userId: string,
    permissionCode: string,
  ): Promise<PermissionEvaluationResult> {
    const sanitizedUserId = typeof userId === 'string' ? userId.trim() : '';
    const sanitizedCode = typeof permissionCode === 'string' ? permissionCode.trim() : '';

    if (!sanitizedUserId || !sanitizedCode) {
      return {
        granted: false,
        reason: 'INVALID_INPUT',
        permissionCode: sanitizedCode || (permissionCode ?? ''),
        userId: sanitizedUserId || (userId ?? ''),
        details: 'User ID and permission code must be non-empty strings',
      };
    }

    try {
      // 1. Inactive or nonexistent user: DENY
      const user = await this.dataStore.getUserWithRole(sanitizedUserId);
      if (!user) {
        return {
          granted: false,
          reason: 'USER_NOT_FOUND',
          permissionCode: sanitizedCode,
          userId: sanitizedUserId,
        };
      }

      if (!user.isActive) {
        return {
          granted: false,
          reason: 'INACTIVE_USER',
          permissionCode: sanitizedCode,
          userId: sanitizedUserId,
        };
      }

      // 2. Missing or inactive permission: DENY
      const allPermissions = await this.dataStore.getAllPermissions();
      const targetPermission = allPermissions.find((p) => p.code === sanitizedCode);
      if (!targetPermission) {
        return {
          granted: false,
          reason: 'PERMISSION_NOT_FOUND',
          permissionCode: sanitizedCode,
          userId: sanitizedUserId,
        };
      }

      // Fetch user overrides
      const overrides = await this.dataStore.getUserOverrides(sanitizedUserId);
      const userOverride = overrides.find((o) => o.permissionId === targetPermission.id);

      // 3. Explicit user DENY: DENY
      if (userOverride && !userOverride.isAllowed) {
        return {
          granted: false,
          reason: 'USER_EXPLICIT_DENY',
          permissionCode: sanitizedCode,
          userId: sanitizedUserId,
        };
      }

      // 4. Explicit user GRANT: ALLOW
      if (userOverride && userOverride.isAllowed) {
        return {
          granted: true,
          reason: 'USER_EXPLICIT_GRANT',
          permissionCode: sanitizedCode,
          userId: sanitizedUserId,
        };
      }

      // 5. No user override: evaluate the role's permission assignment
      if (!user.roleId) {
        return {
          granted: false,
          reason: 'NO_ROLE',
          permissionCode: sanitizedCode,
          userId: sanitizedUserId,
        };
      }

      const rolePermissionIds = await this.dataStore.getRolePermissionIds(user.roleId);
      const hasRoleAssignment = rolePermissionIds.includes(targetPermission.id);

      if (hasRoleAssignment) {
        return {
          granted: true,
          reason: 'ROLE_ASSIGNED',
          permissionCode: sanitizedCode,
          userId: sanitizedUserId,
        };
      }

      // 6. Missing or disabled role assignment: DENY
      return {
        granted: false,
        reason: 'ROLE_NOT_ASSIGNED',
        permissionCode: sanitizedCode,
        userId: sanitizedUserId,
      };
    } catch (error) {
      // Fail closed: unexpected errors must never grant permissions
      return {
        granted: false,
        reason: 'DATABASE_ERROR',
        permissionCode: sanitizedCode,
        userId: sanitizedUserId,
        details: error instanceof Error ? error.message : 'Unknown database error',
      };
    }
  }

  /**
   * Retrieves all effective permissions for a user.
   * Combines active catalog permissions, role assignments, and explicit user overrides.
   */
  async getEffectivePermissions(userId: string): Promise<UserEffectivePermissions> {
    const sanitizedUserId = typeof userId === 'string' ? userId.trim() : '';

    if (!sanitizedUserId) {
      return {
        userId: '',
        isActive: false,
        roleId: null,
        roleName: null,
        permissionVersion: 0,
        permissions: [],
        deniedPermissions: [],
        overrides: {},
        rolePermissions: [],
      };
    }

    try {
      const user = await this.dataStore.getUserWithRole(sanitizedUserId);
      if (!user || !user.isActive) {
        const allPerms = await this.dataStore.getAllPermissions().catch(() => []);
        return {
          userId: sanitizedUserId,
          isActive: user?.isActive ?? false,
          roleId: user?.roleId ?? null,
          roleName: user?.roleName ?? null,
          permissionVersion: user?.permissionVersion ?? 0,
          permissions: [],
          deniedPermissions: allPerms.map((p) => p.code),
          overrides: {},
          rolePermissions: [],
        };
      }

      const allPerms = await this.dataStore.getAllPermissions();
      const permIdToCode = new Map<string, string>();
      for (const p of allPerms) {
        permIdToCode.set(p.id, p.code);
      }

      let rolePermIds: string[] = [];
      if (user.roleId) {
        rolePermIds = await this.dataStore.getRolePermissionIds(user.roleId);
      }
      const rolePermSet = new Set(rolePermIds);

      const rawOverrides = await this.dataStore.getUserOverrides(sanitizedUserId);
      const overrideMap = new Map<string, boolean>();
      const overrideCodeMap: Record<string, boolean> = {};

      for (const o of rawOverrides) {
        overrideMap.set(o.permissionId, o.isAllowed);
        const code = permIdToCode.get(o.permissionId);
        if (code) {
          overrideCodeMap[code] = o.isAllowed;
        }
      }

      const grantedCodes: string[] = [];
      const deniedCodes: string[] = [];
      const roleGrantedCodes: string[] = [];

      for (const p of allPerms) {
        const isRoleAssigned = rolePermSet.has(p.id);
        if (isRoleAssigned) {
          roleGrantedCodes.push(p.code);
        }

        const override = overrideMap.get(p.id);
        if (override !== undefined) {
          if (override) {
            grantedCodes.push(p.code);
          } else {
            deniedCodes.push(p.code);
          }
        } else if (isRoleAssigned) {
          grantedCodes.push(p.code);
        } else {
          deniedCodes.push(p.code);
        }
      }

      return {
        userId: sanitizedUserId,
        isActive: user.isActive,
        roleId: user.roleId,
        roleName: user.roleName,
        permissionVersion: user.permissionVersion,
        permissions: grantedCodes,
        deniedPermissions: deniedCodes,
        overrides: overrideCodeMap,
        rolePermissions: roleGrantedCodes,
      };
    } catch (error) {
      throw new PermissionServiceError(
        'Failed to retrieve effective permissions',
        'DATABASE_ERROR',
        error,
      );
    }
  }

  /**
   * Checks if user has a specific permission.
   * Always fails closed (returns false) on error or denial.
   */
  async hasPermission(userId: string, permissionCode: string): Promise<boolean> {
    const result = await this.evaluatePermission(userId, permissionCode);
    return result.granted;
  }

  /**
   * Checks if user has ALL of the specified permissions.
   * Fails closed if list is empty or invalid.
   */
  async hasAllPermissions(userId: string, permissionCodes: string[]): Promise<boolean> {
    if (!Array.isArray(permissionCodes) || permissionCodes.length === 0) {
      return false;
    }

    const sanitizedCodes = [
      ...new Set(
        permissionCodes
          .filter((c): c is string => typeof c === 'string')
          .map((c) => c.trim())
          .filter((c) => c.length > 0),
      ),
    ];

    if (sanitizedCodes.length === 0) {
      return false;
    }

    try {
      const effective = await this.getEffectivePermissions(userId);
      if (!effective.isActive || effective.permissions.length === 0) {
        return false;
      }

      const grantedSet = new Set(effective.permissions);
      return sanitizedCodes.every((code) => grantedSet.has(code));
    } catch {
      return false;
    }
  }

  /**
   * Checks if user has ANY of the specified permissions.
   * Fails closed if list is empty or invalid.
   */
  async hasAnyPermission(userId: string, permissionCodes: string[]): Promise<boolean> {
    if (!Array.isArray(permissionCodes) || permissionCodes.length === 0) {
      return false;
    }

    const sanitizedCodes = [
      ...new Set(
        permissionCodes
          .filter((c): c is string => typeof c === 'string')
          .map((c) => c.trim())
          .filter((c) => c.length > 0),
      ),
    ];

    if (sanitizedCodes.length === 0) {
      return false;
    }

    try {
      const effective = await this.getEffectivePermissions(userId);
      if (!effective.isActive || effective.permissions.length === 0) {
        return false;
      }

      const grantedSet = new Set(effective.permissions);
      return sanitizedCodes.some((code) => grantedSet.has(code));
    } catch {
      return false;
    }
  }
}

// Default singleton instance
export const permissionService = new PermissionService();

// Standalone function exports matching project patterns
export async function evaluatePermission(
  userId: string,
  permissionCode: string,
): Promise<PermissionEvaluationResult> {
  return permissionService.evaluatePermission(userId, permissionCode);
}

export async function getEffectivePermissions(userId: string): Promise<UserEffectivePermissions> {
  return permissionService.getEffectivePermissions(userId);
}

export async function hasPermission(userId: string, permissionCode: string): Promise<boolean> {
  return permissionService.hasPermission(userId, permissionCode);
}

export async function hasAllPermissions(
  userId: string,
  permissionCodes: string[],
): Promise<boolean> {
  return permissionService.hasAllPermissions(userId, permissionCodes);
}

export async function hasAnyPermission(
  userId: string,
  permissionCodes: string[],
): Promise<boolean> {
  return permissionService.hasAnyPermission(userId, permissionCodes);
}
