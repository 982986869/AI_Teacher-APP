'use strict'

// The two things 1:1 tuition needs an admin to manage before a lesson can be booked:
// who teaches whom for which subject, and where each teacher's room is.
//
// Kept out of sessions.controller because neither is a session. A pairing outlives
// every lesson booked under it, and a teacher's room outlives the pairing.

const ApiResponse = require('../../utils/ApiResponse')
const { AppError } = require('../../middleware/errorHandler')
const audit = require('../../services/admin/audit.service')
const allocation = require('../../services/allocation.service')
const pairRoom = require('../../services/pairRoom.service')
const series = require('../../services/sessionSeries.service')
const notify = require('../../services/sessionNotify.service')
const db = require('../../config/database')

// GET /api/admin/tuition/allocations?studentId=&teacherId=&subject=
async function listAllocations(req, res, next) {
  try {
    const rows = await allocation.list({
      studentId: req.query.studentId || null,
      teacherId: req.query.teacherId || null,
      subject: req.query.subject || null,
    })
    return ApiResponse.success(res, { rows })
  } catch (e) { next(e) }
}

// POST /api/admin/tuition/allocations
// { teacherEmail | teacherId, studentEmail | studentId, subject }
//
// Either side may be named by email, because email is what an operator actually has in
// front of them — in a spreadsheet, in a message from a parent — and making them look
// up a UUID first is how pairings stop being kept up to date.
async function createAllocation(req, res, next) {
  try {
    const b = req.body || {}
    const out = await allocation.allocate({
      teacher: { id: b.teacherId, email: b.teacherEmail },
      student: { id: b.studentId, email: b.studentEmail },
      subject: b.subject,
    })
    await audit.record(req, {
      module: 'tuition', action: 'allocate', targetType: 'allocation', targetId: out.id,
      targetLabel: `${out.teacher.email} → ${out.student.email} (${out.subject})`, after: out,
    })

    // Tell both of them, and the parents, that the pairing exists — before any lesson
    // is booked. A teacher should learn they have a new student from us, not from a
    // class appearing in their diary.
    //
    // Outside the allocate() call and tolerant of failure: a queue that is briefly
    // unavailable must not undo a pairing that already exists.
    let mail = null
    try { mail = await notify.onAllocated(out.id) }
    catch (e) { console.warn('[tuition] allocated but could not queue mail: ' + e.message) }

    const told = (mail && mail.rows || []).filter((r) => r.id).map((r) => r.role)
    return ApiResponse.created(res, { allocation: out, mail },
      told.length
        ? `Allocated. ${told.join(', ')} will be emailed.`
        : 'Allocated.')
  } catch (e) { next(e) }
}

// DELETE /api/admin/tuition/allocations/:id
async function removeAllocation(req, res, next) {
  try {
    const [cur] = await allocation.list({})
      .then((rows) => rows.filter((r) => r.id === req.params.id))
    const out = await allocation.deallocate(req.params.id)
    await audit.record(req, {
      module: 'tuition', action: 'deallocate', targetType: 'allocation', targetId: req.params.id,
      targetLabel: cur ? `${cur.teacherEmail} → ${cur.studentEmail} (${cur.subject})` : req.params.id,
      before: cur || null,
    })
    // Said plainly because it is the first thing an operator wonders: removing a
    // pairing changes what can be booked NEXT, and cancels nothing already in the diary.
    return ApiResponse.success(res, out, 'Allocation removed. Lessons already booked are unaffected.')
  } catch (e) { next(e) }
}

// GET /api/admin/tuition/teachers
// Every teacher, their standing room, and how many lessons are on their books.
async function listTeachers(req, res, next) {
  try {
    // No room column here any more: a room belongs to a PAIR, not to a teacher, so
    // "this teacher's link" is no longer a thing that exists. What a teacher has is a
    // number of pairings, each with its own room.
    const rows = await db.$queryRawUnsafe(
      `SELECT u.id::text AS id, u.name, u.email,
              (SELECT count(*)::int FROM "teacher_students" ts WHERE ts."teacherId" = u.id) AS "pairCount",
              (SELECT count(*)::int FROM "sessions" s
                WHERE s.teacher_id = u.id AND s.deleted_at IS NULL
                  AND s.status = 'scheduled' AND s.starts_at > now()) AS "upcomingCount"
         FROM "users" u
        WHERE u.account_type = 'teacher' AND u.deleted_at IS NULL
        ORDER BY u.name NULLS LAST`)
    return ApiResponse.success(res, { rows })
  } catch (e) { next(e) }
}

