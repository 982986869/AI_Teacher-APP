'use strict'

// Admin management of live sessions — the real records the Student "Sessions" tab reads.
// Soft-delete + status workflow (scheduled → completed / cancelled / archived). Audited.

const db = require('../../config/database')
const ApiResponse = require('../../utils/ApiResponse')
const { AppError } = require('../../middleware/errorHandler')
const audit = require('../../services/admin/audit.service')
const meeting = require('../../services/meeting')

const STATUSES = ['scheduled', 'completed', 'cancelled', 'archived']
const COLS = `id::text AS id, title, subject, chapter, class_level AS "classLevel", board, teacher_name AS "teacherName",
  starts_at AS "startsAt", duration_min AS "durationMin", mode, meeting_link AS "meetingLink", recording_url AS "recordingUrl",
  meeting_provider AS "meetingProvider", meeting_provider_ref AS "meetingProviderRef",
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

// POST /api/admin/sessions
async function create(req, res, next) {
  try {
    const b = req.body || {}
    if (!b.title || !String(b.title).trim()) throw new AppError('A session title is required', 422)
    if (!b.startsAt) throw new AppError('A start date and time is required', 422)

    const mode = b.mode === 'offline' ? 'offline' : 'online'
    // An admin who pasted a link keeps it — explicit beats generated, always. Offline
    // sessions have a location, not a room, so they never get one.
    const given = b.meetingLink && String(b.meetingLink).trim()
    const room = given
      ? { link: String(b.meetingLink).trim(), provider: 'manual', ref: null }
      : mode === 'online'
        ? await roomFor({ title: String(b.title).trim(), startsAt: b.startsAt, durationMin: int(b.durationMin) || 60 })
        : { link: null, provider: null, ref: null }

    const rows = await db.$queryRawUnsafe(
      `INSERT INTO "sessions" (title, subject, chapter, class_level, board, teacher_name, starts_at, duration_min,
                               mode, meeting_link, recording_url, location, capacity, description, created_by, created_by_name,
                               meeting_provider, meeting_provider_ref)
       VALUES ($1,$2,$3,$4,$5,$6,$7::timestamptz,$8,$9,$10,$11,$12,$13,$14,$15::uuid,$16,$17,$18) RETURNING ${COLS}`,
      String(b.title).trim(), b.subject || '', b.chapter || '', int(b.classLevel), b.board || null, b.teacherName || '',
      b.startsAt, int(b.durationMin) || 60, mode, room.link,
      b.recordingUrl || null, b.location || null, int(b.capacity), b.description || '', req.admin.id, req.admin.name,
      room.provider, room.ref,
    )
    await audit.record(req, { module: 'sessions', action: 'create', targetType: 'session', targetId: rows[0].id, targetLabel: rows[0].title, after: rows[0] })
    return ApiResponse.created(res, { session: rows[0] })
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
      room = await meeting.createRoom({ title: cur.title, startsAt: cur.starts_at, durationMin: cur.duration_min })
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
    // degradedFrom goes INSIDE data, not in the message: the admin client returns only
    // `data` to its callers, so a warning placed in the message field would be silently
    // dropped — and this particular warning (the paid provider was unavailable, so this
    // room has no recording) is the one thing nobody should miss.
    return ApiResponse.success(res, {
      session: rows[0],
      provider: room.provider,
      degradedFrom: room.degradedFrom || null,
    }, 'New meeting link created')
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
    return ApiResponse.success(res, { session: rows[0] })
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
    return ApiResponse.success(res, { session: rows[0] }, `Session ${status}`)
  } catch (e) { next(e) }
}

// DELETE /api/admin/sessions/:id  (soft delete — history is preserved)
async function remove(req, res, next) {
  try {
    const cur = await loadOr404(req.params.id)
    await db.$executeRawUnsafe(`UPDATE "sessions" SET deleted_at = now() WHERE id = $1::uuid`, cur.id)
    await audit.record(req, { module: 'sessions', action: 'remove', targetType: 'session', targetId: cur.id, targetLabel: cur.title })
    return ApiResponse.success(res, { id: cur.id }, 'Removed')
  } catch (e) { next(e) }
}

module.exports = { list, get, create, update, transition, remove, regenerateLink, provider }
