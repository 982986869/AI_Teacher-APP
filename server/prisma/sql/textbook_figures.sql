-- Textbook figures: the NCERT figures of a chapter as PNG bytes, linked to the topic
-- whose text introduces them. Shown on the lesson board (never in doubt answers).
-- Idempotent; no reset. Apply BEFORE deploying the code that reads it.
--
-- Apply by hand (project convention — nothing uses prisma migrate):
--   npx prisma db execute --file prisma/sql/textbook_figures.sql --schema prisma/schema.prisma
-- or
--   psql "$DATABASE_URL" -f prisma/sql/textbook_figures.sql
-- then `npx prisma generate` so the client knows the new model.
--
-- Design: docs/superpowers/specs/2026-10-31-textbook-figures-design.md

CREATE TABLE IF NOT EXISTS textbook_figures (
  id          BIGSERIAL PRIMARY KEY,
  chapter_id  BIGINT NOT NULL REFERENCES textbook_chapters(id) ON DELETE CASCADE,
  topic_id    BIGINT REFERENCES textbook_topics(id) ON DELETE SET NULL,
  number      TEXT NOT NULL,            -- "6.1" as printed
  panel       TEXT NOT NULL DEFAULT '', -- "(a)" when the caption names one panel, else ''
  caption     TEXT NOT NULL,
  page        INT  NOT NULL,            -- 0-based page of the chapter PDF
  width       INT  NOT NULL,
  height      INT  NOT NULL,
  bytes       INT  NOT NULL,
  png         BYTEA NOT NULL,           -- the 200 dpi crop
  status      TEXT NOT NULL DEFAULT 'approved',  -- 'approved' | 'unmapped' (no topic mentions it)
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (chapter_id, number, panel, page)
);
CREATE INDEX IF NOT EXISTS textbook_figures_topic_idx ON textbook_figures (topic_id);
