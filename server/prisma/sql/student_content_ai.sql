-- Student Content: "Make AI study material" from an uploaded PDF.
--
-- When an admin picks that option, the PDF also goes through the Books pipeline (text →
-- chapters) and the resulting book is shared with the same students (book_recipients).
-- book_id links the item to that book. Nothing AI-made reaches a student until an admin
-- has generated it, read it and published it (book, chapter and section gates).
--
-- Needs book_recipients.sql. Idempotent; apply BEFORE deploying the code:
--   psql "$DATABASE_URL" -f prisma/sql/student_content_ai.sql

ALTER TABLE student_content ADD COLUMN IF NOT EXISTS book_id uuid;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'student_content_book_fkey') THEN
    -- SET NULL: deleting the book leaves the shared file in place.
    ALTER TABLE student_content ADD CONSTRAINT student_content_book_fkey
      FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS student_content_book ON student_content (book_id) WHERE book_id IS NOT NULL;
