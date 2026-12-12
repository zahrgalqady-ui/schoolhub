import { GenericWebRepository } from './GenericWebRepository.ts';
import type { LocalAcademicYear, LocalGroup, LocalStudent, LocalTeacher, LocalSubject, LocalRoom, LocalPeriod } from '../database/webDb.ts';

export class AcademicYearRepository extends GenericWebRepository<LocalAcademicYear> {
  constructor() {
    super('academic_years', 'academic_year');
  }
}

export class GroupRepository extends GenericWebRepository<LocalGroup> {
  constructor() {
    super('groups', 'group');
  }
}

export class StudentRepository extends GenericWebRepository<LocalStudent> {
  constructor() {
    super('students', 'student');
  }
}

export class TeacherRepository extends GenericWebRepository<LocalTeacher> {
  constructor() {
    super('teachers', 'teacher');
  }
}

export class SubjectRepository extends GenericWebRepository<LocalSubject> {
  constructor() {
    super('subjects', 'subject');
  }
}

export class RoomRepository extends GenericWebRepository<LocalRoom> {
  constructor() {
    super('rooms', 'room');
  }
}

export class PeriodRepository extends GenericWebRepository<LocalPeriod> {
  constructor() {
    super('periods', 'period');
  }
}

export const academicYearRepo = new AcademicYearRepository();
export const groupRepo = new GroupRepository();
export const studentRepo = new StudentRepository();
export const teacherRepo = new TeacherRepository();
export const subjectRepo = new SubjectRepository();
export const roomRepo = new RoomRepository();
export const periodRepo = new PeriodRepository();
