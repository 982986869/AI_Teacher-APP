-- One list of who teaches whom, and teachers moving their own lessons.
--
-- WHY
-- Two pair tables landed from two branches: teacher_assignments (the teacher app's
-- homework and room links) and teacher_students (the admin's allocations, which the
-- Schedule Call booking uses). The admin only ever fills teacher_students, so a pair
-- the admin made never reached the teacher's app. From now on teacher_students is the
-- one list; teacher_assignments is copied into it and left in place, unread.
--
-- Homework stops hanging off a pair row and records its own teacher, student and
-- subject instead. Removing an allocation deletes the teacher_students row, and a
-- child's homework history must not disappear with it.
--
-- Lessons booked through the old list get their student written on the session row,
-- which is where Schedule Call keeps it.
--
-- session_reschedules keeps every move: who moved it, from when, to when, and why.
--
-- Idempotent and additive; safe to re-run. Apply BEFORE deploying the code that reads it:
--   psql "$DATABASE_URL" -f prisma/sql/teacher_one_pair_list.sql
-- Needs teacher_dashboard.sql, session_one_to_one.sql and pair_room.sql applied first.
-- No `prisma generate` needed: all of it is read and written with raw SQL.

BEGIN;

-- ── 1. Homework records its own people ───────────────────────────────────────
ALTER TABLE homework ADD COLUMN IF NOT EXISTS teacher_id uuid;
ALTER TABLE homework ADD COLUMN IF NOT EXISTS student_id uuid;
ALTER TABLE homework ADD COLUMN IF NOT EXISTS subject    text NOT NULL DEFAULT '';

UPDATE homework h
   SET teacher_id = ta.teacher_id, student_id = ta.student_id, subject = ta.subject
  FROM teacher_assignments ta
 WHERE ta.id = h.assignment_id AND h.student_id IS NULL;

-- New homework has no pair row to point at.
ALTER TABLE homework ALTER COLUMN assignment_id DROP NOT NULL;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'homework_teacher_fkey') THEN
    -- SET NULL: a teacher account removed later must not take the child's homework with it.
    ALTER TABLE homework ADD CONSTRAINT homework_teacher_fkey
      FOREIGN KEY (teacher_id) REFERENCES users(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'homework_student_fkey') THEN
    ALTER TABLE homework ADD CONSTRAINT homework_student_fkey
      FOREIGN KEY (student_id) REFERENCES users(id) ON DELETE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS homework_teacher_idx ON homework (teacher_id, due_on) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS homework_student_idx ON homework (student_id, due_on) WHERE deleted_at IS NULL;

-- ── 2. The old pairs join the admin's list ───────────────────────────────────
-- ON CONFLICT DO NOTHING covers both an existing identical pair and a room link
-- already used by another pair (teacher_students_room_unique).
INSERT INTO teacher_students (id, "teacherId", "studentId", subject, "addedAt", meeting_link, meeting_provider, room_created_at)
SELECT gen_random_uuid(), ta.teacher_id, ta.student_id, ta.subject, ta.created_at,
       ta.room_link, CASE WHEN ta.room_link IS NOT NULL THEN 'manual' END,
       CASE WHEN ta.room_link IS NOT NULL THEN ta.created_at END
  FROM teacher_assignments ta
 WHERE ta.status = 'active'
ON CONFLICT DO NOTHING;

-- A pair that already existed without a room takes the old pair's room, unless some
-- other pair already has that link.
UPDATE teacher_students ts
   SET meeting_link = ta.room_link, meeting_provider = 'manual', room_created_at = ta.created_at
  FROM teacher_assignments ta
 WHERE ta.status = 'active' AND ta.room_link IS NOT NULL
   AND ts."teacherId" = ta.teacher_id AND ts."studentId" = ta.student_id AND ts.subject = ta.subject
   AND ts.meeting_link IS NULL
   AND NOT EXISTS (SELECT 1 FROM teacher_students o WHERE o.meeting_link = ta.room_link);

-- ── 3. Old-list lessons carry their student on the row ───────────────────────
-- One row at a time: a lesson that would overlap another of the same student's
-- (sessions_student_no_overlap) is left as it was and reported, instead of failing
-- the whole migration.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT s.id, ta.student_id, ta.room_link
             FROM sessions s JOIN teacher_assignments ta ON ta.id = s.assignment_id
            WHERE s.student_id IS NULL
  LOOP
    BEGIN
      UPDATE sessions
         SET student_id = r.student_id, audience = 'one_to_one',
             meeting_link = COALESCE(meeting_link, r.room_link),
             meeting_provider = CASE WHEN meeting_link IS NULL AND r.room_link IS NOT NULL THEN 'manual' ELSE meeting_provider END
       WHERE id = r.id;
    EXCEPTION WHEN exclusion_violation THEN
      RAISE NOTICE 'session % left without a student: it overlaps another lesson of that student', r.id;
    END;
  END LOOP;
END $$;

-- ── 4. Every move of a lesson ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS session_reschedules (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id      uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  moved_by        uuid REFERENCES users(id) ON DELETE SET NULL,
  -- Stored, not looked up: the name a move was made under should not change later.
  moved_by_name   text,
  moved_by_role   text NOT NULL CHECK (moved_by_role IN ('teacher', 'admin')),
  from_starts_at  timestamptz NOT NULL,
  to_starts_at    timestamptz NOT NULL,
  reason          text NOT NULL DEFAULT '',
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS session_reschedules_session ON session_reschedules (session_id, created_at);

COMMIT;