// POST /api/admin/tuition/teachers/:id/room
// Mint this teacher's room if they have none. Idempotent: calling it again returns the
// room they already have rather than replacing it, because replacing a link a teacher
// has already learned is a thing that should take a deliberate second action.
async function ensureRoom(req, res, next) {
  try {
    const out = await pairRoom.getOrCreate({ teacherId: req.body.teacherId, studentId: req.body.studentId, subject: req.body.subject })
    if (out.created) {
      await audit.record(req, {
        module: 'tuition', action: 'room.create', targetType: 'teacher', targetId: req.params.id,
        after: { link: out.link, provider: out.provider },
      })
    }
    return ApiResponse.success(res, out, out.created ? 'Room created' : 'Teacher already has a room')
  } catch (e) {
    if (e.code && String(e.code).startsWith('MEETING_PROVIDER')) {
      return next(new AppError(e.message, e.code === 'MEETING_PROVIDER_RATE_LIMITED' ? 429 : 502))
    }
    next(e)
  }
}

// POST /api/admin/tuition/teachers/:id/room/rotate
// Replace the room. For when a link has reached someone it should not have.
async function rotateRoom(req, res, next) {
  try {
    const out = await pairRoom.rotate(req.params.id)
    await audit.record(req, {
      module: 'tuition', action: 'room.rotate', targetType: 'teacher', targetId: req.params.id,
      before: { link: out.previousLink }, after: { link: out.link },
    })
    // The count is the point of the message: lessons already in the diary still carry
    // the OLD link, and nobody should discover that on the day.
    // Upcoming lessons are re-pointed automatically — a pair's room is the pair's, so
    // moving it moves every lesson that has not happened yet. Past lessons keep the old
    // link, because that is where they actually took place.
    const msg = out.upcomingRepointed
      ? `New room created. ${out.upcomingRepointed} upcoming lesson(s) moved to it; past lessons keep the old link.`
      : 'New room created. No upcoming lessons needed moving.'
    return ApiResponse.success(res, out, msg)
  } catch (e) {
    if (e.code && String(e.code).startsWith('MEETING_PROVIDER')) {
      return next(new AppError(e.message, e.code === 'MEETING_PROVIDER_RATE_LIMITED' ? 429 : 502))
    }
    next(e)
  }
}

// GET /api/admin/tuition/students?q=
// For the booking screen's student picker. Searches name and email, because an operator
// may have either.
async function listStudents(req, res, next) {
  try {
    const q = String(req.query.q || '').trim()
    const p = []; const bind = (v) => { p.push(v); return `$${p.length}` }
    const conds = ["account_type = 'student'", 'deleted_at IS NULL']
    if (q) conds.push(`(name ILIKE ${bind('%' + q + '%')} OR email ILIKE ${bind('%' + q + '%')})`)
    const rows = await db.$queryRawUnsafe(
      `SELECT id::text AS id, name, email, grade, board
         FROM "users" WHERE ${conds.join(' AND ')} ORDER BY name NULLS LAST LIMIT 100`, ...p)
    // users.grade is prose ("Class 8"); the portal wants a number it can compare and
    // sort. Normalised here so the client never has to parse a sentence.
    return ApiResponse.success(res, {
      rows: rows.map((r) => ({
        id: r.id, name: r.name, email: r.email, board: r.board,
        classLevel: allocation.gradeNum(r.grade),
      })),
    })
  } catch (e) { next(e) }
}

