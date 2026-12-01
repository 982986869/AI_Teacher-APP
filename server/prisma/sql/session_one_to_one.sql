-- One-to-one tuition: one teacher, one student, one subject, one room.
--
-- WHY THIS REPLACES THE CLASS MODEL
-- Sessions were built class-wide: class_level said who a class was for, and every
-- student of that class could see it. Ailernova actually sells 1:1 tuition — a named
-- teacher paired with a named student for a named subject — and both of them must be
-- mailed the link individually. "Everyone in class 8" cannot express that, and an
-- invitee list cannot enforce it: nothing stops a second student being added.
--
-- So the pair lives on the session row itself. That is the point: a 1:1 session with
-- two students is not a thing we want to be able to represent by accident.
--
-- Idempotent and additive. Existing class-wide rows keep working: teacher_id and
-- student_id are nullable, and a row with both NULL is a legacy class session.

BEGIN;

-- ── The pair, on the session ──────────────────────────────────────────────────
-- teacher_name (free text) stays, because old rows have it and a display name should
-- not vanish if the user record is deleted. teacher_id is the one that can be mailed.
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS teacher_id uuid;
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS student_id uuid;

-- ON DELETE SET NULL, not CASCADE: deleting a user must not delete the history of
-- classes that happened. The session survives with the name still readable.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sessions_teacher_fk') THEN
    ALTER TABLE "sessions" ADD CONSTRAINT sessions_teacher_fk
      FOREIGN KEY (teacher_id) REFERENCES "users"(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sessions_student_fk') THEN
    ALTER TABLE "sessions" ADD CONSTRAINT sessions_student_fk
      FOREIGN KEY (student_id) REFERENCES "users"(id) ON DELETE SET NULL;
  END IF;
END $$;

-- "Which classes does this person have" is the query behind both the teacher's day and
-- the student's Sessions tab, so both directions are indexed by time.
CREATE INDEX IF NOT EXISTS sessions_teacher_time ON "sessions" (teacher_id, starts_at)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS sessions_student_time ON "sessions" (student_id, starts_at)
  WHERE deleted_at IS NULL;

-- ── Double-booking ────────────────────────────────────────────────────────────
-- A person cannot be in two 1:1 classes at the same instant. Enforced in the database
-- rather than in the controller, because two admins pressing Save at the same moment
-- is exactly the case a controller check loses. Partial, so cancelled and archived
-- rows (and soft-deleted ones) free the slot up again.
CREATE UNIQUE INDEX IF NOT EXISTS sessions_teacher_slot_unique
  ON "sessions" (teacher_id, starts_at)
  WHERE deleted_at IS NULL AND status = 'scheduled' AND teacher_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS sessions_student_slot_unique
  ON "sessions" (student_id, starts_at)
  WHERE deleted_at IS NULL AND status = 'scheduled' AND student_id IS NOT NULL;

-- audience already exists from session_scheduling.sql, but it carries a CHECK that
-- allows only class/roster/manual. Changing the default WITHOUT widening that check
-- makes every subsequent INSERT fail on its own default value — so the check is
-- widened first, and only then does the default move.
ALTER TABLE "sessions" DROP CONSTRAINT IF EXISTS sessions_audience_chk;
ALTER TABLE "sessions" ADD CONSTRAINT sessions_audience_chk
  CHECK (audience IN ('one_to_one', 'class', 'roster', 'manual'));

-- 'one_to_one' is the default for anything created from here on. Old rows keep the
-- audience they had, so legacy class-wide sessions still describe themselves correctly.
ALTER TABLE "sessions" ALTER COLUMN audience SET DEFAULT 'one_to_one';

-- ── The allocation: who teaches whom, for what ────────────────────────────────
-- teacher_students already existed (teacherId, studentId) as a flat roster. A roster
-- cannot say "Swati teaches Aarav Physics but Neha teaches him Maths", which is the
-- whole basis of the 1:1 product — so subject joins the key.
--
-- The table is empty, so widening the unique index costs nothing.
ALTER TABLE "teacher_students" ADD COLUMN IF NOT EXISTS subject text NOT NULL DEFAULT '';

-- Dropped and recreated rather than added alongside: leaving the 2-column unique in
-- place would forbid the second subject for a pair, which is the thing we are adding.
--
-- Prisma created this as a CONSTRAINT, which owns its index — DROP INDEX on it fails
-- with "cannot drop index ... because constraint ... requires it". So drop whichever
-- form is actually there, and do it in that order.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'teacher_students_unique') THEN
    ALTER TABLE "teacher_students" DROP CONSTRAINT teacher_students_unique;
  ELSE
    DROP INDEX IF EXISTS teacher_students_unique;
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS teacher_students_unique
  ON "teacher_students" ("teacherId", "studentId", subject);

-- "Who is this student's Physics teacher" is the lookup the scheduler makes on every
-- booking, and it is the only one that must be fast.
CREATE INDEX IF NOT EXISTS teacher_students_student_subject
  ON "teacher_students" ("studentId", subject);

