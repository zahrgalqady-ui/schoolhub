import type {
  AuthUser,
  GroupStudentDto,
  PaginatedResponse,
  ParentChildrenResponseDto,
  StudentParentsResponseDto,
} from '../../shared/schemas.ts';
import { apiRequest } from './api.ts';

export const DIRECTORY_PAGE_LIMIT = 100;

export async function fetchAllParentUsers(): Promise<AuthUser[]> {
  const items: AuthUser[] = [];
  let offset = 0;

  while (true) {
    const page = await apiRequest<PaginatedResponse<AuthUser>>(
      `/api/users?role=parent&limit=${DIRECTORY_PAGE_LIMIT}&offset=${offset}`,
    );
    items.push(...page.items);
    offset += page.items.length;
    if (items.length >= page.total || page.items.length === 0) {
      break;
    }
  }

  return items;
}

export async function fetchAllStudentsDirectory(): Promise<GroupStudentDto[]> {
  const items: GroupStudentDto[] = [];
  let offset = 0;

  while (true) {
    const page = await apiRequest<PaginatedResponse<GroupStudentDto>>(
      `/api/students?limit=${DIRECTORY_PAGE_LIMIT}&offset=${offset}`,
    );
    items.push(...page.items);
    offset += page.items.length;
    if (items.length >= page.total || page.items.length === 0) {
      break;
    }
  }

  return items;
}

export async function fetchParentChildren(parentUserId: string): Promise<ParentChildrenResponseDto> {
  return apiRequest<ParentChildrenResponseDto>(`/api/users/${parentUserId}/children`);
}

export async function fetchStudentParents(studentIdOrUserId: string): Promise<StudentParentsResponseDto> {
  return apiRequest<StudentParentsResponseDto>(`/api/students/${studentIdOrUserId}/parents`);
}

export function filterStudentsForLinking(
  students: readonly GroupStudentDto[],
  searchTerm: string,
): GroupStudentDto[] {
  const normalized = searchTerm.trim().toLowerCase();
  if (!normalized) {
    return [...students];
  }
  return students.filter((student) => {
    const haystacks = [
      student.fullName,
      student.username,
      student.email,
      student.studentCode,
      student.groupName ?? '',
    ];
    return haystacks.some((value) => value.toLowerCase().includes(normalized));
  });
}

export function sanitizeNewStudentIdsToLink(
  selectedStudentIds: readonly string[],
  alreadyLinkedStudentIds: ReadonlySet<string>,
): string[] {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const id of selectedStudentIds) {
    if (!id || seen.has(id) || alreadyLinkedStudentIds.has(id)) {
      continue;
    }
    seen.add(id);
    unique.push(id);
  }
  return unique;
}
