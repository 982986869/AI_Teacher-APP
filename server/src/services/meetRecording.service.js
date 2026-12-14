'use strict'

// Finding a lesson's recording after it has happened, and putting it on the session.
//
// HOW A RECORDING REACHES US
// Meet writes it to the MEETING ORGANISER's Drive — which, because every space is
// created by the impersonated Workspace account, is that one account's Drive. The Meet
// API then exposes it as an artifact of a "conference record", which is one actual
// gathering inside a space.
//
//   space (permanent, belongs to the pair)
//     └── conferenceRecord   one lesson that actually took place
//           └── recording    the mp4, with a Drive file id and an exportUri
//
// That hierarchy is why this is keyed on the SPACE and then filtered by TIME. A pair's
// room is permanent, so every lesson that pair ever has shares one space id — matching
// on the room alone would hand one parent another child's lesson. The migration note in
// teacher_permanent_room.sql says exactly this; here is where it is honoured.
//
// WHAT CAN GO WRONG, HONESTLY
//   - the space was configured to auto-record but nobody in the room held a recording
//     licence, so no artifact exists. Indistinguishable from "not processed yet" except
//     by waiting, which is why unmatched lessons are left alone rather than marked.
//   - Google processes recordings after the meeting ends; asking too early finds
//     nothing. Run this well after the lesson, not at its end.

const db = require('../config/database')
const { config } = require('../config/env')
const { JWT, OAuth2Client } = require('google-auth-library')

const API = 'https://meet.googleapis.com/v2'

// Reading conference records and their artifacts. The service account needs this
// authorised for domain-wide delegation alongside meetings.space.created.
const SCOPES = [
  'https://www.googleapis.com/auth/meetings.space.created',
  'https://www.googleapis.com/auth/meetings.space.readonly',
]

// A recording is only worth storing once Google has finished writing it. ENDED means
// recording stopped but the Drive file is not there yet; FILE_GENERATED is the one
// with a playable file. (This used to wait for ENDED, so it never matched a finished
// recording: the 7 Dec class sat FILE_GENERATED and unattached.)
const DONE = 'FILE_GENERATED'

function keyFromEnv() {
  const raw = (config.meetings.google && config.meetings.google.key) || ''
  if (!raw) {
    const e = new Error('GOOGLE_MEET_SA_KEY is not set — recordings need the service account, not the OAuth client')
    e.code = 'RECORDING_UNCONFIGURED'
    throw e
  }
  const text = raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8')
  return JSON.parse(text)
}

// Same two credentials the room provider accepts, for the same reason: the Meet API
// wants a USER, and an OAuth refresh token from a licensed Workspace user is one.
//
// It must be the SAME user either way. Meet only returns conference records for
// meetings that user organised, and every space is created by whoever this is — so a
// token from a different account finds nothing and reports it as "no conference took
// place", which is true from its point of view and useless from ours.
let client = null
async function token() {
  if (!client) {
    if (String(process.env.GOOGLE_MEET_USE_OAUTH || '').trim() === '1') {
      const g = config.meetings.gcal
      const missing = ['clientId', 'clientSecret', 'refreshToken'].filter((k) => !g[k])
      if (missing.length) {
        const e = new Error('GOOGLE_MEET_USE_OAUTH=1 needs the GOOGLE_CALENDAR_* client and a refresh token carrying meetings.space.readonly')
        e.code = 'RECORDING_UNCONFIGURED'
        throw e
      }
      client = new OAuth2Client(g.clientId, g.clientSecret)
      client.setCredentials({ refresh_token: g.refreshToken })
    } else {
      const key = keyFromEnv()
      const subject = (config.meetings.google && config.meetings.google.impersonate) || ''
      if (!subject) {
        const e = new Error('GOOGLE_MEET_IMPERSONATE is not set — recordings belong to the organiser, so we must act as them')
        e.code = 'RECORDING_UNCONFIGURED'
        throw e
      }
      client = new JWT({ email: key.client_email, key: key.private_key, scopes: SCOPES, subject })
    }
  }
  const { token: t } = await client.getAccessToken()
  return t
}

async function call(path, query = {}) {
  const qs = new URLSearchParams(query).toString()
  const res = await fetch(API + path + (qs ? '?' + qs : ''), {
    headers: { Authorization: 'Bearer ' + (await token()) },
  })
  const text = await res.text()
  if (!res.ok) {
    const e = new Error('Meet ' + path + ' failed (' + res.status + '): ' + text.slice(0, 300))
    e.code = res.status === 403 ? 'RECORDING_UNAUTHORIZED' : 'RECORDING_FAILED'
    e.status = res.status
    throw e
  }
  try { return JSON.parse(text) } catch (_) { return {} }
}

// Conferences that happened in this space within a window. The window is what separates
// one lesson from the next in a permanent room.
async function conferencesIn(spaceName, fromIso, toIso) {
  const out = await call('/conferenceRecords', {
    filter: `space.name="${spaceName}" start_time>="${fromIso}" start_time<="${toIso}"`,
  })
  return out.conferenceRecords || []
}

async function recordingsOf(conferenceName) {
  const out = await call('/' + conferenceName + '/recordings')
  return out.recordings || []
}

