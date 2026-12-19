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
