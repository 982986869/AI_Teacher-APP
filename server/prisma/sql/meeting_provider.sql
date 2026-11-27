-- Which system minted a session's meeting room, and that system's own id for it.
--
-- Without these two columns a link is just a URL: nothing records whether it came from
-- the one standing room, a free Jitsi room, or a Google Meet space. That matters the
-- moment the provider is switched, because old rows keep working links from the OLD
-- provider and we must not try to manage them with the new one's API.
--
-- Idempotent — safe to re-run, and safe on a database created before this existed.

ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS meeting_provider     text;
ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS meeting_provider_ref text;

-- Rows that already had a hand-pasted link predate the provider layer. Label them so a
-- NULL provider never gets mistaken for "not yet generated" by the backfill job.
UPDATE "sessions"
   SET meeting_provider = 'manual'
 WHERE meeting_provider IS NULL
   AND meeting_link IS NOT NULL
   AND meeting_link <> '';

-- Finding a session by the provider's own room id (e.g. reconciling a Meet recording
-- back to the class it belongs to).
CREATE INDEX IF NOT EXISTS sessions_provider_ref
    ON "sessions" (meeting_provider, meeting_provider_ref)
 WHERE meeting_provider_ref IS NOT NULL;