-- ── Notifications ─────────────────────────────────────────────────────────────
-- session_notifications already carries recipient_user_id / recipient_email / kind /
-- due_at / payload, so a 1:1 booking is four rows: invite + reminder, student +
-- teacher. Only two things were missing.

-- Who the row is FOR, so a template can address a teacher differently from a student
-- without parsing the kind string.
ALTER TABLE "session_notifications" ADD COLUMN IF NOT EXISTS recipient_role text NOT NULL DEFAULT 'student';

-- Rescheduling must withdraw the reminders it supersedes. Marking them 'withdrawn'
-- rather than deleting keeps the audit trail of what was queued and why it never went,
-- which is the question asked when a parent says they got no mail.
ALTER TABLE "session_notifications" ADD COLUMN IF NOT EXISTS withdrawn_at timestamptz;

-- Both of these columns carry a CHECK written for the class model, and both reject
-- values this feature writes. Widened, not replaced: the old vocabulary stays legal so
-- existing rows keep validating, and reminder_1hour / reminder_1day remain available
-- for the day someone wants a second reminder.
--
--   invite    — "your class is booked", sent immediately, carries the link
--   reminder  — the 10-minutes-before nudge (reminder_10min was class-model wording)
ALTER TABLE "session_notifications" DROP CONSTRAINT IF EXISTS session_notifications_kind_check;
ALTER TABLE "session_notifications" ADD CONSTRAINT session_notifications_kind_check
  CHECK (kind IN ('invite', 'reminder', 'rescheduled', 'cancelled',
                  'reminder_10min', 'reminder_1hour', 'reminder_1day', 'created'));

-- 'withdrawn' is the state a superseded reminder lands in. Without it the withdraw
-- path fails and a moved class still fires its old reminder.
ALTER TABLE "session_notifications" DROP CONSTRAINT IF EXISTS session_notifications_status_check;
ALTER TABLE "session_notifications" ADD CONSTRAINT session_notifications_status_check
  CHECK (status IN ('pending', 'claimed', 'sent', 'failed', 'skipped', 'withdrawn'));

-- recipient_role is read by the templates to decide whose side the mail is written
-- from, so a value outside these two would render a message addressed to nobody.
ALTER TABLE "session_notifications" DROP CONSTRAINT IF EXISTS session_notifications_role_chk;
ALTER TABLE "session_notifications" ADD CONSTRAINT session_notifications_role_chk
  CHECK (recipient_role IN ('student', 'teacher'));

-- The worker's claim query: pending, due, not withdrawn, oldest first. This index is
-- what keeps FOR UPDATE SKIP LOCKED from scanning the whole table as it grows.
CREATE INDEX IF NOT EXISTS session_notifications_due
  ON "session_notifications" (due_at)
  WHERE status = 'pending' AND withdrawn_at IS NULL;

-- session_scheduling.sql created session_notifications_once — unique on
-- (session_id, kind, channel, recipient) with NO predicate. Under the class model that
-- was right: a class has one start, so it has one reminder.
--
-- Under rescheduling it is fatal. Moving a class withdraws its reminder and queues a
-- replacement, and that replacement collides with the withdrawn row FOR EVER. The
-- booking still looks fine, the withdraw still looks fine, and the student simply never
-- gets a reminder again — a silent failure that only shows up on the day.
--
-- Replaced by the partial index below, which forbids two rows WAITING to go while
-- letting a superseded one be re-queued.
DROP INDEX IF EXISTS session_notifications_once;

-- Pressing Save twice must not mail anyone twice. This is what makes the service's
-- ON CONFLICT DO NOTHING actually conflict.
--
-- Scoped to rows still waiting to go, which is the only state where a duplicate is
-- wrong. Once a row is sent or withdrawn it stops guarding the slot, so a class that
-- is rescheduled a second time can queue a second 'rescheduled' notice — a real event
-- that deserves a real mail — instead of being silently swallowed by the first one.
CREATE UNIQUE INDEX IF NOT EXISTS session_notifications_pending_unique
  ON "session_notifications" (session_id, kind, recipient_role)
  WHERE status = 'pending' AND withdrawn_at IS NULL;

COMMIT;

-- The claim the worker runs, kept here so the index above is never "optimised" away
-- by someone who cannot see the query it exists for:
--
--   UPDATE session_notifications SET status='claimed', claimed_at=now(), attempts=attempts+1
--    WHERE id IN (
--      SELECT id FROM session_notifications
--       WHERE status='pending' AND withdrawn_at IS NULL AND due_at <= now()
--       ORDER BY due_at
--       FOR UPDATE SKIP LOCKED
--       LIMIT 50)
--   RETURNING *;
--
-- SKIP LOCKED is what makes it safe to run two workers, or to run it again while the
-- previous run is still going: neither will send the same mail twice.
