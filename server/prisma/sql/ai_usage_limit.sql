-- ─────────────────────────────────────────────────────────────────────────────
-- How much AI Teacher a student has used today.
--
-- One row per student per day. The row is the budget: seconds_used is what has
-- been spent, and the cap lives in configuration (AI_DAILY_LIMIT_MIN) rather
-- than here, so raising 20 minutes to 30 is an .env change and not a migration.
--
-- WHY THE DAY IS A date AND NOT A TIMESTAMP RANGE
-- "One day" means one calendar day where the student lives, not a rolling 24
-- hours — a cap that resets at 3pm because that is when the child first opened
-- the app would be impossible for a parent to reason about. The day is computed
-- as (now() AT TIME ZONE <AI_USAGE_TZ>)::date, in Postgres, on every write. Doing
-- it in SQL rather than in Node means the boundary cannot drift with the
-- server's own TZ, which on the EC2 box is UTC and would roll the day over at
-- 5:30am IST.
--
-- WHY last_seen_at IS HERE
-- Time is charged from the gaps between a student's own requests: the server
-- never trusts a duration the app reports. last_seen_at is the only state that
-- needs, and it lives on the same row as the total so one UPDATE does both.
--
-- NOT A LOG. One row per day per student, updated in place — this answers "how
-- much is left today", which is the only question the app and the cap ask. The
-- per-request history already exists in memory_events / lesson_progress.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS ai_usage_daily (
  user_id       uuid        NOT NULL REFERENCES "users"(id) ON DELETE CASCADE,
  day           date        NOT NULL,
  seconds_used  integer     NOT NULL DEFAULT 0,
  requests      integer     NOT NULL DEFAULT 0,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  -- When the student first ran out today. Kept so an operator can tell "hit the
  -- cap at 7pm" from "never came close", which is the number that says whether
  -- 20 minutes is the right figure.
  limit_hit_at  timestamptz,
  PRIMARY KEY (user_id, day)
);

-- For the admin view: everyone who hit the cap on a given day.
CREATE INDEX IF NOT EXISTS ai_usage_daily_day_idx ON ai_usage_daily (day);
CREATE INDEX IF NOT EXISTS ai_usage_daily_hit_idx ON ai_usage_daily (day) WHERE limit_hit_at IS NOT NULL;
