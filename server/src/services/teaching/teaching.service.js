'use strict'
// The teacher dashboard, calendar, rescheduling and homework, against the DB.
// createTeachingService(db) for tests; `teachingService` is bound to the real Prisma client.
//
// Ownership is the whole security story here, so it lives in the SQL, not in the
// controller: every teacher query is filtered by `teacher_id = <the logged-in teacher>`,
// every student query by `student_id = <the logged-in student>`. A wrong id therefore
// answers "not found" — never someone else's child, lesson or room link.
//
// WHO TEACHES WHOM is teacher_students: the admin's allocations (Schedule Call), one row
// per teacher + student + subject, carrying the pair's permanent room. The app calls that
// row's id `assignmentId` (the name it had before the two pair lists were merged — see
// prisma/sql/teacher_one_pair_list.sql). A roster row with an empty subject stands for
// every subject that teacher teaches that student.
//
// LESSONS are sessions rows with teacher_id + student_id — exactly what the admin's
// calendar books and shows, so the teacher sees the same thing.

const realDb = require('../../config/database')
const { AppError } = require('../../middleware/errorHandler')
const { buildDashboard, weekWindow, istDateKey, istDayStart, addDays, lessonOut } = require('./dashboard')

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const TITLE_MAX = 120
const DETAILS_MAX = 2000
const NOTE_MAX = 4000
const IMAGES_MAX = 5
const REASON_MAX = 300
const CALENDAR_MAX_DAYS = 62            // a month view with its leading/trailing weeks
const RESCHEDULE_MAX_AHEAD_DAYS = 366
const DAY_MS = 24 * 60 * 60 * 1000

const isUuid = (v) => typeof v === 'string' && UUID_RE.test(v)

// users.grade is free text ("Class 8", "8", blank) → 1..12 or null.
function gradeNum(g) {
  const m = String(g == null ? '' : g).match(/\d+/)
  if (!m) return null
  const n = parseInt(m[0], 10)
  return n >= 1 && n <= 12 ? n : null
}

