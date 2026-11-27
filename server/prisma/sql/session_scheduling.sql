-- Scheduling: the calendar, who is on a call, and the reminder mail that must go out
-- ~10 minutes before it starts.
--
-- WHY THIS EXTENDS "sessions" RATHER THAN ADDING A "calls" TABLE
-- A scheduled call already IS a session: a class, a start time, a duration, a meeting
-- link, a status. A parallel table would force the calendar to union two sources, make
-- the meeting-provider layer mint rooms in two places, and make "edit this event" branch
-- on which table the row came from. One table, three satellites.
--
-- Idempotent throughout: every statement is IF NOT EXISTS or guarded, so this is safe to
-- re-run and safe on a database created before any of it existed.

-- ── 1. sessions: the columns scheduling needs ────────────────────────────────

-- Which recurring definition produced this occurrence, and for which date. The pair is
-- UNIQUE below, which is what makes the generator safe to run twice: a second run
-- collides instead of creating a duplicate class.
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS series_id uuid;
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS series_occurrence_date date;

-- How the audience was decided. Stored rather than inferred, because the rule can change
-- after the fact and we still need to know how THIS session was filled.
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS audience text NOT NULL DEFAULT 'class';

-- When to mint the meeting room. This is what makes "schedule now" and "schedule later"
-- a difference in DATA rather than in code: now => now(), later => starts_at - 15 min.
-- Late minting is also what keeps us off the paid provider's 10-rooms-per-minute ceiling,
-- since a term's worth of classes would otherwise need every room up front.
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS room_mint_at timestamptz;

-- The wall-clock zone the organiser chose. starts_at is timestamptz so the instant is
-- never ambiguous, but "every Monday at 16:00" needs the zone to survive a DST shift.
-- India has none; a Gulf or overseas board would.
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS timezone text NOT NULL DEFAULT 'Asia/Kolkata';

ALTER TABLE "sessions" DROP CONSTRAINT IF EXISTS sessions_audience_chk;
ALTER TABLE "sessions" ADD CONSTRAINT sessions_audience_chk
  CHECK (audience IN ('class', 'roster', 'manual'));

-- Backfill: every online session that exists today should mint 15 minutes ahead.
UPDATE "sessions" SET room_mint_at = starts_at - interval '15 minutes'
 WHERE room_mint_at IS NULL AND mode = 'online';

-- The room-minting worker's only query: online classes, still scheduled, due a room,
-- that do not have one yet. Partial, so it stays small however many sessions exist.
CREATE INDEX IF NOT EXISTS sessions_room_due
    ON "sessions" (room_mint_at)
 WHERE meeting_link IS NULL AND mode = 'online' AND status = 'scheduled' AND deleted_at IS NULL;

-- The calendar's query: everything inside a visible month.
CREATE INDEX IF NOT EXISTS sessions_calendar
    ON "sessions" (starts_at)
 WHERE deleted_at IS NULL;


-- ── 2. session_series: a class defined once that repeats ─────────────────────
-- Not needed for a one-off "Schedule call", but sessions.series_id has to reference
-- something, and adding the column later would mean altering a live, busy table.

CREATE TABLE IF NOT EXISTS "session_series" (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title           text NOT NULL,
  subject         text NOT NULL DEFAULT '',
  chapter         text NOT NULL DEFAULT '',
  class_level     int,                                -- NULL = every class
  board           text,
  teacher_name    text NOT NULL DEFAULT '',
  teacher_id      uuid,                               -- set once teachers are real users
  audience        text NOT NULL DEFAULT 'class' CHECK (audience IN ('class', 'roster', 'manual')),

  -- Recurrence as a small QUERYABLE subset of RFC 5545 rather than an opaque RRULE
  -- string, because the generator has to ask "which series fire on this date?" in SQL.
  freq            text NOT NULL DEFAULT 'weekly' CHECK (freq IN ('once', 'daily', 'weekly', 'monthly')),
  by_weekday      smallint[] NOT NULL DEFAULT '{}',   -- 0=Sunday .. 6=Saturday, for 'weekly'
  time_of_day     time NOT NULL,
  timezone        text NOT NULL DEFAULT 'Asia/Kolkata',
  duration_min    int NOT NULL DEFAULT 60 CHECK (duration_min > 0),
  starts_on       date NOT NULL,
  ends_on         date,                               -- NULL = open ended
  generate_ahead_days int NOT NULL DEFAULT 84 CHECK (generate_ahead_days BETWEEN 1 AND 366),

  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'ended')),
  description     text NOT NULL DEFAULT '',
  created_by      uuid,
  created_by_name text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz,

  CONSTRAINT session_series_window_chk CHECK (ends_on IS NULL OR ends_on >= starts_on),
  -- A weekly series with no weekday would silently never fire.
  CONSTRAINT session_series_weekday_chk CHECK (freq <> 'weekly' OR cardinality(by_weekday) > 0)
);

