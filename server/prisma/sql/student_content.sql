-- Personal content: an admin gives a file, a video link or a note to chosen students.
-- One row per item, one row per student who received it — a PDF sent to 40 students
-- is stored once. Nothing here is class-wide: a student who registers later gets
-- nothing automatically; the admin sees them with "nothing given yet" and adds it.
-- Idempotent; no reset. Apply BEFORE deploying the code that reads it.
--
-- Apply by hand (project convention — nothing uses prisma migrate):
--   psql "$DATABASE_URL" -f prisma/sql/student_content.sql
-- No `prisma generate` needed: everything here is read and written with raw SQL.

BEGIN;

CREATE TABLE IF NOT EXISTS student_content (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title           text NOT NULL CHECK (length(trim(title)) > 0),
  -- file = an uploaded PDF / image / document, link = a video or web link, note = text only.
  kind            text NOT NULL CHECK (kind IN ('file', 'link', 'note')),
  subject         text,
  chapter         text,
  note            text,
  file_url        text,
  file_name       text,
  file_size       bigint,
  file_mime       text,
  link_url        text CHECK (link_url IS NULL OR link_url ~* '^https?://'),
  -- The class the admin was looking at when sending. Only for the admin's own lists;
  -- who sees an item is decided by student_content_recipients alone.
  class_level     int CHECK (class_level IS NULL OR class_level BETWEEN 1 AND 12),
  created_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  created_by_name text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  -- Soft delete, so "Delete everywhere" can be undone.
  deleted_at      timestamptz,
  CHECK (kind <> 'file' OR file_url IS NOT NULL),
  CHECK (kind <> 'link' OR link_url IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS student_content_class_idx
  ON student_content (class_level, created_at DESC) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS student_content_recipients (
  content_id  uuid NOT NULL REFERENCES student_content(id) ON DELETE CASCADE,
  student_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  added_at    timestamptz NOT NULL DEFAULT now(),
  added_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  -- First time the student opened it; NULL = not opened yet ("new" in the app).
  opened_at   timestamptz,
  PRIMARY KEY (content_id, student_id)
);
CREATE INDEX IF NOT EXISTS student_content_recipients_student_idx
  ON student_content_recipients (student_id);

COMMIT;
