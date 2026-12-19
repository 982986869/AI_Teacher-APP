-- STU-064: sign-ins issued before this moment are refused. Set on every password change.
-- NULL = never changed since this shipped, so nobody is logged out by the migration.
-- Run BEFORE the code that reads it: middleware/auth.js selects it on every request.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "sessions_valid_from" TIMESTAMPTZ;