CREATE INDEX IF NOT EXISTS session_series_active
    ON "session_series" (status, starts_on)
 WHERE deleted_at IS NULL;

ALTER TABLE "sessions" DROP CONSTRAINT IF EXISTS sessions_series_fk;
ALTER TABLE "sessions" ADD CONSTRAINT sessions_series_fk
  FOREIGN KEY (series_id) REFERENCES "session_series"(id) ON DELETE SET NULL;

-- THE line that makes the generator idempotent. Run it twice for the same week and the
-- second run conflicts instead of double-booking every student.
CREATE UNIQUE INDEX IF NOT EXISTS sessions_series_occurrence
    ON "sessions" (series_id, series_occurrence_date)
 WHERE series_id IS NOT NULL AND deleted_at IS NULL;


-- ── 3. session_invitees: who is actually on the call ─────────────────────────
-- Needed BEFORE the reminder cron exists, because "mail everyone 10 minutes before" has
-- to resolve to a fixed list. Resolving the class match at SEND time would mail a student
-- who joined the class after the session was scheduled, and miss one who left.

CREATE TABLE IF NOT EXISTS "session_invitees" (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id  uuid NOT NULL REFERENCES "sessions"(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL,
  -- How this person got here, so an audience rebuild knows what it may overwrite: a
  -- 'manual' invitee must survive a re-match, a 'class_match' one need not.
  source      text NOT NULL DEFAULT 'class_match' CHECK (source IN ('class_match', 'roster', 'manual')),
  invited_at  timestamptz NOT NULL DEFAULT now(),
  joined_at   timestamptz,
  UNIQUE (session_id, user_id)
);

CREATE INDEX IF NOT EXISTS session_invitees_user ON "session_invitees" (user_id);


-- ── 4. session_notifications: the reminder queue ─────────────────────────────
-- A durable work queue, NOT a reminder_sent_at column on sessions. A column cannot
-- express "three recipients, one of whom bounced twice", cannot be claimed by one worker
-- without a second worker claiming it too, and loses every record of a failed send.
--
-- The cron claims rows with:
--   UPDATE session_notifications SET status='claimed', claimed_at=now(), attempts=attempts+1
--    WHERE id IN (SELECT id FROM session_notifications
--                  WHERE status='pending' AND due_at <= now()
--                  ORDER BY due_at LIMIT 100 FOR UPDATE SKIP LOCKED)
--   RETURNING *;
-- SKIP LOCKED is what lets two workers run at once without sending the same mail twice.
--
-- NOTE for whoever writes that worker: sessions are SOFT deleted, so ON DELETE CASCADE
-- below will not fire when an admin removes a class. The worker must join sessions and
-- skip rows whose session is deleted_at IS NOT NULL or status <> 'scheduled', or it will
-- cheerfully remind parents about a cancelled call.

CREATE TABLE IF NOT EXISTS "session_notifications" (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id    uuid NOT NULL REFERENCES "sessions"(id) ON DELETE CASCADE,

  -- Extend by adding a value, not a table: reminder_1hour, reminder_1day, starting_now.
  kind          text NOT NULL CHECK (kind IN
                  ('reminder_10min', 'reminder_1hour', 'reminder_1day', 'created', 'rescheduled', 'cancelled')),
  channel       text NOT NULL DEFAULT 'email' CHECK (channel IN ('email', 'push', 'sms')),

  -- Either a user we know, or a bare address (a parent who is not a user yet).
  recipient_user_id uuid,
  recipient_email   text,
  CONSTRAINT session_notifications_recipient_chk
    CHECK (recipient_user_id IS NOT NULL OR recipient_email IS NOT NULL),

  due_at        timestamptz NOT NULL,
  status        text NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'claimed', 'sent', 'failed', 'skipped')),
  attempts      int NOT NULL DEFAULT 0,
  claimed_at    timestamptz,
  sent_at       timestamptz,
  last_error    text,
  -- What the mail needs that the session may no longer hold at send time (the link as it
  -- was, the child's name). Keeps the template from re-deriving a moved target.
  payload       jsonb NOT NULL DEFAULT '{}'::jsonb,

  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- Idempotency. Without this, rescheduling a class twice queues two 10-minute reminders
-- and the parent is mailed twice. COALESCE because the recipient is one column or the
-- other, never both.
CREATE UNIQUE INDEX IF NOT EXISTS session_notifications_once
    ON "session_notifications"
       (session_id, kind, channel, COALESCE(recipient_user_id::text, recipient_email));

-- The cron's hot path. Partial, so it indexes only work still to do — a year of sent
-- reminders costs it nothing.
CREATE INDEX IF NOT EXISTS session_notifications_due
    ON "session_notifications" (due_at)
 WHERE status IN ('pending', 'claimed');

-- Finding a stuck claim (worker died mid-send) so it can be returned to pending.
CREATE INDEX IF NOT EXISTS session_notifications_claimed
    ON "session_notifications" (claimed_at)
 WHERE status = 'claimed';
