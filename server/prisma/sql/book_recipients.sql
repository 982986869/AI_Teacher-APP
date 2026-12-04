-- Books (the "Personalized section") are shared with chosen students, not a whole class.
--
-- A student sees a book — its shelf card, its chapters and every generated section —
-- only if they have a row here AND the existing gates are open (book published, chapter
-- visible, section published). A book shared with nobody reaches nobody, so books that
-- were class-wide before this change need students picked on the admin Books page.
--
-- Idempotent; safe to re-run. Apply BEFORE deploying the code that reads it:
--   psql "$DATABASE_URL" -f prisma/sql/book_recipients.sql

CREATE TABLE IF NOT EXISTS book_recipients (
  book_id     uuid NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  student_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  added_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  added_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (book_id, student_id)
);

-- "Which books does this student have" is the query behind their shelf.
CREATE INDEX IF NOT EXISTS book_recipients_student ON book_recipients (student_id);