// GET /api/admin/tuition/calendar?teacherId=&from=&to=
//
// Every lesson in a window, for the month grid. Teacher-scoped when teacherId is given,
// which is the flow: pick a teacher, then look at their month.
//
// Returns the people as names rather than ids — a calendar cell has room for
// "Aarav · Physics" and none at all for a UUID.
async function calendar(req, res, next) {
  try {
    const from = String(req.query.from || '').trim()
    const to = String(req.query.to || '').trim()
    if (!from || !to) throw new AppError('from and to dates are required', 422)

    const p = []; const bind = (v) => { p.push(v); return `$${p.length}` }
    const conds = ['s.deleted_at IS NULL',
      `s.starts_at >= ${bind(from)}::timestamptz`,
      `s.starts_at < (${bind(to)}::date + 1)::timestamptz`]
    if (req.query.teacherId) conds.push(`s.teacher_id = ${bind(req.query.teacherId)}::uuid`)
    if (req.query.studentId) conds.push(`s.student_id = ${bind(req.query.studentId)}::uuid`)

    const rows = await db.$queryRawUnsafe(
      `SELECT s.id::text AS id, s.title, s.subject, s.status, s.mode,
              s.starts_at AS "startsAt", s.ends_at AS "endsAt", s.duration_min AS "durationMin",
              s.meeting_link AS "meetingLink", s.audience,
              s.series_id::text AS "seriesId",
              s.teacher_id::text AS "teacherId", COALESCE(t.name, s.teacher_name) AS "teacherName",
              s.student_id::text AS "studentId", st.name AS "studentName", st.email AS "studentEmail"
         FROM "sessions" s
         LEFT JOIN "users" t  ON t.id  = s.teacher_id
         LEFT JOIN "users" st ON st.id = s.student_id
        WHERE ${conds.join(' AND ')}
        ORDER BY s.starts_at`, ...p)
    return ApiResponse.success(res, { rows })
  } catch (e) { next(e) }
}

// ── Recurring lessons ────────────────────────────────────────────────────────

async function listSeries(req, res, next) {
  try {
    const rows = await series.list({
      teacherId: req.query.teacherId || null,
      studentId: req.query.studentId || null,
    })
    return ApiResponse.success(res, { rows })
  } catch (e) { next(e) }
}

// POST /api/admin/tuition/series
// Creates the rule AND generates the lessons in one call, because a recurring booking
// that produced no lessons would look to an operator exactly like a failure.
async function createSeries(req, res, next) {
  try {
    const made = await series.create(req.body || {}, req.admin)
    const gen = await series.generate(made.id)
    await audit.record(req, {
      module: 'tuition', action: 'series.create', targetType: 'series', targetId: made.id,
      targetLabel: `${made.subject}: ${made.teacher.name} to ${made.student.name}`, after: { made, gen },
    })
    // The skipped list is the useful half: those are dates somebody is already booked,
    // and they need a human decision rather than a silent omission.
    const msg = gen.note
      ? `Series saved. ${gen.note}`
      : gen.skipped.length
        ? `${gen.generated} lesson(s) scheduled. ${gen.skipped.length} date(s) skipped — see details.`
        : `${gen.generated} lesson(s) scheduled.`
    return ApiResponse.created(res, { series: made, generated: gen }, msg)
  } catch (e) { next(e) }
}

async function regenerateSeries(req, res, next) {
  try {
    const gen = await series.generate(req.params.id, { until: req.body && req.body.until })
    return ApiResponse.success(res, gen, `${gen.generated} new lesson(s) scheduled.`)
  } catch (e) { next(e) }
}

async function setSeriesStatus(req, res, next) {
  try {
    const out = await series.setStatus(req.params.id, String((req.body && req.body.status) || ''))
    await audit.record(req, {
      module: 'tuition', action: `series.${out.status}`, targetType: 'series', targetId: req.params.id,
    })
    return ApiResponse.success(res, out,
      out.status === 'ended'
        ? `Series ended. ${out.upcomingKept} already-booked lesson(s) remain — cancel them individually if they should not go ahead.`
        : `Series ${out.status}.`)
  } catch (e) { next(e) }
}

module.exports = {
  listAllocations, createAllocation, removeAllocation,
  listTeachers, ensureRoom, rotateRoom, listStudents,
  calendar, listSeries, createSeries, regenerateSeries, setSeriesStatus,
}
