-- Tell people when a teacher is assigned to a student.
--
-- Until now the only thing that produced email was booking a LESSON. But the pairing
-- comes first and is itself news: a teacher wants to know they have picked up a new
-- student before a lesson lands in their diary, and a parent wants to know who is
-- teaching their child, by name, at the moment it is decided rather than the first time
-- a class is scheduled.
--
-- WHY THIS GOES THROUGH THE QUEUE
-- An allocation email is immediate and one-shot, so it could have been sent inline. It
-- is queued anyway, for the same reason everything else is: if SMTP is briefly down, an
-- inline send is lost silently and nobody ever learns that a teacher was never told.
-- A row retries, and records why it failed.

BEGIN;

-- session_notifications was built around a session. An allocation has none.
ALTER TABLE "session_notifications" ALTER COLUMN session_id DROP NOT NULL;
ALTER TABLE "session_notifications" ADD COLUMN IF NOT EXISTS allocation_id uuid;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'session_notifications_allocation_fk') THEN
    ALTER TABLE "session_notifications" ADD CONSTRAINT session_notifications_allocation_fk
      FOREIGN KEY (allocation_id) REFERENCES "teacher_students"(id) ON DELETE CASCADE;
  END IF;
END $$;

-- A row with neither is about nothing at all, and would fail at send time with no way
-- to say what it was for. Caught at write time instead.
ALTER TABLE "session_notifications" DROP CONSTRAINT IF EXISTS session_notifications_subject_chk;
ALTER TABLE "session_notifications" ADD CONSTRAINT session_notifications_subject_chk
  CHECK (session_id IS NOT NULL OR allocation_id IS NOT NULL);

-- 'allocated' — you have been paired with this person for this subject.
ALTER TABLE "session_notifications" DROP CONSTRAINT IF EXISTS session_notifications_kind_check;
ALTER TABLE "session_notifications" ADD CONSTRAINT session_notifications_kind_check
  CHECK (kind IN ('invite', 'reminder', 'rescheduled', 'cancelled', 'allocated',
                  'reminder_10min', 'reminder_1hour', 'reminder_1day', 'created'));

-- ── Uniqueness has to cover both shapes ──────────────────────────────────────
-- The old index keyed on session_id, which is NULL for an allocation row — and in a
-- unique index NULLs are all distinct from each other, so it would stop guarding
-- anything at all for these rows. Pressing Allocate twice would mail the teacher twice.
--
-- COALESCE picks whichever of the two this row is actually about.
DROP INDEX IF EXISTS session_notifications_pending_unique;
CREATE UNIQUE INDEX IF NOT EXISTS session_notifications_pending_unique
  ON "session_notifications" (
    COALESCE(session_id, allocation_id), kind,
    COALESCE(recipient_user_id::text, recipient_email))
  WHERE status = 'pending' AND withdrawn_at IS NULL;

COMMIT;
