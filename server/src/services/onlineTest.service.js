'use strict'

const db = require('../config/database')

const num = (v) => (typeof v === 'bigint' ? Number(v) : v)
const LETTERS = 'ABCDEFGHIJ'.split('')

// STU-076: number chapters as the book does. Not every chapter has tests, so a plain 1, 2, 3
// called NCERT chapter 2 "1". All or nothing: if any chapter is not in the book list, or two
// would share a number, no numbers are sent and the app counts 1, 2, 3 as before.
const chapterKey = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ')
function numberChapters(list, positions) {
  const nums = list.map((c) => positions.get(chapterKey(c.name)))
  const ok = nums.every((n) => n > 0) && new Set(nums).size === nums.length
    && nums.every((n, i) => i === 0 || n > nums[i - 1])
  return ok ? list.map((c, i) => ({ ...c, number: nums[i] })) : list
}
async function bookPositions(subjectSlug, classLevel) {
  const rows = await db.$queryRawUnsafe(
    `SELECT c.name, row_number() OVER (ORDER BY c.position, c.id)::int AS n
       FROM chapters c JOIN subjects s ON s.id = c.subject_id
      WHERE s.slug = $1 AND c.class_level = $2
        -- Only the current single-book NCERT subjects; the others mix several books.
        AND s.name ~ '\\((Curiosity|Ganita|Exploring|Exploration|Understanding)'
        AND c.name !~* '^overall map'`, subjectSlug, classLevel).catch(() => [])
  return new Map(rows.map((r) => [chapterKey(r.name), r.n]))
}

// ─── Chapters of a subject that have online tests (with test counts) ──────────
async function listChapters(subjectSlug, classLevel = 7) {
  const rows = await db.ot_tests.findMany({
    // examin8 keeps chapters CBSE dropped, named "… (Deleted)"; students should not see
    // them (testing doc 2026-10-31, item 9). Their tests stay in the table, unlisted.
    where: { subject_slug: subjectSlug, class_level: classLevel, NOT: { chapter_name: { contains: 'deleted', mode: 'insensitive' } } },
    orderBy: [{ chapter_pos: 'asc' }, { position: 'asc' }],
    select: { chapter_name: true, chapter_slug: true, chapter_pos: true },
  })
  if (!rows.length) return []
  // Group by chapter, preserving first-seen order, counting tests.
  const byChapter = new Map()
  for (const r of rows) {
    const cur = byChapter.get(r.chapter_slug)
    if (cur) cur.testCount++
    else byChapter.set(r.chapter_slug, { name: r.chapter_name, slug: r.chapter_slug, chapterPos: r.chapter_pos, testCount: 1 })
  }
  const list = [...byChapter.values()].sort((a, b) => a.chapterPos - b.chapterPos)
  return numberChapters(list, await bookPositions(subjectSlug, classLevel))
}

// ─── Tests within a chapter ───────────────────────────────────────────────────
async function listTests(subjectSlug, chapterSlug, classLevel = 7) {
  const rows = await db.ot_tests.findMany({
    where: { subject_slug: subjectSlug, class_level: classLevel, chapter_slug: chapterSlug },
    orderBy: { position: 'asc' },
    include: { _count: { select: { questions: true } } },
  })
  return rows.map((t) => ({
    id: num(t.id),
    name: t.name,
    durationMin: t.duration_min,
    totalMarks: t.total_marks,
    questionCount: t._count.questions,
    isPaid: t.is_paid,
  }))
}

// Shape a question row for the runner: options keyed A/B/C…, correctAnswer = key.
// The answer travels with the payload — grading + review happen client-side, exactly
// like MCQ Practice.
function shapeQuestion(q) {
  const options = (Array.isArray(q.options) ? q.options : []).map((o, i) => ({
    key: LETTERS[i],
    label: o.html,
    optionId: o.id,
  }))
  const correct = options.find((o) => String(o.optionId) === String(q.correct_option_id))
  return {
    id: num(q.id),
    text: q.question_html,
    options,
    correctAnswer: correct ? correct.key : null,
    correctOptionId: q.correct_option_id != null ? num(q.correct_option_id) : null,
    explanation: q.explanation_html,
    marks: q.marks,
  }
}

