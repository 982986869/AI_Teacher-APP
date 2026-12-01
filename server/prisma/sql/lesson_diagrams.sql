-- Lesson diagrams: pictures the server draws for a lesson slide from the AI's short
-- description (flowchart, cycle, tree, molecule, graph), as PNG bytes. Keyed by a hash
-- of the description, so the same diagram is drawn and stored once for every lesson.
-- Idempotent; no reset. Apply BEFORE deploying the code that writes it (the code also
-- survives without it: lessons just show their ordinary boards).
--
-- Apply by hand (project convention — nothing uses prisma migrate):
--   psql "$DATABASE_URL" -f prisma/sql/lesson_diagrams.sql
-- No `prisma generate` needed: the code reads this table with raw SQL.

CREATE TABLE IF NOT EXISTS lesson_diagrams (
  key         TEXT PRIMARY KEY,           -- 32 hex chars: sha256(render version | spec)
  kind        TEXT NOT NULL,              -- flow | cycle | tree | molecule | graph
  spec        JSONB NOT NULL,             -- the cleaned description it was drawn from
  png         BYTEA NOT NULL,
  width       INT  NOT NULL,
  height      INT  NOT NULL,
  bytes       INT  NOT NULL,
  parts       JSONB NOT NULL DEFAULT '[]'::jsonb, -- [{ label, keys }]: what the board builds / highlights
  build       BOOLEAN NOT NULL DEFAULT true,       -- parts appear one by one (false: only highlighted)
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Databases that got the first version of this table:
ALTER TABLE lesson_diagrams ADD COLUMN IF NOT EXISTS parts JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE lesson_diagrams ADD COLUMN IF NOT EXISTS build BOOLEAN NOT NULL DEFAULT true;

-- The other frames of a diagram (1..): the same picture with some parts drawn and one
-- highlighted, so the board can build it while the teacher speaks. Frame 0 is
-- lesson_diagrams.png. Numbering: services/diagrams/render.js.
CREATE TABLE IF NOT EXISTS lesson_diagram_frames (
  key    TEXT NOT NULL,   -- lesson_diagrams.key (no FK: frames are written before their diagram row)
  idx    INT  NOT NULL,
  png    BYTEA NOT NULL,
  bytes  INT  NOT NULL,
  PRIMARY KEY (key, idx)
);
