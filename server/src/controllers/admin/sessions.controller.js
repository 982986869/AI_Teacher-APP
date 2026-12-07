'use strict'

// Admin management of live sessions — the real records the Student "Sessions" tab reads.
// Soft-delete + status workflow (scheduled → completed / cancelled / archived). Audited.

const db = require('../../config/database')
const ApiResponse = require('../../utils/ApiResponse')
const { AppError } = require('../../middleware/errorHandler')
const audit = require('../../services/admin/audit.service')
const meeting = require('../../services/meeting')
const allocation = require('../../services/allocation.service')
const notify = require('../../services/sessionNotify.service')
const pairRoom = require('../../services/pairRoom.service')
const calendarInvite = require('../../services/calendarInvite.service')

const STATUSES = ['scheduled', 'completed', 'cancelled', 'archived']
const COLS = `id::text AS id, title, subject, chapter, class_level AS "classLevel", board, teacher_name AS "teacherName",
  starts_at AS "startsAt", duration_min AS "durationMin", mode, meeting_link AS "meetingLink", recording_url AS "recordingUrl",
  meeting_provider AS "meetingProvider", meeting_provider_ref AS "meetingProviderRef",
  teacher_id::text AS "teacherId", student_id::text AS "studentId", audience,
  location, capacity, description, status, created_by_name AS "createdByName", created_at AS "createdAt", updated_at AS "updatedAt"`

const int = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? null : parseInt(v, 10))

async function loadOr404(id) {
  const r = await db.$queryRawUnsafe(`SELECT * FROM "sessions" WHERE id = $1::uuid AND deleted_at IS NULL LIMIT 1`, id)
  if (!r[0]) throw new AppError('Session not found', 404)
  return r[0]
}

// GET /api/admin/sessions
async function list(req, res, next) {
  try {
    const { status, subject } = req.query
    const cls = int(req.query.class)
    const conds = ['deleted_at IS NULL']
    const p = []; const bind = (v) => { p.push(v); return `$${p.length}` }
    if (status && STATUSES.includes(status)) conds.push(`status = ${bind(status)}`)
    if (subject) conds.push(`subject ILIKE ${bind(`%${subject}%`)}`)
    if (cls != null) conds.push(`class_level = ${bind(cls)}`)
    const rows = await db.$queryRawUnsafe(`SELECT ${COLS} FROM "sessions" WHERE ${conds.join(' AND ')} ORDER BY starts_at ASC`, ...p)
    return ApiResponse.success(res, { rows })
  } catch (e) { next(e) }
}

// GET /api/admin/sessions/:id
async function get(req, res, next) {
  try {
    await loadOr404(req.params.id)
    const r = await db.$queryRawUnsafe(`SELECT ${COLS} FROM "sessions" WHERE id = $1::uuid`, req.params.id)
    return ApiResponse.success(res, { session: r[0] })
  } catch (e) { next(e) }
}

// Mint a room for an online session that wasn't given one. Returns the three provider
// fields, or nulls — never throws, because a provider being down must not stop a class
// from being SCHEDULED. The link can be filled in later (regenerateLink below); a
// timetable with no link is recoverable, a timetable that refused to save is not.
async function roomFor(meta) {
  try {
    const room = await meeting.createRoom(meta)
    return { link: room.joinUrl, provider: room.provider, ref: room.providerRef || null }
  } catch (e) {
    console.warn('[sessions] could not auto-create a meeting room: ' + (e.code || '') + ' ' + e.message)
    return { link: null, provider: null, ref: null }
  }
}

