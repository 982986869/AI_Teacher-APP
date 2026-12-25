'use strict'

// Student reports — what every student actually did, for the admin.
//
//   GET /api/admin/student-reports?days=30&class=&search=&sort=&page=&pageSize=
//       every student with their work over the window (lessons, practice, tests,
//       doubts, Brain Gym, homework, Study Kit, AI Teacher time, active days)
//   GET /api/admin/student-reports/:id?days=30
//       one student: the same totals, practice by subject, and a day-by-day list of
//       everything they did
//
// Read-only. Days are India dates: a window of 7 days is today and the 6 before it in
// IST, and a timeline item lands on the IST day it happened. The tables differ in
// how they store time (brain_gym_sessions and lessons keep a naive UTC timestamp, the
// rest timestamptz), so each source says which it is.
//
// One query per source rather than one UNION: several of these tables arrive through
// hand-run SQL files, and a server where one is missing should lose that column of the
// report, not the whole page. Every query is .catch(() => [])-ed for that reason.

const db = require('../../config/database')
const ApiResponse = require('../../utils/ApiResponse')
const { AppError } = require('../../middleware/errorHandler')
const aiUsage = require('../../services/aiUsage.service')
const audit = require('../../services/admin/audit.service')

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const int = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? null : parseInt(v, 10))
const text = (v, max = 100) => { const s = v == null ? '' : String(v).trim(); return s ? s.slice(0, max) : null }
const num = (v) => Number(v) || 0
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 100) : null)

// Same student rule as Student Content: a live student account that is not staff.
const CLASS_SQL = `substring(u.grade from '\\d{1,2}')::int`
const { IS_STUDENT } = require('../../services/admin/studentFilter')

const WINDOWS = [7, 30, 90]
const MAX_STUDENTS = 5000

// ── IST helpers ──────────────────────────────────────────────────────────────
const IST_MS = 330 * 60 * 1000
const istKey = (d) => new Date(new Date(d).getTime() + IST_MS).toISOString().slice(0, 10)
// Start of the window: 00:00 IST, (days - 1) days before today. Returned as a UTC ISO
// string (for timestamptz and, read as wall time, for the naive-UTC columns) and as
// the IST date (for ai_usage_daily.day).
function windowStart(days) {
  const today = istKey(Date.now())
  const startMs = Date.parse(`${today}T00:00:00Z`) - IST_MS - (days - 1) * 86400000
  return { since: new Date(startMs).toISOString(), sinceDay: istKey(startMs) }
}
const istDate = (col, naive) => (naive
  ? `to_char(((${col} AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD')`
  : `to_char((${col} AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD')`)

// Where each kind of work lives. `days`/`last` feed active days and last active.
const SOURCES = [
  { key: 'lessons', table: '"lesson_progress"', user: '"userId"', at: '"updatedAt"' },
  { key: 'aiLessons', table: '"lessons"', user: '"userId"', at: '"createdAt"', naive: true },
  { key: 'practice', table: '"mcq_attempts"', user: 'user_id', at: 'created_at' },
  { key: 'online', table: '"ot_attempts"', user: 'user_id', at: 'created_at' },
  { key: 'mock', table: '"mock_test_attempts"', user: 'user_id', at: 'created_at' },
  { key: 'offline', table: '"offline_test_attempts"', user: 'user_id', at: 'created_at' },
  { key: 'events', table: '"student_events"', user: '"userId"', at: '"createdAt"', where: `type <> 'login'` },
  { key: 'brainGym', table: '"brain_gym_sessions"', user: '"userId"', at: '"createdAt"', naive: true },
  { key: 'arena', table: '"arena_matches"', user: '"userId"', at: '"createdAt"' },
  { key: 'homework', table: '"homework"', user: 'student_id', at: 'submitted_at' },
  { key: 'homeworkDone', table: '"homework"', user: 'student_id', at: 'done_at' },
  { key: 'kit', table: '"student_content_recipients"', user: 'student_id', at: 'opened_at' },
  { key: 'bookReads', table: '"book_reads"', user: 'user_id', at: 'last_at' },
]
const tsCast = (s) => (s.naive ? 'timestamp' : 'timestamptz')
const andWhere = (s) => (s.where ? ` AND ${s.where}` : '')

const q = (sql, ...params) => db.$queryRawUnsafe(sql, ...params).catch(() => [])
const byUser = (rows) => new Map(rows.map((r) => [r.u, r]))

/**
 * Totals per student for the window. `ids` are already known to be students.
 * Returns Map(id → stats).
 */
