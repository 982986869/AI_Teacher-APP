-- Parents get the lesson emails too.
--
-- A 1:1 lesson has three interested people, not two: the child who attends, the teacher
-- who gives it, and the parent who is paying for it and who, for a younger child, is the
-- one who actually opens the laptop. Leaving the parent out means the person most likely
-- to act on the reminder never receives it.

BEGIN;

-- 'parent' was not in the original pair.
ALTER TABLE "session_notifications" DROP CONSTRAINT IF EXISTS session_notifications_role_chk;
ALTER TABLE "session_notifications" ADD CONSTRAINT session_notifications_role_chk
  CHECK (recipient_role IN ('student', 'teacher', 'parent'));

-- ── Uniqueness has to move off the role ───────────────────────────────────────
-- The guard added in session_one_to_one.sql was unique on
-- (session_id, kind, recipient_role). With one student and one teacher that was the
-- same thing as "one row per person".
--
-- It stops being the same thing the moment a child has TWO parents: the second parent's
-- invite collides with the first and is dropped by ON CONFLICT DO NOTHING. Silently —
-- the booking succeeds, the queue looks healthy, and one parent simply never hears
-- about any lesson.
--
-- So the key becomes the actual recipient. COALESCE because a row may be addressed by
-- user id or by bare email, and the same person must not occupy both.
DROP INDEX IF EXISTS session_notifications_pending_unique;
CREATE UNIQUE INDEX IF NOT EXISTS session_notifications_pending_unique
  ON "session_notifications" (session_id, kind, COALESCE(recipient_user_id::text, recipient_email))
  WHERE status = 'pending' AND withdrawn_at IS NULL;

-- "Which lessons is this person being told about" — asked when somebody reports that
-- mail is or is not arriving, which is the only time anyone reads this table by hand.
CREATE INDEX IF NOT EXISTS session_notifications_recipient
  ON "session_notifications" (recipient_user_id, due_at);

COMMIT;