// Resolve the two people on a 1:1 class.
//
// The student is named explicitly — by id or by email, whichever the caller has. The
// teacher usually is NOT: the pairing already says who teaches this student this
// subject, and re-picking a teacher on every booking is how a weekly class quietly
// drifts to a different person. An explicit teacher still wins, for the cover lesson
// when the usual one is away.
//
// Returns null when no student was given at all, which is a legacy class-wide session
// and still perfectly legal.
async function pairFor(b) {
  const named = b.studentId || b.studentEmail
  if (!named) return null

  const student = await allocation.resolveUser({ id: b.studentId, email: b.studentEmail }, 'student')
  const subject = String(b.subject || '').trim()

  if (b.teacherId || b.teacherEmail) {
    const teacher = await allocation.resolveUser({ id: b.teacherId, email: b.teacherEmail }, 'teacher')
    return { student, teacher, subject, source: 'explicit' }
  }

  if (!subject) {
    throw new AppError('A subject is required so the right teacher can be found for this student', 422)
  }
  const teacher = await allocation.teacherFor(student.id, subject)
  if (!teacher) {
    // Named precisely, because "no teacher" is almost always a missing allocation
    // rather than a missing person, and the fix is on a different screen.
    throw new AppError(
      `No teacher is allocated to ${student.email} for ${subject}. Add the allocation first, or name a teacher on this booking.`, 422)
  }
  return { student, teacher, subject, source: 'allocation' }
}

// POST /api/admin/sessions
async function create(req, res, next) {
  try {
    const b = req.body || {}
    if (!b.title || !String(b.title).trim()) throw new AppError('A session title is required', 422)
    if (!b.startsAt) throw new AppError('A start date and time is required', 422)

    const mode = b.mode === 'offline' ? 'offline' : 'online'
    // Resolved first: if the pairing is wrong there is no point minting a room.
    const pair = await pairFor(b)
    // An admin who pasted a link keeps it — explicit beats generated, always. Offline
    // sessions have a location, not a room, so they never get one.
    const given = b.meetingLink && String(b.meetingLink).trim()
    let room
    if (given) {
      // An admin who pasted a link keeps it — explicit beats generated, always.
      room = { link: String(b.meetingLink).trim(), provider: 'manual', ref: null }
    } else if (mode !== 'online') {
      // An offline lesson has a location, not a room.
      room = { link: null, provider: null, ref: null }
    } else if (pair) {
      // The PAIR's permanent room: the same link every time these two meet, and a
      // different one for every other pair. Learnable because it never changes, private
      // because only two people are ever in it.
      //
      // The link is still copied onto the session row, so the row records where this
      // particular lesson happened even after the pair's room is later rotated.
      try {
        const r = await pairRoom.getOrCreate({
          teacherId: pair.teacher.id, studentId: pair.student.id, subject: pair.subject,
          title: `${pair.subject} — ${pair.teacher.name} & ${pair.student.name}`,
          startsAt: b.startsAt, durationMin: int(b.durationMin) || 60,
        })
        room = { link: r.link, provider: r.provider, ref: r.ref }
      } catch (e) {
        console.warn('[sessions] could not get the pair room: ' + (e.code || '') + ' ' + e.message)
        room = { link: null, provider: null, ref: null }
      }
    } else {
      // Legacy class-wide session: a fresh room per class, since there is no pair to
      // own a permanent one.
      room = await roomFor({ title: String(b.title).trim(), startsAt: b.startsAt, durationMin: int(b.durationMin) || 60 })
    }

    // A 1:1 booking takes its class level and teacher name from the people on it, so
    // an operator cannot type a class that disagrees with the student's own record.
    const classLevel = pair ? int(pair.student.class_level) : int(b.classLevel)
    const teacherName = pair ? pair.teacher.name : (b.teacherName || '')

    let rows
    try {
      rows = await db.$queryRawUnsafe(
        `INSERT INTO "sessions" (title, subject, chapter, class_level, board, teacher_name, starts_at, duration_min,
                                 mode, meeting_link, recording_url, location, capacity, description, created_by, created_by_name,
                                 meeting_provider, meeting_provider_ref, teacher_id, student_id, audience)
         VALUES ($1,$2,$3,$4,$5,$6,$7::timestamptz,$8,$9,$10,$11,$12,$13,$14,$15::uuid,$16,$17,$18,$19::uuid,$20::uuid,$21)
         RETURNING ${COLS}`,
        String(b.title).trim(), b.subject || '', b.chapter || '', classLevel, b.board || null, teacherName,
        b.startsAt, int(b.durationMin) || 60, mode, room.link,
        b.recordingUrl || null, b.location || null, int(b.capacity), b.description || '', req.admin.id, req.admin.name,
        room.provider, room.ref,
        pair ? pair.teacher.id : null, pair ? pair.student.id : null, pair ? 'one_to_one' : 'class',
      )
    } catch (e) {
      // The database refuses to put one person in two places at once. Translate that
      // into something an operator can act on, rather than a constraint name.
      const m = String(e.message || '')
      if (/sessions_teacher_no_overlap/.test(m)) {
        throw new AppError(`${teacherName} already has a class overlapping that time`, 409)
      }
      if (/sessions_student_no_overlap/.test(m)) {
        throw new AppError(`${pair ? pair.student.name : 'That student'} already has a class overlapping that time`, 409)
      }
      throw e
    }

    await audit.record(req, { module: 'sessions', action: 'create', targetType: 'session', targetId: rows[0].id, targetLabel: rows[0].title, after: rows[0] })

    // Queue the invite and the 10-minute reminder for BOTH people, separately
    // addressed. Deliberately after the audit and outside the insert: a queue that is
    // briefly unavailable must not undo a booking that already happened.
    let mail = null
    let calendar = null
    if (pair) {
      try { mail = await notify.onBooked(rows[0].id) }
      catch (e) { console.warn('[sessions] booked but could not queue mail: ' + e.message) }

      // The calendar entry is a separate, optional nicety: it puts the lesson in
      // everyone's own calendar. If Google is unconfigured or down the lesson is still
      // booked and everyone is still emailed, because the queue above does not depend
      // on this at all.
      if (calendarInvite.configured()) {
        try { calendar = await calendarInvite.sync(rows[0].id) }
        catch (e) { console.warn('[sessions] no calendar entry: ' + (e.code || '') + ' ' + e.message) }
      }
    }

    return ApiResponse.created(res, { session: rows[0], mail, calendar })
  } catch (e) { next(e) }
}