async function collect(ids, days) {
  const out = new Map()
  if (!ids.length) return out
  const { since, sinceDay } = windowStart(days)

  const [lessons, aiLessons, practice, online, mock, offline, doubts, quizzes, brain, homework, kit, bookReads, ai] = await Promise.all([
    q(`SELECT "userId"::text AS u, count(*)::int AS n, count(*) FILTER (WHERE "completedAt" >= $2::timestamptz)::int AS done,
              COALESCE(sum("slidesCompleted"), 0)::int AS slides
         FROM "lesson_progress" WHERE "userId" = ANY($1::uuid[]) AND "updatedAt" >= $2::timestamptz GROUP BY 1`, ids, since),
    q(`SELECT "userId"::text AS u, count(*)::int AS n FROM "lessons"
        WHERE "userId" = ANY($1::uuid[]) AND "createdAt" >= $2::timestamp AND deleted_at IS NULL GROUP BY 1`, ids, since),
    q(`SELECT user_id::text AS u, count(*)::int AS n, count(*) FILTER (WHERE is_correct)::int AS correct
         FROM "mcq_attempts" WHERE user_id = ANY($1::uuid[]) AND created_at >= $2::timestamptz GROUP BY 1`, ids, since),
    q(`SELECT user_id::text AS u, count(*)::int AS n, COALESCE(sum(correct_count), 0)::int AS correct, COALESCE(sum(total), 0)::int AS total
         FROM "ot_attempts" WHERE user_id = ANY($1::uuid[]) AND created_at >= $2::timestamptz GROUP BY 1`, ids, since),
    q(`SELECT user_id::text AS u, count(*)::int AS n, COALESCE(sum(correct_count), 0)::int AS correct, COALESCE(sum(total), 0)::int AS total
         FROM "mock_test_attempts" WHERE user_id = ANY($1::uuid[]) AND created_at >= $2::timestamptz GROUP BY 1`, ids, since),
    // graded_count, not total: a bank with no answer key grades nothing, and those
    // questions must not count as wrong.
    q(`SELECT user_id::text AS u, count(*)::int AS n, COALESCE(sum(correct_count), 0)::int AS correct, COALESCE(sum(graded_count), 0)::int AS total
         FROM "offline_test_attempts" WHERE user_id = ANY($1::uuid[]) AND created_at >= $2::timestamptz GROUP BY 1`, ids, since),
    q(`SELECT "userId"::text AS u, count(*)::int AS n FROM "student_events"
        WHERE "userId" = ANY($1::uuid[]) AND type = 'doubt' AND "createdAt" >= $2::timestamptz GROUP BY 1`, ids, since),
    q(`SELECT "userId"::text AS u, count(*)::int AS n, count(*) FILTER (WHERE (detail->>'correct')::boolean)::int AS correct
         FROM "student_events" WHERE "userId" = ANY($1::uuid[]) AND type = 'quiz' AND "createdAt" >= $2::timestamptz GROUP BY 1`, ids, since),
    q(`SELECT "userId"::text AS u, count(*)::int AS n, COALESCE(sum("correctCount"), 0)::int AS correct, COALESCE(sum("totalQuestions"), 0)::int AS total
         FROM "brain_gym_sessions" WHERE "userId" = ANY($1::uuid[]) AND "createdAt" >= $2::timestamp GROUP BY 1`, ids, since),
    q(`SELECT student_id::text AS u,
              count(*) FILTER (WHERE submitted_at >= $2::timestamptz OR done_at >= $2::timestamptz)::int AS n,
              count(*) FILTER (WHERE due_on >= ($3::date) AND submitted_at IS NULL AND done_at IS NULL AND due_on < (now() AT TIME ZONE 'Asia/Kolkata')::date)::int AS missed
         FROM "homework" WHERE student_id = ANY($1::uuid[]) AND deleted_at IS NULL GROUP BY 1`, ids, since, sinceDay),
    q(`SELECT student_id::text AS u, count(*)::int AS n FROM "student_content_recipients"
        WHERE student_id = ANY($1::uuid[]) AND opened_at >= $2::timestamptz GROUP BY 1`, ids, since),
    q(`SELECT user_id::text AS u, count(*)::int AS n FROM "book_reads"
        WHERE user_id = ANY($1::uuid[]) AND last_at >= $2::timestamptz GROUP BY 1`, ids, since),
    q(`SELECT user_id::text AS u, COALESCE(sum(seconds_used), 0)::int AS sec FROM "ai_usage_daily"
        WHERE user_id = ANY($1::uuid[]) AND day >= $2::date GROUP BY 1`, ids, sinceDay),
  ])

  // Active days (IST dates with any work) and last active (all time).
  const [dayRows, lastRows] = await Promise.all([
    Promise.all(SOURCES.map((s) => q(
      `SELECT ${s.user}::text AS u, ${istDate(s.at, s.naive)} AS d FROM ${s.table}
        WHERE ${s.user} = ANY($1::uuid[]) AND ${s.at} >= $2::${tsCast(s)}${andWhere(s)} GROUP BY 1, 2`, ids, since))),
    Promise.all(SOURCES.map((s) => q(
      `SELECT ${s.user}::text AS u, max(${s.at}) AS at FROM ${s.table}
        WHERE ${s.user} = ANY($1::uuid[])${andWhere(s)} GROUP BY 1`, ids))),
  ])
  const dayset = new Map()
  for (const r of dayRows.flat()) { if (!dayset.has(r.u)) dayset.set(r.u, new Set()); dayset.get(r.u).add(r.d) }
  const aiDays = await q(`SELECT user_id::text AS u, to_char(day, 'YYYY-MM-DD') AS d FROM "ai_usage_daily"
                           WHERE user_id = ANY($1::uuid[]) AND day >= $2::date`, ids, sinceDay)
  for (const r of aiDays) { if (!dayset.has(r.u)) dayset.set(r.u, new Set()); dayset.get(r.u).add(r.d) }
  const last = new Map()
  for (const r of lastRows.flat()) {
    if (!r.at) continue
    const t = new Date(r.at).getTime()
    if (!last.has(r.u) || t > last.get(r.u)) last.set(r.u, t)
  }

  const m = {
    lessons: byUser(lessons), aiLessons: byUser(aiLessons), practice: byUser(practice), online: byUser(online),
    mock: byUser(mock), offline: byUser(offline), doubts: byUser(doubts), quizzes: byUser(quizzes),
    brain: byUser(brain), homework: byUser(homework), kit: byUser(kit), bookReads: byUser(bookReads), ai: byUser(ai),
  }
  const g = (k, id, f = 'n') => num((m[k].get(id) || {})[f])

  for (const id of ids) {
    const testsN = g('online', id) + g('mock', id) + g('offline', id)
    const testsCorrect = g('online', id, 'correct') + g('mock', id, 'correct') + g('offline', id, 'correct')
    const testsTotal = g('online', id, 'total') + g('mock', id, 'total') + g('offline', id, 'total')
    const practiceN = g('practice', id)
    const s = {
      activeDays: (dayset.get(id) || new Set()).size,
      lastActiveAt: last.has(id) ? new Date(last.get(id)).toISOString() : null,
      lessons: g('lessons', id),
      lessonsCompleted: g('lessons', id, 'done'),
      aiLessons: g('aiLessons', id),
      practice: practiceN,
      practiceAccuracy: pct(g('practice', id, 'correct'), practiceN),
      tests: testsN,
      testsAccuracy: pct(testsCorrect, testsTotal),
      doubts: g('doubts', id),
      quizzes: g('quizzes', id),
      quizAccuracy: pct(g('quizzes', id, 'correct'), g('quizzes', id)),
      brainGym: g('brain', id),
      homeworkDone: g('homework', id),
      homeworkMissed: g('homework', id, 'missed'),
      studyKitOpened: g('kit', id) + g('bookReads', id),
      aiMinutes: Math.round(g('ai', id, 'sec') / 60),
    }
    s.workItems = s.lessons + s.practice + s.tests + s.doubts + s.quizzes + s.brainGym + s.homeworkDone + s.studyKitOpened
    out.set(id, s)
  }
  return out
}

