-- Recurring 1:1 lessons: "Physics with Swati, every Tuesday and Thursday at 4pm".
--
-- session_series already existed from session_scheduling.sql, built for the class
-- model — it knows the teacher but not the student, because a class-wide series had no
-- single student to know. A 1:1 series does, and it is the whole point of the row.

BEGIN;

-- The other half of the pair. Nullable, because a legacy class-wide series has none.
ALTER TABLE "session_series" ADD COLUMN IF NOT EXISTS student_id uuid;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'session_series_student_fk') THEN
    ALTER TABLE "session_series" ADD CONSTRAINT session_series_student_fk
      FOREIGN KEY (student_id) REFERENCES "users"(id) ON DELETE SET NULL;
  END IF;
END $$;

-- Same widening as sessions: 'one_to_one' is a legal audience now.
ALTER TABLE "session_series" DROP CONSTRAINT IF EXISTS session_series_audience_check;
ALTER TABLE "session_series" ADD CONSTRAINT session_series_audience_check
  CHECK (audience IN ('one_to_one', 'class', 'roster', 'manual'));

-- "What is on this student's timetable" and "what is on this teacher's", which is what
-- both calendar screens ask.
CREATE INDEX IF NOT EXISTS session_series_student ON "session_series" (student_id)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS session_series_teacher ON "session_series" (teacher_id)
  WHERE deleted_at IS NULL;

-- ── Generated occurrences ─────────────────────────────────────────────────────
-- A series is a rule; the lessons are rows generated from it. Generating the same date
-- twice would double-book the teacher against himself, so the pair is unique.
--
-- Partial on deleted_at: a cancelled-and-deleted occurrence should be re-generatable,
-- otherwise deleting one lesson of a weekly series would silently remove it for ever.
CREATE UNIQUE INDEX IF NOT EXISTS sessions_series_date_unique
  ON "sessions" (series_id, series_occurrence_date)
  WHERE series_id IS NOT NULL AND deleted_at IS NULL;

COMMIT;
