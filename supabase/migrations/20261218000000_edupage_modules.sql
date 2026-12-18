-- =============================================================================
-- Migration: 20261218000000_edupage_modules.sql
-- Purpose:   Add database persistence tables for EduPage modules:
--            teacher_substitutions, student_grades, school_invoices,
--            canteen_items, and student_pickups.
-- Schema:    schoolhub (isolated from public)
-- =============================================================================

BEGIN;

-- 1. Teacher Substitutions (الحصص البديلة وتغطية المعلمين)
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

CREATE INDEX IF NOT EXISTS teacher_substitutions_date_idx
  ON schoolhub.teacher_substitutions(substitution_date);
CREATE INDEX IF NOT EXISTS teacher_substitutions_group_idx
  ON schoolhub.teacher_substitutions(group_id);
CREATE INDEX IF NOT EXISTS teacher_substitutions_absent_idx
  ON schoolhub.teacher_substitutions(absent_teacher_id);
CREATE INDEX IF NOT EXISTS teacher_substitutions_sub_idx
  ON schoolhub.teacher_substitutions(substitute_teacher_id);

-- 2. Student Grades (دفتر الدرجات والتقييمات)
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

CREATE UNIQUE INDEX IF NOT EXISTS student_grades_unique_idx
  ON schoolhub.student_grades(student_id, subject_id, term);
CREATE INDEX IF NOT EXISTS student_grades_student_idx
  ON schoolhub.student_grades(student_id);
CREATE INDEX IF NOT EXISTS student_grades_subject_idx
  ON schoolhub.student_grades(subject_id);

-- 3. School Invoices & Payments (الرسوم والفواتير المدرسية)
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
  CONSTRAINT school_invoices_status_chk
    CHECK (status IN ('unpaid', 'paid', 'overdue', 'cancelled'))
);

CREATE INDEX IF NOT EXISTS school_invoices_student_idx
  ON schoolhub.school_invoices(student_id);
CREATE INDEX IF NOT EXISTS school_invoices_status_idx
  ON schoolhub.school_invoices(status);

-- 4. Canteen Menu Items (قائمة المقصف المدرسي)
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

CREATE INDEX IF NOT EXISTS canteen_items_available_idx
  ON schoolhub.canteen_items(is_available);

-- 5. Student Pick Up Queue (طابور انصراف واستلام الطلاب)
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
  CONSTRAINT student_pickups_status_chk
    CHECK (status IN ('waiting', 'arrived', 'ready', 'picked_up'))
);

CREATE INDEX IF NOT EXISTS student_pickups_date_idx
  ON schoolhub.student_pickups(pickup_date);
CREATE INDEX IF NOT EXISTS student_pickups_student_idx
  ON schoolhub.student_pickups(student_id);

COMMIT;