const daysOf = (v) => (WINDOWS.includes(int(v)) ? int(v) : 30)

const SORTS = {
  active: (a, b) => (Date.parse(b.lastActiveAt || 0) || 0) - (Date.parse(a.lastActiveAt || 0) || 0),
  work: (a, b) => b.workItems - a.workItems,
  days: (a, b) => b.activeDays - a.activeDays,
  idle: (a, b) => (Date.parse(a.lastActiveAt || 0) || 0) - (Date.parse(b.lastActiveAt || 0) || 0),
  name: (a, b) => String(a.name || a.email || '').localeCompare(String(b.name || b.email || '')),
}

// GET /api/admin/student-reports
async function list(req, res, next) {
  try {
    const days = daysOf(req.query.days)
    const cls = int(req.query.class)
    if (cls != null && (cls < 1 || cls > 12)) throw new AppError('Class must be 1–12.', 400)
    const page = Math.max(int(req.query.page) || 1, 1)
    const pageSize = Math.min(Math.max(int(req.query.pageSize) || 50, 1), 200)
    const sort = SORTS[req.query.sort] ? req.query.sort : 'active'

    const p = []; const bind = (v) => { p.push(v); return `$${p.length}` }
    const conds = [IS_STUDENT]
    if (cls != null) conds.push(`${CLASS_SQL} = ${bind(cls)}`)
    const search = text(req.query.search)
    if (search) {
      const s = bind(`%${search}%`)
      conds.push(`(u.name ILIKE ${s} OR u.email ILIKE ${s} OR u.phone ILIKE ${s} OR u.school ILIKE ${s})`)
    }
    const students = await db.$queryRawUnsafe(
      `SELECT u.id::text AS id, u.name, u.email, u.phone, u.grade, u.school, u."createdAt"
         FROM "users" u WHERE ${conds.join(' AND ')}
        ORDER BY u."createdAt" DESC NULLS LAST LIMIT ${MAX_STUDENTS}`, ...p)

    const stats = await collect(students.map((s) => s.id), days)
    const rows = students.map((s) => ({ ...s, ...stats.get(s.id) }))
    rows.sort(SORTS[sort])

    // Header numbers over everyone in the filter, not just this page.
    const summary = {
      students: rows.length,
      active: rows.filter((r) => r.activeDays > 0).length,
      inactive: rows.filter((r) => r.activeDays === 0).length,
      lessons: rows.reduce((n, r) => n + r.lessons, 0),
      practice: rows.reduce((n, r) => n + r.practice, 0),
      tests: rows.reduce((n, r) => n + r.tests, 0),
      doubts: rows.reduce((n, r) => n + r.doubts, 0),
      aiMinutes: rows.reduce((n, r) => n + r.aiMinutes, 0),
    }
    const total = rows.length
    return ApiResponse.success(res, {
      days, sort, summary,
      rows: rows.slice((page - 1) * pageSize, page * pageSize),
      total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)),
    })
  } catch (e) { next(e) }
}

