-- One permanent room per teacher–student pair.
--
-- The two earlier models each failed one half of the requirement:
--
--   per teacher  — a link the teacher learns once, but every student shares it, so a
--                  child can walk into another child's lesson.
--   per lesson   — perfectly private, but nobody can learn a link that changes weekly.
--
-- Per PAIR gives both. Swati and Aarav always meet at the same link; Swati and Rhea
-- meet at a different one. The link is stable enough to memorise and private by
-- construction, because a room belongs to exactly two people.
--
-- It lives on teacher_students, which is already the row that says those two people
-- work together — so a room cannot exist without a pairing to justify it, and removing
-- the pairing takes the room with it.

BEGIN;

ALTER TABLE "teacher_students" ADD COLUMN IF NOT EXISTS meeting_link text;
ALTER TABLE "teacher_students" ADD COLUMN IF NOT EXISTS meeting_provider text;
ALTER TABLE "teacher_students" ADD COLUMN IF NOT EXISTS meeting_provider_ref text;
ALTER TABLE "teacher_students" ADD COLUMN IF NOT EXISTS room_created_at timestamptz;

-- The room IS the access control, so two pairs must never be handed the same one.
CREATE UNIQUE INDEX IF NOT EXISTS teacher_students_room_unique
  ON "teacher_students" (meeting_link)
  WHERE meeting_link IS NOT NULL;

-- ── The per-teacher room is retired ──────────────────────────────────────────
-- users.teacher_meeting_link came from teacher_permanent_room.sql and is superseded.
-- The columns are left in place rather than dropped: dropping a column is the one
-- migration that cannot be undone without the data, and nothing reads them now.
-- Any value still sitting there is from testing.
--
-- The unique index IS dropped, because an unused index on a users table is a cost
-- paid on every write for nothing.
DROP INDEX IF EXISTS users_teacher_room_unique;

-- ── Calendar invites are a separate concern from rooms ───────────────────────
-- A lesson needs two different things that used to be conflated:
--
--   the ROOM     — where the lesson happens. Permanent, belongs to the pair.
--   the INVITE   — a calendar entry for THIS lesson, with its own date, carrying the
--                  pair's room link, sent to the student, the teacher and the parents.
--
-- One room, many invites. Keeping the calendar event id per session is what lets a
-- rescheduled lesson move its calendar entry instead of leaving a stale one behind.
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS calendar_event_id text;
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS calendar_synced_at timestamptz;

CREATE INDEX IF NOT EXISTS sessions_calendar_event ON "sessions" (calendar_event_id)
  WHERE calendar_event_id IS NOT NULL;

COMMIT;