// Attach the recording to one lesson, if one can be found for it.
//
// Returns why it did nothing when it does nothing — "no recording" and "not processed
// yet" and "no licence in the room" look identical from outside, and an operator asking
// why a parent cannot see a lesson deserves better than silence.
async function attachToSession(sessionId) {
  const rows = await db.$queryRawUnsafe(
    `SELECT id::text AS id, starts_at, ends_at, duration_min, meeting_provider_ref AS space,
            recording_url, status
       FROM "sessions" WHERE id = $1::uuid AND deleted_at IS NULL LIMIT 1`, sessionId)
  const s = rows[0]
  if (!s) return { ok: false, reason: 'session not found' }
  if (s.recording_url) return { ok: true, reason: 'already has a recording', skipped: true }
  if (!s.space || !String(s.space).startsWith('spaces/')) {
    return { ok: false, reason: 'this lesson has no Meet space — it predates the google provider' }
  }

  // Generous either side: a teacher who starts five minutes early still belongs to this
  // lesson, and a lesson that overruns is still this lesson.
  const start = new Date(s.starts_at)
  const end = s.ends_at ? new Date(s.ends_at) : new Date(start.getTime() + (s.duration_min || 60) * 60000)
  const from = new Date(start.getTime() - 20 * 60000).toISOString()
  const to = new Date(end.getTime() + 60 * 60000).toISOString()

  const conferences = await conferencesIn(s.space, from, to)
  if (!conferences.length) {
    return { ok: false, reason: 'no conference took place in that window — either nobody joined, or Google has not published it yet' }
  }

  for (const c of conferences) {
    const recs = await recordingsOf(c.name)
    const done = recs.find((r) => r.state === DONE && (r.driveDestination || r.exportUri))
    if (!done) continue

    const url = (done.driveDestination && done.driveDestination.exportUri) || done.exportUri || null
    const fileId = (done.driveDestination && done.driveDestination.file) || null
    if (!url) continue

    await db.$executeRawUnsafe(
      `UPDATE "sessions" SET recording_url = $2, updated_at = now() WHERE id = $1::uuid`, s.id, url)
    return { ok: true, sessionId: s.id, recordingUrl: url, driveFileId: fileId, conference: c.name }
  }

  // A conference happened but produced no finished recording. The likeliest cause is the
  // one that costs money: autoRecordingGeneration only fires when a user WITH RECORDING
  // PRIVILEGES joins, so an unlicensed teacher yields a space that was asked to record
  // and never did.
  return {
    ok: false,
    reason: 'the lesson happened but has no finished recording — either Google is still processing it, or nobody in the room held a Workspace licence that permits recording',
  }
}

// Every lesson that has ended recently and has no recording yet. This is what a job
// calls; it deliberately looks back over a window rather than only at the last hour,
// because processing is not instant and a missed run must not lose a recording.
async function backfill({ hoursBack = 48, limit = 50 } = {}) {
  const rows = await db.$queryRawUnsafe(
    `SELECT id::text AS id FROM "sessions"
      WHERE deleted_at IS NULL
        AND recording_url IS NULL
        AND meeting_provider = 'google'
        AND ends_at IS NOT NULL
        AND ends_at < now() - interval '10 minutes'
        AND ends_at > now() - make_interval(hours => $1::int)
      ORDER BY ends_at DESC
      LIMIT $2`, hoursBack, limit)

  const out = { checked: rows.length, attached: 0, pending: 0, failed: 0, details: [] }
  for (const r of rows) {
    try {
      const res = await attachToSession(r.id)
      if (res.ok && res.recordingUrl) out.attached += 1
      else if (res.ok) out.pending += 1
      else { out.pending += 1; out.details.push({ id: r.id, reason: res.reason }) }
    } catch (e) {
      out.failed += 1
      out.details.push({ id: r.id, error: e.code || e.message })
      // A 403 means the delegation is wrong for every row, not just this one — stop
      // rather than making fifty identical failing calls.
      if (e.code === 'RECORDING_UNAUTHORIZED' || e.code === 'RECORDING_UNCONFIGURED') break
    }
  }
  return out
}

function configured() {
  if (String(process.env.GOOGLE_MEET_USE_OAUTH || '').trim() === '1') {
    const g = config.meetings.gcal
    return !!(g.clientId && g.clientSecret && g.refreshToken)
  }
  try { keyFromEnv(); return !!(config.meetings.google && config.meetings.google.impersonate) }
  catch (_) { return false }
}

// STU-024: students play a recording through our API, not Drive. The file stays
// private in the organiser's Drive; the server fetches it with the Meet token and
// passes Range requests through, so the player can seek.
// ponytail: video bytes go through EC2; copy to S3 if traffic grows.
// The OAuth token (GOOGLE_MEET_USE_OAUTH=1, what production uses) carries the drive
// scope; the service-account path does not ask for it, so streaming there 403s.
const driveFileId = (url) => {
  const m = /drive\.google\.com\/file\/d\/([A-Za-z0-9_-]+)/.exec(url || '')
  return m ? m[1] : null
}

async function streamDrive(fileId, req, res) {
  const headers = { Authorization: 'Bearer ' + (await token()) }
  if (req.headers.range) headers.Range = req.headers.range
  const up = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`, { headers })
  if (!up.ok) {
    const status = up.status === 416 ? 416 : up.status === 404 ? 404 : 502
    res.status(status).type('text/plain').send('This recording is not available right now.')
    return
  }
  res.status(up.status)
  for (const h of ['content-type', 'content-length', 'content-range', 'last-modified', 'etag']) {
    const v = up.headers.get(h)
    if (v) res.setHeader(h, v)
  }
  res.setHeader('Accept-Ranges', 'bytes')
  res.setHeader('Cache-Control', 'private, max-age=3600')
  const body = require('stream').Readable.fromWeb(up.body)
  res.on('close', () => body.destroy()) // player seeked or closed: stop pulling from Drive
  body.pipe(res)
}

module.exports = { attachToSession, backfill, configured, SCOPES, driveFileId, streamDrive }