// GET /api/admin/student-reports/:id
async function detail(req, res, next) {
  try {
    const id = String(req.params.id || '')
    if (!UUID.test(id)) throw new AppError('Student not found', 404)
    const days = daysOf(req.query.days)
    const [student] = await db.$queryRawUnsafe(
      `SELECT u.id::text AS id, u.name, u.email, u.phone, u.grade, u.school, u.board, u.stream, u."createdAt"
         FROM "users" u WHERE u.id = $1::uuid AND ${IS_STUDENT} LIMIT 1`, id)
    if (!student) throw new AppError('Student not found', 404)

    const { since, sinceDay } = windowStart(days)
    const totals = (await collect([id], days)).get(id)

    const [lessons, practice, online, mock, offline, doubts, quizzes, brain, homework, kit, bookReads, ai, bySubject] = await Promise.all([
      q(`SELECT lp."updatedAt" AS at, lp."slidesCompleted" AS done, lp."slidesTotal" AS total, lp."completedAt" AS "completedAt",
                lp."studyTimeSeconds" AS sec, COALESCE(NULLIF(l."lessonTitle", ''), l.topic, 'Lesson') AS title, l.subject, l.chapter
           FROM "lesson_progress" lp LEFT JOIN "lessons" l ON l.id = lp."lessonId"
          WHERE lp."userId" = $1::uuid AND lp."updatedAt" >= $2::timestamptz`, id, since),
      // One row per question in the table — rolled up per IST day and subtopic.
      q(`SELECT ${istDate('a.created_at')} AS d, max(a.created_at) AS at, st.name AS subtopic, ch.name AS chapter, sub.name AS subject,
                count(*)::int AS n, count(*) FILTER (WHERE a.is_correct)::int AS correct
           FROM "mcq_attempts" a
           LEFT JOIN "subtopics" st ON st.id = a.subtopic_id
           LEFT JOIN "chapters" ch ON ch.id = st.chapter_id
           LEFT JOIN "subjects" sub ON sub.id = ch.subject_id
          WHERE a.user_id = $1::uuid AND a.created_at >= $2::timestamptz
          GROUP BY 1, st.id, st.name, ch.name, sub.name`, id, since),
      q(`SELECT a.created_at AS at, a.correct_count AS correct, a.total, a.attempted, a.time_taken_sec AS sec,
                t.name, t.subject_name AS subject, t.chapter_name AS chapter
           FROM "ot_attempts" a LEFT JOIN "ot_tests" t ON t.id = a.ot_test_id
          WHERE a.user_id = $1::uuid AND a.created_at >= $2::timestamptz`, id, since),
      q(`SELECT a.created_at AS at, a.correct_count AS correct, a.total, a.attempted, a.time_taken_sec AS sec,
                t.name, t.subject, t.chapter
           FROM "mock_test_attempts" a LEFT JOIN "mock_tests" t ON t.id = a.test_id
          WHERE a.user_id = $1::uuid AND a.created_at >= $2::timestamptz`, id, since),
      q(`SELECT created_at AS at, correct_count AS correct, graded_count AS total, attempted, time_taken_sec AS sec,
                COALESCE(test_label, chapter) AS name, subject, chapter
           FROM "offline_test_attempts" WHERE user_id = $1::uuid AND created_at >= $2::timestamptz`, id, since),
      q(`SELECT ${istDate('"createdAt"')} AS d, max("createdAt") AS at, subject, chapter, count(*)::int AS n
           FROM "student_events" WHERE "userId" = $1::uuid AND type = 'doubt' AND "createdAt" >= $2::timestamptz
          GROUP BY 1, subject, chapter`, id, since),
      q(`SELECT ${istDate('"createdAt"')} AS d, max("createdAt") AS at, subject, chapter, count(*)::int AS n,
                count(*) FILTER (WHERE (detail->>'correct')::boolean)::int AS correct
           FROM "student_events" WHERE "userId" = $1::uuid AND type = 'quiz' AND "createdAt" >= $2::timestamptz
          GROUP BY 1, subject, chapter`, id, since),
      q(`SELECT "createdAt" AS at, skill, level, "correctCount" AS correct, "totalQuestions" AS total, "timeTakenSec" AS sec
           FROM "brain_gym_sessions" WHERE "userId" = $1::uuid AND "createdAt" >= $2::timestamp`, id, since),
      q(`SELECT title, subject, status, submitted_at AS "submittedAt", done_at AS "doneAt", checked_at AS "checkedAt",
                teacher_comment AS comment, COALESCE(submitted_at, done_at) AS at
           FROM "homework"
          WHERE student_id = $1::uuid AND deleted_at IS NULL AND COALESCE(submitted_at, done_at) >= $2::timestamptz`, id, since),
      q(`SELECT r.opened_at AS at, c.title, c.kind, c.subject
           FROM "student_content_recipients" r JOIN "student_content" c ON c.id = r.content_id
          WHERE r.student_id = $1::uuid AND r.opened_at >= $2::timestamptz`, id, since),
      q(`SELECT br.last_at AS at, br.opens, bc.kind, ch.title AS chapter, b.title AS book
           FROM "book_reads" br
           JOIN "book_content" bc ON bc.id = br.content_id
           JOIN "book_chapters" ch ON ch.id = bc.chapter_id
           JOIN "books" b ON b.id = ch.book_id
          WHERE br.user_id = $1::uuid AND br.last_at >= $2::timestamptz`, id, since),
      q(`SELECT to_char(day, 'YYYY-MM-DD') AS d, seconds_used AS sec, requests, last_seen_at AS at
           FROM "ai_usage_daily" WHERE user_id = $1::uuid AND day >= $2::date`, id, sinceDay),
      // Practice by subject over the window: where they are strong and weak.
      q(`SELECT COALESCE(sub.name, 'Other') AS subject, count(*)::int AS n, count(*) FILTER (WHERE a.is_correct)::int AS correct
           FROM "mcq_attempts" a
           LEFT JOIN "subtopics" st ON st.id = a.subtopic_id
           LEFT JOIN "chapters" ch ON ch.id = st.chapter_id
           LEFT JOIN "subjects" sub ON sub.id = ch.subject_id
          WHERE a.user_id = $1::uuid AND a.created_at >= $2::timestamptz
          GROUP BY 1 ORDER BY 2 DESC`, id, since),
    ])

    const items = []
    const push = (it) => items.push({ ...it, day: it.day || istKey(it.at) })
    for (const r of lessons) push({ type: 'lesson', at: r.at, title: r.title, subject: r.subject, chapter: r.chapter,
      done: num(r.done), total: num(r.total), completed: !!r.completedAt, minutes: Math.round(num(r.sec) / 60) })
    for (const r of practice) push({ type: 'practice', at: r.at, day: r.d, title: r.subtopic || r.chapter || 'Practice',
      subject: r.subject, chapter: r.chapter, correct: num(r.correct), total: num(r.n) })
    for (const [kind, rows] of [['Online test', online], ['Mock test', mock], ['Online test', offline]]) {
      for (const r of rows) push({ type: 'test', at: r.at, title: r.name || kind, kind, subject: r.subject, chapter: r.chapter,
        correct: num(r.correct), total: num(r.total), attempted: num(r.attempted), minutes: Math.round(num(r.sec) / 60) })
    }
    for (const r of doubts) push({ type: 'doubt', at: r.at, day: r.d, title: r.chapter || r.subject || 'AI Teacher', subject: r.subject, chapter: r.chapter, count: num(r.n) })
    for (const r of quizzes) push({ type: 'quiz', at: r.at, day: r.d, title: r.chapter || r.subject || 'Lesson quiz', subject: r.subject, chapter: r.chapter, correct: num(r.correct), total: num(r.n) })
    for (const r of brain) push({ type: 'brainGym', at: r.at, title: r.skill || 'Brain Gym', level: r.level, correct: num(r.correct), total: num(r.total), minutes: Math.round(num(r.sec) / 60) })
    for (const r of homework) push({ type: 'homework', at: r.at, title: r.title || 'Homework', subject: r.subject,
      submitted: !!r.submittedAt, checked: !!r.checkedAt, comment: r.comment || null })
    for (const r of kit) push({ type: 'studyKit', at: r.at, title: r.title || 'Study Kit item', kind: r.kind, subject: r.subject })
    for (const r of bookReads) push({ type: 'book', at: r.at, title: r.chapter || 'Chapter', book: r.book, kind: r.kind, opens: num(r.opens) })

    const aiByDay = new Map(ai.map((r) => [r.d, { minutes: Math.round(num(r.sec) / 60), requests: num(r.requests) }]))
    const dayKeys = [...new Set([...items.map((i) => i.day), ...aiByDay.keys()])].sort().reverse()
    const timeline = dayKeys.map((d) => ({
      date: d,
      ai: aiByDay.get(d) || null,
      items: items.filter((i) => i.day === d).sort((a, b) => new Date(b.at) - new Date(a.at)),
    }))

    const aiBudget = await aiUsage.status(id).catch(() => null)

    return ApiResponse.success(res, {
      days, student, totals, aiBudget,
      practiceBySubject: bySubject.map((r) => ({ subject: r.subject, total: num(r.n), correct: num(r.correct), accuracy: pct(num(r.correct), num(r.n)) })),
      timeline,
    })
  } catch (e) { next(e) }
}