// A calendar date 'YYYY-MM-DD' that really exists (no 2026-02-30).
function validDate(v) {
  if (typeof v !== 'string' || !DATE_RE.test(v)) return false
  const d = new Date(`${v}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v
}

// Homework fields from a request body → { title, details, dueOn } or an AppError.
// `partial`: an edit may send only some fields. A due date may not be in the past
// (IST), except that an edit may keep an existing past date untouched.
function cleanHomework(body = {}, { partial = false, now = new Date() } = {}) {
  const out = {}
  if (!partial || body.title !== undefined) {
    const title = typeof body.title === 'string' ? body.title.replace(/\s+/g, ' ').trim() : ''
    if (!title) throw new AppError('Give the homework a title.', 422)
    if (title.length > TITLE_MAX) throw new AppError(`The title can be at most ${TITLE_MAX} characters.`, 422)
    out.title = title
  }
  if (!partial || body.details !== undefined) {
    const details = typeof body.details === 'string' ? body.details.trim() : ''
    if (details.length > DETAILS_MAX) throw new AppError(`The details can be at most ${DETAILS_MAX} characters.`, 422)
    out.details = details
  }
  if (!partial || body.dueOn !== undefined) {
    if (!validDate(body.dueOn)) throw new AppError('Pick a due date.', 422)
    if (body.dueOn < istDateKey(now)) throw new AppError('The due date cannot be in the past.', 422)
    out.dueOn = body.dueOn
  }
  return out
}

// Photos on homework are URLs of files this server stored (POST /api/homework/upload →
// uploads/homework/…). Anything else — another site, another upload folder — is refused,
// so a teacher or student can never make the other side's app load an outside URL.
function cleanImages(list, prefix) {
  if (list === undefined) return undefined
  if (!Array.isArray(list)) throw new AppError('Photos must be a list.', 422)
  const out = []
  for (const u of list) {
    // Exactly the names storage.js gives an upload — 32 random hex characters + an image
    // extension — so no "../", no sub-folders, nothing else in the uploads folder.
    if (typeof u !== 'string' || !u.startsWith(prefix) || !/^[a-f0-9]{32}\.(jpg|jpeg|png|webp|gif)$/.test(u.slice(prefix.length))) {
      throw new AppError('A photo was not uploaded through the app. Add it again.', 422)
    }
    if (!out.includes(u)) out.push(u)
  }
  if (out.length > IMAGES_MAX) throw new AppError(`At most ${IMAGES_MAX} photos.`, 422)
  return out
}

// A reschedule request → { to: Date, reason } or an AppError. No cut-off before the
// lesson: a teacher may move a lesson at any time, even one that has already started
// or was missed — only the NEW time has to be in the future.
function cleanReschedule(body = {}, now = new Date()) {
  const raw = typeof body.startsAt === 'string' ? body.startsAt.trim() : ''
  // A full ISO instant with a zone, so "4 PM" can never be read in the server's zone.
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(raw)) {
    throw new AppError('Pick the new date and time.', 422)
  }
  const to = new Date(raw)
  if (Number.isNaN(to.getTime())) throw new AppError('Pick the new date and time.', 422)
  if (to.getTime() <= now.getTime()) throw new AppError('The new time has to be in the future.', 422)
  if (to.getTime() - now.getTime() > RESCHEDULE_MAX_AHEAD_DAYS * DAY_MS) throw new AppError('Pick a time within the next year.', 422)
  const reason = typeof body.reason === 'string' ? body.reason.replace(/\s+/g, ' ').trim() : ''
  if (!reason) throw new AppError('Write a short reason. The student sees it in their email.', 422)
  if (reason.length > REASON_MAX) throw new AppError(`The reason can be at most ${REASON_MAX} characters.`, 422)
  return { to, reason }
}

// A session's end, also for rows written before ends_at existed.
const END = (a) => `COALESCE(${a}.ends_at, ${a}.starts_at + make_interval(mins => ${a}.duration_min))`

// The pair a session belongs to: same teacher, same student, same subject (or the
// roster row with no subject). Needs `s` in scope; yields `p`.
const PAIR_OF_SESSION = `LEFT JOIN LATERAL (
    SELECT p.id, p.meeting_link FROM teacher_students p
     WHERE p."teacherId" = s.teacher_id AND p."studentId" = s.student_id
       AND (p.subject = '' OR lower(p.subject) = lower(s.subject))
     ORDER BY (p.subject = '') LIMIT 1) p ON true`

// One lesson as lessonOut() wants it.
const LESSON = `s.id::text AS id, p.id::text AS "assignmentId", s.student_id::text AS "studentId",
      s.title, s.subject, s.class_level AS "classLevel", s.status, s.series_id::text AS "seriesId",
      s.starts_at AS "startsAt", ${END('s')} AS "endsAt", s.duration_min AS "durationMin",
      u.name AS "studentName", COALESCE(s.meeting_link, p.meeting_link) AS "roomLink", mv.moved_at AS "movedAt"
    FROM sessions s
    LEFT JOIN users u ON u.id = s.student_id
    ${PAIR_OF_SESSION}
    LEFT JOIN LATERAL (SELECT max(r.created_at) AS moved_at FROM session_reschedules r WHERE r.session_id = s.id) mv ON true`

// Homework rows: their own teacher/student/subject, plus the pair they belong to now (may
// be gone if the admin removed the allocation — the homework stays).
const HW_COLS = `h.id::text AS id, p.id::text AS "assignmentId", h.title, h.details,
  to_char(h.due_on, 'YYYY-MM-DD') AS "dueOn", h.status, h.done_at AS "doneAt", h.created_at AS "createdAt",
  h.attachments, h.submission_note AS "submissionNote", h.submission_images AS "submissionImages",
  h.submitted_at AS "submittedAt", h.checked_at AS "checkedAt", h.teacher_comment AS "teacherComment",
  h.subject, st.grade AS "studentGrade"`
const HW_FROM = `FROM homework h
    JOIN users st ON st.id = h.student_id
    LEFT JOIN LATERAL (
      SELECT p.id FROM teacher_students p
       WHERE p."teacherId" = h.teacher_id AND p."studentId" = h.student_id
         AND (p.subject = '' OR lower(p.subject) = lower(h.subject))
       ORDER BY (p.subject = '') LIMIT 1) p ON true`

function hwOut(r, today) {
  return {
    id: r.id,
    assignmentId: r.assignmentId || null,
    title: r.title,
    details: r.details || '',
    dueOn: r.dueOn,
    status: r.status,
    doneAt: r.doneAt ? new Date(r.doneAt).toISOString() : null,
    givenAt: r.createdAt ? new Date(r.createdAt).toISOString() : null,
    images: Array.isArray(r.attachments) ? r.attachments : [],          // the teacher's photos
    // The student's work. Kept after an undo (as a draft), but only "submitted" with a date.
    submission: (r.submittedAt || r.submissionNote || (Array.isArray(r.submissionImages) && r.submissionImages.length))
      ? { note: r.submissionNote || '', images: Array.isArray(r.submissionImages) ? r.submissionImages : [], submittedAt: r.submittedAt ? new Date(r.submittedAt).toISOString() : null }
      : null,
    checkedAt: r.checkedAt ? new Date(r.checkedAt).toISOString() : null,
    teacherComment: r.teacherComment || '',
    overdue: r.status !== 'done' && r.dueOn < today,
    subject: r.subject,
    classLevel: gradeNum(r.studentGrade),
    ...(r.studentName !== undefined ? { studentName: r.studentName } : {}),
    ...(r.teacherName !== undefined ? { teacherName: r.teacherName } : {}),
  }
}

// The overlap guards' names (teacher_permanent_room.sql), in a Postgres error message.
const overlapOf = (e) => {
  const m = String((e && e.message) || '')
  return /sessions_teacher_no_overlap/.test(m) ? 'teacher' : /sessions_student_no_overlap/.test(m) ? 'student' : null
}

function createTeachingService(db, { uploadsPrefix } = {}) {
  // Where this server's homework photos live (see cleanImages).
  const prefix = uploadsPrefix || `${require('../../config/env').config.publicUrl}/uploads/homework/`

  // The teacher's pairs, each with its next lesson.
  async function pairsOf(teacherId, now) {
    const rows = await db.$queryRawUnsafe(
      `SELECT p.id::text AS "assignmentId", p."studentId"::text AS "studentId", u.name AS "studentName",
              u.grade, p.subject, p.meeting_link AS "roomLink",
              (SELECT min(s.starts_at) FROM sessions s
                WHERE s.teacher_id = p."teacherId" AND s.student_id = p."studentId"
                  AND (p.subject = '' OR lower(s.subject) = lower(p.subject))
                  AND s.deleted_at IS NULL AND s.status = 'scheduled' AND ${END('s')} > $2
              ) AS "nextLessonAt"
         FROM teacher_students p JOIN users u ON u.id = p."studentId"
        WHERE p."teacherId" = $1::uuid AND u.deleted_at IS NULL
        ORDER BY lower(u.name), lower(p.subject)`, teacherId, now)
    return rows.map((r) => ({ ...r, classLevel: gradeNum(r.grade) }))
  }

  // ── dashboard ─────────────────────────────────────────────────────────────────
  async function dashboard(teacherId, now = new Date()) {
    const { from, to } = weekWindow(now)
    const pairs = await pairsOf(teacherId, now)
    const lessons = await db.$queryRawUnsafe(
      `SELECT ${LESSON}
        WHERE s.teacher_id = $1::uuid AND s.deleted_at IS NULL AND s.status IN ('scheduled', 'completed')
          AND s.starts_at < $3 AND ${END('s')} > $2
        ORDER BY s.starts_at`, teacherId, from, to)
    // The next lesson may be after this week.
    const [nextRow] = await db.$queryRawUnsafe(
      `SELECT ${LESSON}
        WHERE s.teacher_id = $1::uuid AND s.deleted_at IS NULL AND s.status = 'scheduled'
          AND ${END('s')} > $2
        ORDER BY s.starts_at LIMIT 1`, teacherId, now)

    return buildDashboard({ now, pairs, lessons, nextRow: nextRow || null })
  }

  // ── calendar: the same lessons the admin's Schedule Call shows for this teacher ──
  // IST calendar days from..to (inclusive), cancelled ones too (the app strikes them through).
  async function calendar(teacherId, { from, to } = {}, now = new Date()) {
    if (!validDate(from) || !validDate(to)) throw new AppError('from and to must be dates (YYYY-MM-DD).', 422)
    if (to < from) throw new AppError('to must not be before from.', 422)
    const days = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS) + 1
    if (days > CALENDAR_MAX_DAYS) throw new AppError(`At most ${CALENDAR_MAX_DAYS} days at a time.`, 422)
    const rows = await db.$queryRawUnsafe(
      `SELECT ${LESSON}
        WHERE s.teacher_id = $1::uuid AND s.deleted_at IS NULL
          AND s.starts_at < $3 AND ${END('s')} > $2
        ORDER BY s.starts_at`, teacherId, istDayStart(from), istDayStart(addDays(to, 1)))
    return { from, to, timezone: 'Asia/Kolkata', lessons: rows.map((r) => ({ ...lessonOut(r, now), title: r.title || '' })) }
  }

  // ── reschedule: the teacher moves one of their own lessons ───────────────────
  // Moves straight away (no admin approval). Returns what the controller needs to tell
  // people: the lesson as it is now, where it was, the reason, and whether it has a student.
  async function reschedule(teacherId, lessonId, body = {}, now = new Date(), { teacherName = null } = {}) {
    if (!isUuid(lessonId)) throw new AppError('Lesson not found.', 404)
    const { to, reason } = cleanReschedule(body, now)

    const [cur] = await db.$queryRawUnsafe(
      `SELECT s.id::text AS id, s.status, s.starts_at, s.duration_min, s.student_id::text AS student_id,
              s.title, s.subject, u.name AS student_name
         FROM sessions s LEFT JOIN users u ON u.id = s.student_id
        WHERE s.id = $1::uuid AND s.teacher_id = $2::uuid AND s.deleted_at IS NULL`, lessonId, teacherId)
    if (!cur) throw new AppError('Lesson not found.', 404)
    if (cur.status !== 'scheduled') {
      throw new AppError(cur.status === 'cancelled' ? 'This lesson was cancelled, so it cannot be moved.'
        : cur.status === 'completed' ? 'This lesson is marked done, so it cannot be moved.'
          : 'This lesson cannot be moved.', 409)
    }
    const from = new Date(cur.starts_at)
    if (from.getTime() === to.getTime()) throw new AppError('The lesson is already at that time.', 422)
    const end = new Date(to.getTime() + (Number(cur.duration_min) || 60) * 60000)
    const who = cur.student_name || 'The student'

    // Clashes, checked first so the message can say what is in the way. The database's
    // overlap guards are still the final word (see the catch below).
    const [mine] = await db.$queryRawUnsafe(
      `SELECT s.starts_at, u.name FROM sessions s LEFT JOIN users u ON u.id = s.student_id
        WHERE s.teacher_id = $1::uuid AND s.id <> $2::uuid AND s.deleted_at IS NULL AND s.status = 'scheduled'
          AND s.starts_at < $4 AND ${END('s')} > $3 LIMIT 1`, teacherId, lessonId, to, end)
    if (mine) throw new AppError(`You already have a lesson${mine.name ? ` with ${mine.name}` : ''} at that time.`, 409)
    if (cur.student_id) {
      // Only that it clashes — not with whom: another teacher's lesson is not ours to show.
      const [theirs] = await db.$queryRawUnsafe(
        `SELECT 1 AS x FROM sessions s
          WHERE s.student_id = $1::uuid AND s.id <> $2::uuid AND s.deleted_at IS NULL AND s.status = 'scheduled'
            AND s.starts_at < $4 AND ${END('s')} > $3 LIMIT 1`, cur.student_id, lessonId, to, end)
      if (theirs) throw new AppError(`${who} has another lesson at that time.`, 409)
    }

    try {
      await db.$transaction(async (tx) => {
        // Guarded on the old start: if someone else moved it a moment ago, say so rather
        // than silently moving it again from a time the teacher never saw.
        const n = await tx.$executeRawUnsafe(
          `UPDATE sessions
              SET starts_at = $3,
                  -- A room still to be made is made the same distance before the new time.
                  room_mint_at = CASE WHEN meeting_link IS NULL AND room_mint_at IS NOT NULL
                                      THEN room_mint_at + ($3::timestamptz - starts_at) ELSE room_mint_at END,
                  updated_at = now()
            WHERE id = $1::uuid AND teacher_id = $2::uuid AND deleted_at IS NULL
              AND status = 'scheduled' AND date_trunc('milliseconds', starts_at) = date_trunc('milliseconds', $4::timestamptz)`, lessonId, teacherId, to, from)
        if (!n) throw new AppError('This lesson changed a moment ago. Refresh and try again.', 409)
        await tx.$executeRawUnsafe(
          `INSERT INTO session_reschedules (session_id, moved_by, moved_by_name, moved_by_role, from_starts_at, to_starts_at, reason)
           VALUES ($1::uuid, $2::uuid, $3, 'teacher', $4, $5, $6)`, lessonId, teacherId, teacherName, from, to, reason)
      })
    } catch (e) {
      const o = overlapOf(e)
      if (o === 'teacher') throw new AppError('You already have a lesson at that time.', 409)
      if (o === 'student') throw new AppError(`${who} has another lesson at that time.`, 409)
      throw e
    }

    const [row] = await db.$queryRawUnsafe(`SELECT ${LESSON} WHERE s.id = $1::uuid`, lessonId)
    return {
      lesson: { ...lessonOut(row, now), title: row.title || '' },
      previousStartsAt: from.toISOString(),
      reason,
      studentId: cur.student_id || null,
      label: cur.title || cur.subject || 'Lesson',
    }
  }

  // ── homework: the teacher's side ─────────────────────────────────────────────
  // The teacher's own pair, or a 404 (someone else's pair looks exactly like none).
  async function ownPair(teacherId, assignmentId) {
    if (!isUuid(assignmentId)) throw new AppError('Choose one of your students.', 422)
    const [p] = await db.$queryRawUnsafe(
      `SELECT p.id::text AS id, p."studentId"::text AS "studentId", p.subject
         FROM teacher_students p JOIN users u ON u.id = p."studentId"
        WHERE p.id = $1::uuid AND p."teacherId" = $2::uuid AND u.deleted_at IS NULL`,
      assignmentId, teacherId)
    if (!p) throw new AppError('That student is not one of yours.', 404)
    return p
  }

  async function listHomework(teacherId, { assignmentId } = {}, now = new Date()) {
    const p = [teacherId]
    let extra = ''
    if (assignmentId !== undefined) {
      const pair = await ownPair(teacherId, assignmentId)
      p.push(pair.studentId, pair.subject)
      extra = ` AND h.student_id = $2::uuid AND ($3::text = '' OR lower(h.subject) = lower($3::text))`
    }
    const rows = await db.$queryRawUnsafe(
      `SELECT ${HW_COLS}, st.name AS "studentName"
         ${HW_FROM}
        WHERE h.teacher_id = $1::uuid AND h.deleted_at IS NULL${extra}
        ORDER BY (h.status = 'done'), h.due_on, h.created_at`, ...p)
    const today = istDateKey(now)
    return rows.map((r) => hwOut(r, today))
  }

  async function giveHomework(teacherId, body = {}, now = new Date()) {
    const pair = await ownPair(teacherId, body.assignmentId)
    const hw = cleanHomework(body, { now })
    const images = cleanImages(body.images, prefix) || []
    const [row] = await db.$queryRawUnsafe(
      `INSERT INTO homework (teacher_id, student_id, subject, title, details, due_on, created_by, attachments)
       VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6::date, $1::uuid, $7::jsonb) RETURNING id::text AS id`,
      teacherId, pair.studentId, pair.subject, hw.title, hw.details, hw.dueOn, JSON.stringify(images))
    return (await listHomework(teacherId, {}, now)).find((h) => h.id === row.id)
  }

  // Edit or (with { delete: true }) remove one of the teacher's own homework items.
  async function editHomework(teacherId, id, body = {}, now = new Date()) {
    if (!isUuid(id)) throw new AppError('Homework not found.', 404)
    const [own] = await db.$queryRawUnsafe(
      `SELECT h.id, to_char(h.due_on, 'YYYY-MM-DD') AS "dueOn" FROM homework h
        WHERE h.id = $1::uuid AND h.teacher_id = $2::uuid AND h.deleted_at IS NULL`, id, teacherId)
    if (!own) throw new AppError('Homework not found.', 404)
    if (body.delete === true) {
      await db.$executeRawUnsafe(`UPDATE homework SET deleted_at = now(), updated_at = now() WHERE id = $1::uuid`, id)
      return { id, deleted: true }
    }
    // Keeping an existing (now past) due date is fine; only a NEW date must not be past.
    const b = { ...body }
    if (b.dueOn !== undefined && b.dueOn === own.dueOn) delete b.dueOn
    const hw = cleanHomework(b, { partial: true, now })
    const images = cleanImages(body.images, prefix)
    if (!Object.keys(hw).length && images === undefined) throw new AppError('Nothing to change.', 422)
    await db.$executeRawUnsafe(
      `UPDATE homework SET title = COALESCE($2, title), details = COALESCE($3, details),
              due_on = COALESCE($4::date, due_on), attachments = COALESCE($5::jsonb, attachments), updated_at = now()
        WHERE id = $1::uuid`, id, hw.title ?? null, hw.details ?? null, hw.dueOn ?? null, images === undefined ? null : JSON.stringify(images))
    return (await listHomework(teacherId, {}, now)).find((h) => h.id === id)
  }

  // The teacher marks a homework checked (with an optional comment), or un-checks it.
  async function checkHomework(teacherId, id, body = {}, now = new Date()) {
    if (!isUuid(id)) throw new AppError('Homework not found.', 404)
    const comment = typeof body.comment === 'string' ? body.comment.trim() : ''
    if (comment.length > DETAILS_MAX) throw new AppError(`The comment can be at most ${DETAILS_MAX} characters.`, 422)
    const uncheck = body.uncheck === true
    const n = await db.$executeRawUnsafe(
      `UPDATE homework h SET checked_at = CASE WHEN $3 THEN NULL ELSE now() END,
              teacher_comment = CASE WHEN $3 THEN teacher_comment ELSE NULLIF($4, '') END, updated_at = now()
        WHERE h.id = $1::uuid AND h.teacher_id = $2::uuid AND h.deleted_at IS NULL`,
      id, teacherId, uncheck, comment)
    if (!n) throw new AppError('Homework not found.', 404)
    return (await listHomework(teacherId, {}, now)).find((h) => h.id === id)
  }

  // "My class": each pair with its homework counts.
  async function myClass(teacherId, now = new Date()) {
    const today = istDateKey(now)
    const pairs = await pairsOf(teacherId, now)
    const counts = await db.$queryRawUnsafe(
      `SELECT p.id::text AS "assignmentId",
              count(h.id)::int AS given,
              count(h.id) FILTER (WHERE h.status = 'done')::int AS done,
              count(h.id) FILTER (WHERE h.status <> 'done' AND h.due_on < $2::date)::int AS overdue
         FROM teacher_students p
         LEFT JOIN homework h ON h.teacher_id = p."teacherId" AND h.student_id = p."studentId"
                             AND (p.subject = '' OR lower(h.subject) = lower(p.subject)) AND h.deleted_at IS NULL
        WHERE p."teacherId" = $1::uuid
        GROUP BY p.id`, teacherId, today)
    const by = new Map(counts.map((c) => [c.assignmentId, c]))
    return pairs.map((r) => {
      const c = by.get(r.assignmentId) || { given: 0, done: 0, overdue: 0 }
      return {
        assignmentId: r.assignmentId,
        studentId: r.studentId,
        studentName: r.studentName,
        classLevel: r.classLevel,
        subject: r.subject,
        roomLink: r.roomLink || null,
        nextLessonAt: r.nextLessonAt ? new Date(r.nextLessonAt).toISOString() : null,
        homework: { given: c.given, done: c.done, overdue: c.overdue },
      }
    })
  }

  // ── the student's classes: their teachers, room links, next class ─────────────
  // One row per pair of this student. The room link goes only to the student of the
  // pair (and the teacher) — filtered by student here, never by class.
  async function studentClasses(studentId, now = new Date()) {
    const rows = await db.$queryRawUnsafe(
      `SELECT p.id::text AS "assignmentId", p.subject, me.grade, p.meeting_link AS "pairRoom",
              t.name AS "teacherName", nx.id::text AS "lessonId", nx.starts_at AS "startsAt",
              nx.ends_at AS "endsAt", nx.duration_min AS "durationMin", nx.meeting_link AS "lessonRoom", nx.subject AS "lessonSubject"
         FROM teacher_students p
         JOIN users t ON t.id = p."teacherId" AND t.deleted_at IS NULL
         JOIN users me ON me.id = p."studentId"
         LEFT JOIN LATERAL (
           SELECT s.id, s.starts_at, ${END('s')} AS ends_at, s.duration_min, s.meeting_link, s.subject FROM sessions s
            WHERE s.student_id = p."studentId" AND s.teacher_id = p."teacherId"
              AND (p.subject = '' OR lower(s.subject) = lower(p.subject))
              AND s.deleted_at IS NULL AND s.status = 'scheduled' AND ${END('s')} > $2
            ORDER BY s.starts_at LIMIT 1) nx ON true
        WHERE p."studentId" = $1::uuid
        ORDER BY nx.starts_at NULLS LAST, lower(p.subject)`, studentId, now)
    return rows.map((r) => {
      const roomLink = r.pairRoom || r.lessonRoom || null
      const subject = r.subject || r.lessonSubject || ''
      const classLevel = gradeNum(r.grade)
      return {
        assignmentId: r.assignmentId,
        subject,
        classLevel,
        teacherName: r.teacherName,
        roomLink,
        next: r.startsAt ? lessonOut({ id: r.lessonId, assignmentId: r.assignmentId, subject, classLevel, startsAt: r.startsAt, endsAt: r.endsAt, durationMin: r.durationMin, roomLink }, now) : null,
      }
    })
  }

  // ── homework: the student's side ─────────────────────────────────────────────
  async function studentHomework(studentId, now = new Date()) {
    const rows = await db.$queryRawUnsafe(
      `SELECT ${HW_COLS}, t.name AS "teacherName"
         ${HW_FROM}
         LEFT JOIN users t ON t.id = h.teacher_id
        WHERE h.student_id = $1::uuid AND h.deleted_at IS NULL
        ORDER BY (h.status = 'done'), h.due_on, h.created_at`, studentId)
    const today = istDateKey(now)
    return rows.map((r) => hwOut(r, today))
  }

  // The student hands in their work: a note and/or photos. That also marks it done, and a
  // fresh hand-in clears an earlier check (the teacher looks again).
  async function submitHomework(studentId, id, body = {}, now = new Date()) {
    if (!isUuid(id)) throw new AppError('Homework not found.', 404)
    const note = typeof body.note === 'string' ? body.note.trim() : ''
    if (note.length > NOTE_MAX) throw new AppError(`Your answer can be at most ${NOTE_MAX} characters.`, 422)
    const images = cleanImages(body.images || [], prefix)
    if (!note && !images.length) throw new AppError('Write your answer or add a photo of your work.', 422)
    const n = await db.$executeRawUnsafe(
      `UPDATE homework h SET status = 'done', done_at = now(), submission_note = NULLIF($3, ''),
              submission_images = $4::jsonb, submitted_at = now(), checked_at = NULL, teacher_comment = NULL, updated_at = now()
        WHERE h.id = $1::uuid AND h.student_id = $2::uuid AND h.deleted_at IS NULL`,
      id, studentId, note, JSON.stringify(images))
    if (!n) throw new AppError('Homework not found.', 404)
    return (await studentHomework(studentId, now)).find((h) => h.id === id)
  }

  // Who may upload a homework photo: a teacher, or a student who has a teacher.
  async function mayUpload(userId, role) {
    if (role === 'teacher') return true
    const [row] = await db.$queryRawUnsafe(
      `SELECT 1 AS ok FROM teacher_students WHERE "studentId" = $1::uuid LIMIT 1`, userId)
    return !!row
  }

  // The student ticks their own homework done (or un-ticks it).
  async function markHomework(studentId, id, done, now = new Date()) {
    if (!isUuid(id)) throw new AppError('Homework not found.', 404)
    // STU-049: a checked homework cannot be un-ticked (submitting again still clears the check).
    const n = await db.$executeRawUnsafe(
      `UPDATE homework h SET status = $3, done_at = CASE WHEN $3 = 'done' THEN now() ELSE NULL END,
              submitted_at = CASE WHEN $3 = 'done' THEN submitted_at ELSE NULL END, updated_at = now()
        WHERE h.id = $1::uuid AND h.student_id = $2::uuid AND h.deleted_at IS NULL
          AND ($3 = 'done' OR h.checked_at IS NULL)`,
      id, studentId, done ? 'done' : 'assigned')
    const hw = (await studentHomework(studentId, now)).find((h) => h.id === id)
    if (!hw) throw new AppError('Homework not found.', 404)
    if (!n) throw new AppError('Your teacher has already checked this homework.', 409)
    return hw
  }

  return {
    dashboard, calendar, reschedule,
    listHomework, giveHomework, editHomework, checkHomework, myClass,
    studentClasses, studentHomework, submitHomework, markHomework, mayUpload,
  }
}

module.exports = {
  createTeachingService, teachingService: createTeachingService(realDb),
  cleanHomework, cleanImages, cleanReschedule, validDate, gradeNum, IMAGES_MAX, REASON_MAX,
}