// POST /api/admin/sessions/:id/meeting-link
// Mint a fresh room for an existing session. Two uses: filling in a session whose
// provider was down when it was created, and replacing a leaked link. Unlike create()
// this DOES surface the provider's error, because the operator asked for a link and
// pressed a button — silence would look like success.
async function regenerateLink(req, res, next) {
  try {
    const cur = await loadOr404(req.params.id)
    if (cur.mode === 'offline') throw new AppError('An offline session has a location, not a meeting room', 422)

    let room
    try {
      room = await meeting.createRoom({
        title: cur.title, startsAt: cur.starts_at, durationMin: cur.duration_min,
        guests: await pairRoom.teacherGuest(cur.teacher_id),
      })
    } catch (e) {
      // The provider's own message is the useful part (bad key, 429, DWD not authorized),
      // so pass it through instead of a generic failure.
      throw new AppError(e.message || 'Could not create a meeting room', e.code === 'MEETING_PROVIDER_RATE_LIMITED' ? 429 : 502)
    }

    const rows = await db.$queryRawUnsafe(
      `UPDATE "sessions" SET meeting_link = $2, meeting_provider = $3, meeting_provider_ref = $4, updated_at = now()
        WHERE id = $1::uuid RETURNING ${COLS}`,
      cur.id, room.joinUrl, room.provider, room.providerRef || null,
    )
    await audit.record(req, {
      module: 'sessions', action: 'meeting-link.regenerate', targetType: 'session', targetId: cur.id, targetLabel: cur.title,
      before: { meetingLink: cur.meeting_link, meetingProvider: cur.meeting_provider },
      after: { meetingLink: room.joinUrl, meetingProvider: room.provider },
    })

    // THE LESSON MAY NEVER HAVE BEEN ANNOUNCED.
    //
    // create() deliberately does not fail a booking when the provider is down — a class
    // with no link is recoverable, a class that refused to save is not. But onBooked
    // declines to queue anything without a link, so that lesson had no invite and no
    // reminder, and pressing this button did not fix it. The booking existed and nobody
    // was ever told.
    //
    // Now it is. onBooked is idempotent — the partial unique index means a lesson that
    // WAS announced does not get a second invite — so this is safe whether the link is
    // being filled in for the first time or merely replaced.
    let mail = null
    if (rows[0].studentId) {
      try { mail = await notify.onBooked(cur.id) }
      catch (e) { console.warn('[sessions] new link but could not queue mail: ' + e.message) }

      // Same reasoning for the calendar entry: a lesson that had no link when it was
      // booked has no event either, and sync() creates or updates as needed.
      if (calendarInvite.configured()) {
        try { await calendarInvite.sync(cur.id) }
        catch (e) { console.warn('[sessions] new link but no calendar entry: ' + e.message) }
      }
    }
    // degradedFrom goes INSIDE data, not in the message: the admin client returns only
    // `data` to its callers, so a warning placed in the message field would be silently
    // dropped — and this particular warning (the paid provider was unavailable, so this
    // room has no recording) is the one thing nobody should miss.
    return ApiResponse.success(res, {
      session: rows[0],
      provider: room.provider,
      degradedFrom: room.degradedFrom || null,
      mail,
    }, mail && mail.ok ? 'New meeting link created, and everyone has been emailed' : 'New meeting link created')
  } catch (e) { next(e) }
}