// PUT /api/admin/student-reports/:id/ai-budget  { usd: number | null }  (users.edit)
// null = back to the default from Settings. Audited.
async function setAiBudget(req, res, next) {
  try {
    const id = String(req.params.id || '')
    if (!UUID.test(id)) throw new AppError('Student not found', 404)
    const raw = req.body ? req.body.usd : undefined
    const usd = raw === null ? null : Number(raw)
    if (usd !== null && (raw === '' || raw === undefined || !Number.isFinite(usd) || usd < 0 || usd > 1000)) {
      throw new AppError('usd must be a number from 0 to 1000, or null for the default', 422)
    }
    const [student] = await db.$queryRawUnsafe(
      `SELECT u.id::text AS id, u.name FROM "users" u WHERE u.id = $1::uuid AND ${IS_STUDENT} LIMIT 1`, id)
    if (!student) throw new AppError('Student not found', 404)
    // Whole points only ($0.001). A tiny value must not round down to 0, which means "no limit".
    const rounded = usd === null ? null : Math.round(usd * 1000) / 1000
    if (usd !== null && usd > 0 && rounded === 0) throw new AppError('The smallest limit is $0.001 (1 point)', 422)
    const before = await aiUsage.status(id)
    await aiUsage.setStudentLimit(id, rounded, req.admin.id)
    const after = await aiUsage.status(id)
    await audit.record(req, {
      module: 'users', action: 'ai_budget', targetType: 'user', targetId: id, targetLabel: student.name,
      before: { usd: before.limitUsd, custom: before.custom }, after: { usd: after.limitUsd, custom: after.custom },
    })
    return ApiResponse.success(res, { aiBudget: after }, 'AI budget saved')
  } catch (e) { next(e) }
}

module.exports = { list, detail, setAiBudget, collect, windowStart, IS_STUDENT }
