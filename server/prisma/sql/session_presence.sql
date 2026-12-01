-- Who is waiting in a lesson, so each side can be told about the other.
--
-- WHAT THIS CAN AND CANNOT KNOW
-- The room is a public meet.jit.si URL. Jitsi offers no presence API and no webhooks
-- for it, so nothing here can observe who is actually inside the call. What it records
-- is who pressed JOIN in an Ailernova app and has kept the lesson screen open since.
--
-- That difference is not a detail. A teacher who opens the link straight from their
-- email is in the room and invisible to this table — so the student would be told
-- "your teacher hasn't joined yet" while the teacher sits waiting for them. The copy
-- the apps show must therefore hedge ("we haven't seen your teacher join"), and the
-- Join button must always remain pressable. This is a hint, never a gate.
--
-- Real presence needs either a self-hosted Jitsi with Prosody hooks, or embedding the
-- call so the client can report participantJoined. Both are larger changes; this is the
-- honest version that works today.

BEGIN;

CREATE TABLE IF NOT EXISTS "session_presence" (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id    uuid NOT NULL REFERENCES "sessions"(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES "users"(id) ON DELETE CASCADE,
  -- Which side of the lesson this person is on. Stored rather than derived, because a
  -- teacher-who-is-also-a-student elsewhere must not flip role mid-lesson.
  role          text NOT NULL CHECK (role IN ('student', 'teacher', 'parent', 'admin')),
  -- When they first pressed Join. Never moves — it answers "was anyone ever here".
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  -- Refreshed by the heartbeat. Presence is last_seen_at being RECENT, not a boolean:
  -- a boolean would stay true for ever when an app is killed or a phone loses signal,
  -- and the teacher would be told a student is waiting who left twenty minutes ago.
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  -- Set when someone deliberately leaves, which is different from going quiet.
  left_at       timestamptz
);

-- One row per person per lesson; the heartbeat updates it rather than adding to it.
CREATE UNIQUE INDEX IF NOT EXISTS session_presence_unique
  ON "session_presence" (session_id, user_id);

-- "Who is in this lesson right now" — the only query either app makes, every few
-- seconds, for as long as somebody has the screen open.
CREATE INDEX IF NOT EXISTS session_presence_live
  ON "session_presence" (session_id, last_seen_at);

COMMIT;

-- The liveness rule, kept beside the table so the window is not reinvented per caller:
--
--   present  :=  left_at IS NULL AND last_seen_at > now() - interval '90 seconds'
--
-- 90s is three missed 30s heartbeats. Shorter and a phone that locks for a moment
-- reads as "left"; longer and "your teacher has joined" stays on screen after they
-- have gone.
