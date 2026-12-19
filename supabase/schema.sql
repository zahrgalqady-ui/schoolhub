-- SchoolHub PostgreSQL Schema for Supabase
-- Run this script in the Supabase SQL Editor before starting the server.
-- All tables live inside the dedicated "schoolhub" schema so they never conflict with other tables in "public".
-- All timestamps are stored in UTC (TIMESTAMPTZ) and all primary keys are UUIDs.
-- Uses PostgreSQL 13+ built-in gen_random_uuid().

CREATE SCHEMA IF NOT EXISTS schoolhub;

CREATE TABLE IF NOT EXISTS schoolhub.roles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(32) NOT NULL UNIQUE,
  description VARCHAR(255),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO schoolhub.roles (name, description) VALUES
  ('admin', 'School administrator with full system access'),
  ('teacher', 'Instructor managing lessons, attendance, and messages'),
  ('student', 'Student viewing group timetable, homework, and messages'),
  ('parent', 'Parent with read-only access to linked children')
ON CONFLICT (name) DO NOTHING;

CREATE TABLE IF NOT EXISTS schoolhub.users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  role_id UUID NOT NULL REFERENCES schoolhub.roles(id) ON DELETE RESTRICT,
  username VARCHAR(64) NOT NULL UNIQUE,
  email VARCHAR(255) NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  full_name VARCHAR(150) NOT NULL,
  preferred_lang VARCHAR(5) NOT NULL DEFAULT 'en',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  force_password_change BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS users_role_id_idx ON schoolhub.users(role_id);
CREATE INDEX IF NOT EXISTS users_is_active_idx ON schoolhub.users(is_active);

CREATE TABLE IF NOT EXISTS schoolhub.sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES schoolhub.users(id) ON DELETE CASCADE,
  token_hash VARCHAR(128) NOT NULL UNIQUE,
  ip_address VARCHAR(64),
  user_agent VARCHAR(512),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON schoolhub.sessions(user_id);
CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON schoolhub.sessions(expires_at);

