-- Teacher → student homework. Additive & idempotent (safe to re-run).
--   npx prisma db execute --file prisma/sql/classroom.sql --schema prisma/schema.prisma
--
-- The teacher role has existed since the app shipped — accounts authenticate and
-- carry account_type = 'teacher' — but it lands on RoleHomeScreen, whose copy says
-- "class rosters, assignments and student insights are on the way". These three
-- tables are that: who a teacher teaches, what they set, and who has done it.
--
-- WHAT AN ASSIGNMENT POINTS AT
--   Everything a teacher would want to set already exists: online tests with answer
--   keys (ot_tests), and chapter question banks by section (practice, pyq,
--   important_questions). So an assignment does not copy content — it REFERENCES it,
--   and `kind` says which reference is the live one. Copying would fork the content
--   the moment an import corrected a question.
--
--   'online_test' → otTestId          a timed paper the student attempts
--   'practice'    → chapterId + sectionType   a chapter's question bank
--   'reading'     → neither; the instructions carry it ("read pages 10-12")
--
-- COMPLETION
--   assignment_students.completedAt is set either by the student saying so, or by
--   the server noticing a matching attempt (ot_attempts). Two sources, one column:
--   a teacher cares that it is done, not which route said so. score/total are filled
--   only where the work was gradable, and stay null for reading.

-- ── Roster ───────────────────────────────────────────────────────────────────
-- Modelled on parent_children, and for the same reason: a teacher teaches many
-- students and a student may have several teachers, so this is a list, not a column.
CREATE TABLE IF NOT EXISTS "teacher_students" (
  "id"         UUID NOT NULL DEFAULT gen_random_uuid(),
  "teacherId"  UUID NOT NULL,
  "studentId"  UUID NOT NULL,
  "addedAt"    TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT "teacher_students_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "teacher_students_teacher_fkey" FOREIGN KEY ("teacherId")
    REFERENCES "users"("id") ON DELETE CASCADE,
  CONSTRAINT "teacher_students_student_fkey" FOREIGN KEY ("studentId")
    REFERENCES "users"("id") ON DELETE CASCADE,
  -- Adding the same student twice is a no-op, not a second row; the controller
  -- relies on this for its ON CONFLICT.
  CONSTRAINT "teacher_students_unique" UNIQUE ("teacherId", "studentId")
);

CREATE INDEX IF NOT EXISTS "teacher_students_teacher_idx" ON "teacher_students" ("teacherId");
CREATE INDEX IF NOT EXISTS "teacher_students_student_idx" ON "teacher_students" ("studentId");

-- ── The assignment itself ────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "assignments" (
  "id"           UUID NOT NULL DEFAULT gen_random_uuid(),
  "teacherId"    UUID NOT NULL,
  "title"        TEXT NOT NULL,
  "instructions" TEXT,
  "kind"         TEXT NOT NULL,
  -- Exactly one target, decided by `kind`. Nullable because 'reading' has none.
  "otTestId"     BIGINT,
  "chapterId"    BIGINT,
  "sectionType"  TEXT,
  "dueAt"        TIMESTAMPTZ,
  "createdAt"    TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Archived rather than deleted: a student's completion record should outlive the
  -- teacher tidying up their list.
  "archivedAt"   TIMESTAMPTZ,

  CONSTRAINT "assignments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "assignments_teacher_fkey" FOREIGN KEY ("teacherId")
    REFERENCES "users"("id") ON DELETE CASCADE,
  CONSTRAINT "assignments_kind_check" CHECK ("kind" IN ('online_test', 'practice', 'reading')),
  -- The target has to match the kind, or a student opens an assignment that points
  -- nowhere. Enforced here because a check that lives only in the service is one
  -- refactor away from being bypassed.
  CONSTRAINT "assignments_target_check" CHECK (
    ("kind" = 'online_test' AND "otTestId" IS NOT NULL)
    OR ("kind" = 'practice' AND "chapterId" IS NOT NULL AND "sectionType" IS NOT NULL)
    OR ("kind" = 'reading')
  )
);

CREATE INDEX IF NOT EXISTS "assignments_teacher_idx" ON "assignments" ("teacherId", "createdAt" DESC);

-- ── Who it was set for, and whether they did it ──────────────────────────────
CREATE TABLE IF NOT EXISTS "assignment_students" (
  "id"            UUID NOT NULL DEFAULT gen_random_uuid(),
  "assignmentId"  UUID NOT NULL,
  "studentId"     UUID NOT NULL,
  "assignedAt"    TIMESTAMPTZ NOT NULL DEFAULT now(),
  "completedAt"   TIMESTAMPTZ,
  "score"         INTEGER,
  "total"         INTEGER,

  CONSTRAINT "assignment_students_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "assignment_students_assignment_fkey" FOREIGN KEY ("assignmentId")
    REFERENCES "assignments"("id") ON DELETE CASCADE,
  CONSTRAINT "assignment_students_student_fkey" FOREIGN KEY ("studentId")
    REFERENCES "users"("id") ON DELETE CASCADE,
  CONSTRAINT "assignment_students_unique" UNIQUE ("assignmentId", "studentId")
);

-- The student's own query: "what have I been set?" — ordered by what is still open.
CREATE INDEX IF NOT EXISTS "assignment_students_student_idx"
  ON "assignment_students" ("studentId", "completedAt");
CREATE INDEX IF NOT EXISTS "assignment_students_assignment_idx"
  ON "assignment_students" ("assignmentId");

-- To undo:
--   DROP TABLE IF EXISTS "assignment_students";
--   DROP TABLE IF EXISTS "assignments";
--   DROP TABLE IF EXISTS "teacher_students";
