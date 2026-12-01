-- A permanent meeting room per teacher, and an overlap guard strong enough to live
-- with one.
--
-- WHY THE ROOM MOVED TO THE TEACHER
-- Rooms were minted fresh per class, which made collisions impossible by construction.
-- The product decision is a standing room per teacher instead: one link a teacher
-- learns once, the same every lesson.
--
-- That choice has a consequence worth naming. A permanent room has no natural boundary
-- between one lesson and the next, so if two of a teacher's classes OVERLAP, the second
-- student walks into the first student's lesson. These are 1:1 lessons with children in
-- them, so this is a privacy matter, not a scheduling inconvenience.
--
-- The exact-time unique index from session_one_to_one.sql does not catch it: 3:00-4:00
-- and 3:30-4:30 have different start times. So it is replaced here by a real overlap
-- exclusion. This is the guard that makes a permanent room safe.

BEGIN;

-- Needed to mix an equality test (same teacher) with a range overlap test (&&) in one
-- constraint. Ships with Postgres; CREATE EXTENSION is the only step.
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- ── The teacher's standing room ───────────────────────────────────────────────
-- On users rather than a side table: a teacher has exactly one, it is read on every
-- booking, and a join to fetch one text column earns nothing.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS teacher_meeting_link text;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS teacher_meeting_provider text;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS teacher_meeting_ref text;

-- The room is the access control, so two teachers must never be handed the same one.
-- Partial, because the overwhelming majority of users are students with NULL here.
CREATE UNIQUE INDEX IF NOT EXISTS users_teacher_room_unique
  ON "users" (teacher_meeting_link)
  WHERE teacher_meeting_link IS NOT NULL;

-- ── Overlap, not equality ─────────────────────────────────────────────────────
-- Superseded: it only ever caught two classes starting on the same second, which is
-- the easy case and not the dangerous one.
DROP INDEX IF EXISTS sessions_teacher_slot_unique;
DROP INDEX IF EXISTS sessions_student_slot_unique;

-- The end of a lesson has to be a STORED column, not an expression.
--
-- The obvious constraint writes tstzrange(starts_at, starts_at + <duration>), but
-- `timestamptz + interval` is only STABLE — it consults the session TimeZone to do DST
-- arithmetic — and Postgres refuses anything less than IMMUTABLE in an index
-- expression. (The text cast `(n || ' minutes')::interval` fails the same test for a
-- different reason: it reads IntervalStyle.) A GENERATED column is no escape; it has
-- the same requirement.
--
-- So the end time is materialised and kept in step by a trigger. That also makes
-- "which lessons run over 4pm" an ordinary indexable query.
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS ends_at timestamptz;

CREATE OR REPLACE FUNCTION sessions_set_ends_at() RETURNS trigger AS $fn$
BEGIN
  NEW.ends_at := NEW.starts_at + make_interval(mins => COALESCE(NEW.duration_min, 60));
  RETURN NEW;
END;
$fn$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS sessions_ends_at_trg ON "sessions";
CREATE TRIGGER sessions_ends_at_trg
  BEFORE INSERT OR UPDATE OF starts_at, duration_min ON "sessions"
  FOR EACH ROW EXECUTE FUNCTION sessions_set_ends_at();

-- Existing rows have no end yet, and the exclusion constraint below cannot be added
-- until every row it covers has one.
UPDATE "sessions"
   SET ends_at = starts_at + make_interval(mins => COALESCE(duration_min, 60))
 WHERE ends_at IS NULL;

-- '[)' bounds: a lesson ending at 4:00 and one starting at 4:00 do NOT overlap.
-- Without that, every back-to-back lesson in the day would be rejected.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sessions_teacher_no_overlap') THEN
    ALTER TABLE "sessions" ADD CONSTRAINT sessions_teacher_no_overlap
      EXCLUDE USING gist (
        teacher_id WITH =,
        tstzrange(starts_at, ends_at, '[)') WITH &&
      )
      WHERE (deleted_at IS NULL AND status = 'scheduled' AND teacher_id IS NOT NULL);
  END IF;

  -- The student side matters too: a child cannot attend two lessons at once, and a
  -- booking that says otherwise is a mistake someone should be told about at entry.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sessions_student_no_overlap') THEN
    ALTER TABLE "sessions" ADD CONSTRAINT sessions_student_no_overlap
      EXCLUDE USING gist (
        student_id WITH =,
        tstzrange(starts_at, ends_at, '[)') WITH &&
      )
      WHERE (deleted_at IS NULL AND status = 'scheduled' AND student_id IS NOT NULL);
  END IF;
END $$;

COMMIT;

-- NOTE FOR LATER, when recording is switched on:
-- A permanent room records every lesson to the same place, so the recording of
-- student A's lesson and student B's lesson arrive under one room id. Whatever
-- stores recordings must key them by SESSION, not by room, or one parent will be
-- shown another child's lesson. sessions.meeting_provider_ref holds the room, and
-- sessions.id holds the lesson — key on the latter.