CREATE TABLE IF NOT EXISTS schoolhub.academic_years (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(100) NOT NULL UNIQUE,
  start_date VARCHAR(20) NOT NULL,
  end_date VARCHAR(20) NOT NULL,
  is_current BOOLEAN NOT NULL DEFAULT FALSE,
  week_days JSONB NOT NULL DEFAULT '["sun","mon","tue","wed","thu"]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Partial unique index ensuring at most one current academic year
CREATE UNIQUE INDEX IF NOT EXISTS academic_years_single_current_idx
  ON schoolhub.academic_years(is_current)
  WHERE is_current = TRUE;

CREATE TABLE IF NOT EXISTS schoolhub.groups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(120) NOT NULL,
  grade_level VARCHAR(64) NOT NULL,
  academic_year_id UUID REFERENCES schoolhub.academic_years(id) ON DELETE SET NULL,
  academic_year VARCHAR(32) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS groups_academic_year_id_idx ON schoolhub.groups(academic_year_id);
CREATE UNIQUE INDEX IF NOT EXISTS groups_name_year_unique_idx ON schoolhub.groups(name, academic_year);

CREATE TABLE IF NOT EXISTS schoolhub.students (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES schoolhub.users(id) ON DELETE CASCADE,
  group_id UUID REFERENCES schoolhub.groups(id) ON DELETE SET NULL,
  student_code VARCHAR(64) NOT NULL UNIQUE,
  date_of_birth VARCHAR(20),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS students_user_id_idx ON schoolhub.students(user_id);
CREATE INDEX IF NOT EXISTS students_group_id_idx ON schoolhub.students(group_id);

CREATE TABLE IF NOT EXISTS schoolhub.parent_students (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_user_id UUID NOT NULL REFERENCES schoolhub.users(id) ON DELETE CASCADE,
  student_id UUID NOT NULL REFERENCES schoolhub.students(id) ON DELETE CASCADE,
  relationship VARCHAR(64) NOT NULL DEFAULT 'parent',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS parent_students_unique_idx ON schoolhub.parent_students(parent_user_id, student_id);
CREATE INDEX IF NOT EXISTS parent_students_parent_user_id_idx ON schoolhub.parent_students(parent_user_id);
CREATE INDEX IF NOT EXISTS parent_students_student_id_idx ON schoolhub.parent_students(student_id);

CREATE TABLE IF NOT EXISTS schoolhub.teachers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES schoolhub.users(id) ON DELETE CASCADE,
  employee_code VARCHAR(64) NOT NULL UNIQUE,
  specialization VARCHAR(150),
  phone VARCHAR(40),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS teachers_user_id_idx ON schoolhub.teachers(user_id);

CREATE TABLE IF NOT EXISTS schoolhub.subjects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(120) NOT NULL,
  name_ar VARCHAR(120),
  code VARCHAR(32) NOT NULL UNIQUE,
  color VARCHAR(24) NOT NULL DEFAULT '#2563EB',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS schoolhub.teacher_subjects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  teacher_id UUID NOT NULL REFERENCES schoolhub.teachers(id) ON DELETE CASCADE,
  subject_id UUID NOT NULL REFERENCES schoolhub.subjects(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS teacher_subjects_unique_idx ON schoolhub.teacher_subjects(teacher_id, subject_id);
CREATE INDEX IF NOT EXISTS teacher_subjects_teacher_id_idx ON schoolhub.teacher_subjects(teacher_id);
CREATE INDEX IF NOT EXISTS teacher_subjects_subject_id_idx ON schoolhub.teacher_subjects(subject_id);

CREATE TABLE IF NOT EXISTS schoolhub.rooms (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(100) NOT NULL UNIQUE,
  building VARCHAR(100),
  capacity INTEGER NOT NULL DEFAULT 30,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS schoolhub.periods (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_index INTEGER NOT NULL UNIQUE,
  label VARCHAR(80) NOT NULL,
  label_ar VARCHAR(80),
  start_time VARCHAR(10) NOT NULL,
  end_time VARCHAR(10) NOT NULL,
  is_break BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS schoolhub.timetable_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id UUID NOT NULL REFERENCES schoolhub.groups(id) ON DELETE CASCADE,
  day VARCHAR(10) NOT NULL,
  period_id UUID NOT NULL REFERENCES schoolhub.periods(id) ON DELETE CASCADE,
  subject_id UUID NOT NULL REFERENCES schoolhub.subjects(id) ON DELETE RESTRICT,
  teacher_id UUID NOT NULL REFERENCES schoolhub.teachers(id) ON DELETE RESTRICT,
  room_id UUID NOT NULL REFERENCES schoolhub.rooms(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS timetable_group_slot_unique_idx ON schoolhub.timetable_entries(group_id, day, period_id);
CREATE UNIQUE INDEX IF NOT EXISTS timetable_teacher_slot_unique_idx ON schoolhub.timetable_entries(teacher_id, day, period_id);
CREATE UNIQUE INDEX IF NOT EXISTS timetable_room_slot_unique_idx ON schoolhub.timetable_entries(room_id, day, period_id);
CREATE INDEX IF NOT EXISTS timetable_group_id_idx ON schoolhub.timetable_entries(group_id);
CREATE INDEX IF NOT EXISTS timetable_teacher_id_idx ON schoolhub.timetable_entries(teacher_id);
CREATE INDEX IF NOT EXISTS timetable_room_id_idx ON schoolhub.timetable_entries(room_id);
CREATE INDEX IF NOT EXISTS timetable_period_id_idx ON schoolhub.timetable_entries(period_id);
CREATE INDEX IF NOT EXISTS timetable_subject_id_idx ON schoolhub.timetable_entries(subject_id);

CREATE TABLE IF NOT EXISTS schoolhub.lessons (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title VARCHAR(200) NOT NULL,
  lesson_date VARCHAR(20) NOT NULL,
  subject_id UUID NOT NULL REFERENCES schoolhub.subjects(id) ON DELETE RESTRICT,
  group_id UUID NOT NULL REFERENCES schoolhub.groups(id) ON DELETE CASCADE,
  teacher_id UUID NOT NULL REFERENCES schoolhub.teachers(id) ON DELETE RESTRICT,
  period_id UUID REFERENCES schoolhub.periods(id) ON DELETE SET NULL,
  objectives TEXT,
  notes TEXT,
  homework TEXT,
  status VARCHAR(20) NOT NULL DEFAULT 'planned',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS lessons_group_id_idx ON schoolhub.lessons(group_id);
CREATE INDEX IF NOT EXISTS lessons_teacher_id_idx ON schoolhub.lessons(teacher_id);
CREATE INDEX IF NOT EXISTS lessons_subject_id_idx ON schoolhub.lessons(subject_id);
CREATE INDEX IF NOT EXISTS lessons_period_id_idx ON schoolhub.lessons(period_id);
CREATE INDEX IF NOT EXISTS lessons_date_idx ON schoolhub.lessons(lesson_date);

CREATE TABLE IF NOT EXISTS schoolhub.lesson_files (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lesson_id UUID NOT NULL REFERENCES schoolhub.lessons(id) ON DELETE CASCADE,
  title VARCHAR(200) NOT NULL,
  url TEXT NOT NULL,
  file_type VARCHAR(40) NOT NULL DEFAULT 'link',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS lesson_files_lesson_id_idx ON schoolhub.lesson_files(lesson_id);

CREATE TABLE IF NOT EXISTS schoolhub.attendance (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lesson_id UUID NOT NULL REFERENCES schoolhub.lessons(id) ON DELETE CASCADE,
  student_id UUID NOT NULL REFERENCES schoolhub.students(id) ON DELETE CASCADE,
  status VARCHAR(20) NOT NULL DEFAULT 'present',
  remarks VARCHAR(300),
  recorded_by UUID REFERENCES schoolhub.users(id) ON DELETE SET NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS attendance_lesson_student_unique_idx ON schoolhub.attendance(lesson_id, student_id);
CREATE INDEX IF NOT EXISTS attendance_lesson_id_idx ON schoolhub.attendance(lesson_id);
CREATE INDEX IF NOT EXISTS attendance_student_id_idx ON schoolhub.attendance(student_id);
CREATE INDEX IF NOT EXISTS attendance_recorded_by_idx ON schoolhub.attendance(recorded_by);

CREATE TABLE IF NOT EXISTS schoolhub.messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sender_id UUID NOT NULL REFERENCES schoolhub.users(id) ON DELETE CASCADE,
  recipient_id UUID NOT NULL REFERENCES schoolhub.users(id) ON DELETE CASCADE,
  subject VARCHAR(200) NOT NULL,
  body TEXT NOT NULL,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS messages_sender_id_idx ON schoolhub.messages(sender_id);
CREATE INDEX IF NOT EXISTS messages_recipient_id_idx ON schoolhub.messages(recipient_id);
CREATE INDEX IF NOT EXISTS messages_is_read_idx ON schoolhub.messages(is_read);

CREATE TABLE IF NOT EXISTS schoolhub.announcements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  author_id UUID NOT NULL REFERENCES schoolhub.users(id) ON DELETE CASCADE,
  group_id UUID REFERENCES schoolhub.groups(id) ON DELETE CASCADE,
  title VARCHAR(200) NOT NULL,
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS announcements_author_id_idx ON schoolhub.announcements(author_id);
CREATE INDEX IF NOT EXISTS announcements_group_id_idx ON schoolhub.announcements(group_id);

CREATE TABLE IF NOT EXISTS schoolhub.notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES schoolhub.users(id) ON DELETE CASCADE,
  type VARCHAR(40) NOT NULL,
  title VARCHAR(200) NOT NULL,
  body TEXT NOT NULL,
  link VARCHAR(300),
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS notifications_user_id_idx ON schoolhub.notifications(user_id);
CREATE INDEX IF NOT EXISTS notifications_is_read_idx ON schoolhub.notifications(is_read);

CREATE TABLE IF NOT EXISTS schoolhub.background_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  type VARCHAR(64) NOT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'pending',
  total_items INTEGER NOT NULL DEFAULT 0,
  processed_items INTEGER NOT NULL DEFAULT 0,
  result JSONB,
  error TEXT,
  created_by UUID REFERENCES schoolhub.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS background_jobs_created_by_idx ON schoolhub.background_jobs(created_by);
CREATE INDEX IF NOT EXISTS background_jobs_status_idx ON schoolhub.background_jobs(status);

-- EduPage Modules Tables
CREATE TABLE IF NOT EXISTS schoolhub.teacher_substitutions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  substitution_date VARCHAR(20) NOT NULL,
  period_id UUID NOT NULL REFERENCES schoolhub.periods(id) ON DELETE CASCADE,
  group_id UUID NOT NULL REFERENCES schoolhub.groups(id) ON DELETE CASCADE,
  subject_id UUID NOT NULL REFERENCES schoolhub.subjects(id) ON DELETE RESTRICT,
  absent_teacher_id UUID NOT NULL REFERENCES schoolhub.teachers(id) ON DELETE RESTRICT,
  substitute_teacher_id UUID NOT NULL REFERENCES schoolhub.teachers(id) ON DELETE RESTRICT,
  room_id UUID REFERENCES schoolhub.rooms(id) ON DELETE SET NULL,
  reason VARCHAR(255),
  status VARCHAR(24) NOT NULL DEFAULT 'confirmed',
  created_by UUID REFERENCES schoolhub.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT teacher_substitutions_status_chk
    CHECK (status IN ('pending', 'confirmed', 'cancelled')),
  CONSTRAINT teacher_substitutions_different_teachers_chk
    CHECK (absent_teacher_id <> substitute_teacher_id)
);

CREATE INDEX IF NOT EXISTS teacher_substitutions_date_idx ON schoolhub.teacher_substitutions(substitution_date);
CREATE INDEX IF NOT EXISTS teacher_substitutions_group_idx ON schoolhub.teacher_substitutions(group_id);

CREATE TABLE IF NOT EXISTS schoolhub.student_grades (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES schoolhub.students(id) ON DELETE CASCADE,
  subject_id UUID NOT NULL REFERENCES schoolhub.subjects(id) ON DELETE RESTRICT,
  academic_year_id UUID REFERENCES schoolhub.academic_years(id) ON DELETE SET NULL,
  term VARCHAR(40) NOT NULL DEFAULT 'Term 1',
  coursework_score INTEGER NOT NULL DEFAULT 0,
  midterm_score INTEGER NOT NULL DEFAULT 0,
  oral_lab_score INTEGER NOT NULL DEFAULT 0,
  final_score INTEGER NOT NULL DEFAULT 0,
  remarks VARCHAR(300),
  graded_by UUID REFERENCES schoolhub.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT student_grades_coursework_chk CHECK (coursework_score BETWEEN 0 AND 20),
  CONSTRAINT student_grades_midterm_chk CHECK (midterm_score BETWEEN 0 AND 30),
  CONSTRAINT student_grades_oral_lab_chk CHECK (oral_lab_score BETWEEN 0 AND 10),
  CONSTRAINT student_grades_final_chk CHECK (final_score BETWEEN 0 AND 40)
);

CREATE UNIQUE INDEX IF NOT EXISTS student_grades_unique_idx ON schoolhub.student_grades(student_id, subject_id, term);
CREATE INDEX IF NOT EXISTS student_grades_student_idx ON schoolhub.student_grades(student_id);

CREATE TABLE IF NOT EXISTS schoolhub.school_invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_number VARCHAR(64) NOT NULL UNIQUE,
  student_id UUID REFERENCES schoolhub.students(id) ON DELETE SET NULL,
  title VARCHAR(200) NOT NULL,
  title_ar VARCHAR(200),
  amount_cents INTEGER NOT NULL,
  currency VARCHAR(8) NOT NULL DEFAULT 'AED',
  due_date VARCHAR(20) NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'unpaid',
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT school_invoices_amount_chk CHECK (amount_cents >= 0),
  CONSTRAINT school_invoices_status_chk CHECK (status IN ('unpaid', 'paid', 'overdue', 'cancelled'))
);

CREATE INDEX IF NOT EXISTS school_invoices_student_idx ON schoolhub.school_invoices(student_id);
CREATE INDEX IF NOT EXISTS school_invoices_status_idx ON schoolhub.school_invoices(status);

CREATE TABLE IF NOT EXISTS schoolhub.canteen_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(160) NOT NULL,
  name_ar VARCHAR(160),
  description VARCHAR(300),
  description_ar VARCHAR(300),
  calories INTEGER,
  price_cents INTEGER NOT NULL,
  currency VARCHAR(8) NOT NULL DEFAULT 'AED',
  is_daily_special BOOLEAN NOT NULL DEFAULT FALSE,
  is_available BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT canteen_items_price_chk CHECK (price_cents >= 0),
  CONSTRAINT canteen_items_calories_chk CHECK (calories IS NULL OR calories >= 0)
);

CREATE INDEX IF NOT EXISTS canteen_items_available_idx ON schoolhub.canteen_items(is_available);

CREATE TABLE IF NOT EXISTS schoolhub.student_pickups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES schoolhub.students(id) ON DELETE CASCADE,
  pickup_date VARCHAR(20) NOT NULL,
  guardian_name VARCHAR(150) NOT NULL,
  gate_name VARCHAR(100) NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'waiting',
  updated_by UUID REFERENCES schoolhub.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT student_pickups_status_chk CHECK (status IN ('waiting', 'arrived', 'ready', 'picked_up'))
);

CREATE INDEX IF NOT EXISTS student_pickups_date_idx ON schoolhub.student_pickups(pickup_date);
CREATE INDEX IF NOT EXISTS student_pickups_student_idx ON schoolhub.student_pickups(student_id);

CREATE INDEX IF NOT EXISTS users_email_lower_idx    ON schoolhub.users (lower(email));
CREATE INDEX IF NOT EXISTS users_username_lower_idx ON schoolhub.users (lower(username));
CREATE INDEX IF NOT EXISTS teachers_phone_trim_idx  ON schoolhub.teachers (trim(phone));
CREATE INDEX IF NOT EXISTS teachers_user_id_idx     ON schoolhub.teachers (user_id);

CREATE TABLE IF NOT EXISTS schoolhub.student_applications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reference_code VARCHAR(32) NOT NULL UNIQUE,
  student_full_name VARCHAR(150) NOT NULL,
  date_of_birth VARCHAR(20),
  gender VARCHAR(16),
  requested_grade VARCHAR(80) NOT NULL,
  previous_school VARCHAR(160),
  guardian_name VARCHAR(150) NOT NULL,
  guardian_phone VARCHAR(40) NOT NULL,
  guardian_email VARCHAR(255) NOT NULL,
  address VARCHAR(300),
  notes VARCHAR(1000),
  status VARCHAR(24) NOT NULL DEFAULT 'pending',
  review_notes VARCHAR(1000),
  reviewed_by UUID REFERENCES schoolhub.users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  enrolled_student_id UUID REFERENCES schoolhub.students(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT student_applications_status_chk
    CHECK (status IN ('pending', 'under_review', 'approved', 'rejected', 'enrolled')),
  CONSTRAINT student_applications_gender_chk
    CHECK (gender IS NULL OR gender IN ('male', 'female'))
);

CREATE INDEX IF NOT EXISTS student_applications_status_idx ON schoolhub.student_applications(status);
CREATE INDEX IF NOT EXISTS student_applications_created_at_idx ON schoolhub.student_applications(created_at DESC);
CREATE INDEX IF NOT EXISTS student_applications_guardian_phone_idx ON schoolhub.student_applications(guardian_phone);