// GET /api/admin/sessions/meeting-provider
// Lets the admin screen say which system will mint the next link BEFORE anyone creates a
// session, rather than leaving an operator to infer it from the URL afterwards.
async function provider(req, res, next) {
  try {
    return ApiResponse.success(res, { provider: meeting.activeProvider(), known: meeting.PROVIDER_NAMES })
  } catch (e) { next(e) }
}

// PATCH /api/admin/sessions/:id  (also used for reschedule — just send startsAt)
async function update(req, res, next) {
  try {
    const cur = await loadOr404(req.params.id)
    const map = { title: 'title', subject: 'subject', chapter: 'chapter', board: 'board', teacherName: 'teacher_name', mode: 'mode', meetingLink: 'meeting_link', recordingUrl: 'recording_url', location: 'location', description: 'description' }
    const sets = []; const p = []; const bind = (v) => { p.push(v); return `$${p.length}` }
    for (const [k, col] of Object.entries(map)) if (req.body[k] !== undefined) sets.push(`${col} = ${bind(req.body[k])}`)
    if (req.body.classLevel !== undefined) sets.push(`class_level = ${bind(int(req.body.classLevel))}`)
    if (req.body.durationMin !== undefined) sets.push(`duration_min = ${bind(int(req.body.durationMin) || 60)}`)
    if (req.body.capacity !== undefined) sets.push(`capacity = ${bind(int(req.body.capacity))}`)
    if (req.body.startsAt !== undefined) sets.push(`starts_at = ${bind(req.body.startsAt)}::timestamptz`)
    if (req.body.title !== undefined && !String(req.body.title).trim()) throw new AppError('Title cannot be empty', 422)
    // A hand-edited link is no longer the provider's room, so stop claiming it is —
    // otherwise a later job could try to look this up in Google and find nothing.
    if (req.body.meetingLink !== undefined) {
      sets.push(`meeting_provider = ${bind(String(req.body.meetingLink || '').trim() ? 'manual' : null)}`)
      sets.push('meeting_provider_ref = NULL')
    }
    if (!sets.length) throw new AppError('Nothing to update', 400)
    sets.push('updated_at = now()')
    const rows = await db.$queryRawUnsafe(`UPDATE "sessions" SET ${sets.join(', ')} WHERE id = ${bind(req.params.id)}::uuid RETURNING ${COLS}`, ...p)
    await audit.record(req, { module: 'sessions', action: 'update', targetType: 'session', targetId: cur.id, targetLabel: cur.title, after: rows[0] })

    // A moved class is the one edit the two people MUST be told about, and the one
    // that makes the pending reminder wrong. Withdraw it and queue a fresh pair.
    //
    // Compared as instants, not strings: '2026-11-28T10:05:00Z' and
    // '2026-11-28T15:35:00+05:30' are the same moment and must not count as a move.
    let mail = null
    const moved = req.body.startsAt !== undefined &&
      new Date(req.body.startsAt).getTime() !== new Date(cur.starts_at).getTime()
    let calendar = null
    if (moved) {
      // The lesson's move history (session_reschedules), shared with moves teachers make
      // from their app — so the teacher's calendar can say a lesson was moved, and by whom.
      try {
        await db.$executeRawUnsafe(
          `INSERT INTO session_reschedules (session_id, moved_by, moved_by_name, moved_by_role, from_starts_at, to_starts_at, reason)
           VALUES ($1::uuid, $2::uuid, $3, 'admin', $4, $5::timestamptz, $6)`,
          cur.id, (req.admin && req.admin.id) || null, (req.admin && req.admin.name) || null, cur.starts_at, req.body.startsAt,
          typeof req.body.moveReason === 'string' ? req.body.moveReason.trim().slice(0, 300) : '')
      } catch (e) { console.warn('[sessions] moved but could not record the move: ' + e.message) }
    }
    if (moved && rows[0].studentId) {
      try { mail = await notify.onRescheduled(cur.id, cur.starts_at) }
      catch (e) { console.warn('[sessions] rescheduled but could not queue mail: ' + e.message) }

      // PATCHes the existing entry rather than adding a second one, so the lesson moves
      // in the calendar everyone already has.
      if (calendarInvite.configured()) {
        try { calendar = await calendarInvite.sync(cur.id) }
        catch (e) { console.warn('[sessions] could not move the calendar entry: ' + e.message) }
      }
    }

    return ApiResponse.success(res, { session: rows[0], mail, calendar })
  } catch (e) { next(e) }
}

