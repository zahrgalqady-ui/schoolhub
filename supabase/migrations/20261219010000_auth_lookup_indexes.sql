CREATE INDEX IF NOT EXISTS users_email_lower_idx    ON schoolhub.users (lower(email));
CREATE INDEX IF NOT EXISTS users_username_lower_idx ON schoolhub.users (lower(username));
CREATE INDEX IF NOT EXISTS teachers_phone_trim_idx  ON schoolhub.teachers (trim(phone));
CREATE INDEX IF NOT EXISTS teachers_user_id_idx     ON schoolhub.teachers (user_id);