// Test ids are bigints in the DB. BigInt('abc') throws a SyntaxError that is NOT an
// AppError, so an unvalidated id surfaced as a 500 "Internal server error" instead of
// a 400/404. Parse defensively and let callers turn null into a clean response.
function parseTestId(raw) {
  const s = String(raw == null ? '' : raw).trim()
  if (!/^\d+$/.test(s)) return null
  try { return BigInt(s) } catch (_) { return null }
}

// Lightweight class/subject lookup so the controller can enforce that a student only
// opens a test for their own class — mirrors mockTest.service.getTestMeta. Without
// this, /online-tests/test/:id returned ANY class's test (with its answer key) to any
// authenticated user.
async function getTestMeta(testId) {
  const id = parseTestId(testId)
  if (id == null) return null
  const row = await db.ot_tests.findUnique({
    where: { id },
    select: { class_level: true, subject_name: true, subject_slug: true },
  })
  return row ? { classLevel: row.class_level, subject: row.subject_name, subjectSlug: row.subject_slug } : null
}

// ─── Full test (instruction + questions) ──────────────────────────────────────
async function getTest(testId) {
  const id = parseTestId(testId)
  if (id == null) return null
  const test = await db.ot_tests.findUnique({
    where: { id },
    include: { questions: { orderBy: { position: 'asc' } } },
  })
  if (!test) return null
  return {
    id: num(test.id),
    name: test.name,
    subjectName: test.subject_name,
    chapterName: test.chapter_name,
    instructionHtml: test.instruction_html || '',
    durationMin: test.duration_min,
    totalMarks: test.total_marks,
    questionCount: test.questions.length,
    questions: test.questions.map(shapeQuestion),
  }
}

// ─── Submit ──────────────────────────────────────────────────────────────────
// Authoritative server-side scoring, mirroring mockTest.service.submit. The client
// still receives the correct answers with the test (it renders the review screen
// instantly), so this is not an anti-cheat measure — it is what keeps the STORED
// score consistent with the STORED answers, which is what later features
// (mistake book, weak areas) have to be able to trust.
// answers = { "<questionId>": <selectedOptionId> } — absent questions count as skipped.
async function submit({ testId, userId, answers = {}, timeTakenSec = 0 }) {
  // Via parseTestId, not BigInt() directly: a non-numeric id would otherwise throw a
  // SyntaxError here and surface as a 500 — the same defect that was just fixed on the
  // read path. null lets the controller return a clean 404.
  const id = parseTestId(testId)
  if (id == null) return null
  const rows = await db.ot_questions.findMany({
    where: { ot_test_id: id },
    select: { id: true, correct_option_id: true, marks: true },
  })
  if (!rows.length) return null

  const total = rows.length
  let attempted = 0
  let correct = 0
  let score = 0
  for (const r of rows) {
    const sel = answers[String(r.id)] != null ? answers[String(r.id)] : answers[num(r.id)]
    if (sel == null) continue
    attempted += 1
    if (r.correct_option_id != null && String(sel) === String(r.correct_option_id)) {
      correct += 1
      score += Number(r.marks) || 1
    }
  }
  const wrong = attempted - correct

  // Persist best-effort: the student's result must still come back even if the
  // write fails, exactly like the mock-test path.
  try {
    await db.$executeRawUnsafe(
      `INSERT INTO ot_attempts (user_id, ot_test_id, answers, total, attempted, correct_count, wrong_count, score, time_taken_sec)
       VALUES ($1::uuid,$2::bigint,$3::jsonb,$4,$5,$6,$7,$8,$9)`,
      userId || null, String(testId), JSON.stringify(answers || {}),
      total, attempted, correct, wrong, score, Number(timeTakenSec) || 0,
    )
  } catch (e) { console.warn('[OnlineTest] attempt save skipped:', e.message) }

  return { total, attempted, correct, wrong, skipped: total - attempted, score }
}

module.exports = { numberChapters, listChapters, listTests, getTest, submit, getTestMeta, parseTestId }
