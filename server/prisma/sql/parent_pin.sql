-- STU-021: 4-digit parent PIN (bcrypt hash) gating a student's switch to Parent view.
-- NULL = no PIN set yet. Idempotent — safe to re-run.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "parent_pin_hash" TEXT;