// POST /api/admin/sessions/:id/status  { status }
async function transition(req, res, next) {
  try {
    const cur = await loadOr404(req.params.id)
    const status = String(req.body.status || '')
    if (!STATUSES.includes(status)) throw new AppError(`status must be one of ${STATUSES.join(', ')}`, 422)
    const rows = await db.$queryRawUnsafe(`UPDATE "sessions" SET status = $2, updated_at = now() WHERE id = $1::uuid RETURNING ${COLS}`, cur.id, status)
    await audit.record(req, { module: 'sessions', action: `status.${status}`, targetType: 'session', targetId: cur.id, targetLabel: cur.title, before: { status: cur.status }, after: { status } })

    // Cancelling withdraws whatever was still waiting to go. A reminder for a class
    // that is not happening is worse than no mail at all — it sends someone to an
    // empty room. 'completed' and 'archived' are left alone: by then the mail has
    // already served its purpose.
    let mail = null
    if (status === 'cancelled' && rows[0].studentId) {
      try { mail = await notify.onCancelled(cur.id) }
      catch (e) { console.warn('[sessions] cancelled but could not queue mail: ' + e.message) }

      // A cancelled lesson left in a calendar looks perfectly real on the day.
      if (calendarInvite.configured()) {
        try { await calendarInvite.cancel(cur.id) }
        catch (e) { console.warn('[sessions] could not remove the calendar entry: ' + e.message) }
      }
    }

    return ApiResponse.success(res, { session: rows[0], mail }, `Session ${status}`)
  } catch (e) { next(e) }
}

// DELETE /api/admin/sessions/:id  (soft delete — history is preserved)
async function remove(req, res, next) {
  try {
    const cur = await loadOr404(req.params.id)
    await db.$executeRawUnsafe(`UPDATE "sessions" SET deleted_at = now() WHERE id = $1::uuid`, cur.id)
    // ON DELETE CASCADE does not fire on a soft delete, so the queue would happily go
    // on reminding people about a class that is no longer on anyone's screen.
    await notify.withdrawPending(cur.id, ['invite', 'reminder', 'rescheduled', 'cancelled'])

    // Google knows nothing about our soft delete. Without this the calendar entry
    // outlives the lesson and sits in the student's, the teacher's and the parents'
    // calendars looking entirely real — and on the day, somebody turns up.
    //
    // Deliberately BEFORE the audit record and tolerant of failure: the lesson is
    // already gone from our side, and a Google outage must not make it come back.
    if (calendarInvite.configured()) {
      try { await calendarInvite.cancel(cur.id) }
      catch (e) { console.warn('[sessions] deleted but the calendar entry remains: ' + e.message) }
    }
    await audit.record(req, { module: 'sessions', action: 'remove', targetType: 'session', targetId: cur.id, targetLabel: cur.title })
    return ApiResponse.success(res, { id: cur.id }, 'Removed')
  } catch (e) { next(e) }
}

module.exports = { list, get, create, update, transition, remove, regenerateLink, provider }
