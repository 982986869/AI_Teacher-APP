'use strict'

// The calendar entry for one lesson.
//
// DELIBERATELY SEPARATE FROM ROOM MINTING
// A room and an invite were the same object while each lesson got its own Meet link.
// They are not the same object any more:
//
//   the ROOM   belongs to the teacher–student PAIR and never changes.
//   the INVITE belongs to one LESSON, has that lesson's date, and is sent to the
//              student, the teacher and the parents.
//
// One room, many invites. So this service creates a plain calendar event and puts the
// pair's existing link in it — it never asks Google for a conference, which would mint
// a second room and defeat the point of a permanent one.
//
// WHAT THIS ADDS OVER THE EMAIL QUEUE
// The lesson appears in everyone's own calendar. That is all. It is NOT a replacement
// for sessionNotify: Google's `reminders` field is documented as "reminders for the
// authenticated user", i.e. the organiser, and there is no documented way to set an
// attendee's reminder time. So Google reliably delivers the INVITATION and unreliably
// delivers the REMINDER — which is why our own queue still sends both.

const { OAuth2Client } = require('google-auth-library')
const { config } = require('../config/env')
const db = require('../config/database')

const API = 'https://www.googleapis.com/calendar/v3'

let client = null
function authClient() {
  const g = config.meetings.gcal
  const missing = ['clientId', 'clientSecret', 'refreshToken'].filter((k) => !g[k])
  if (missing.length) {
    const e = new Error('Calendar invites need ' +
      missing.map((k) => 'GOOGLE_CALENDAR_' + k.replace(/[A-Z]/g, (c) => '_' + c).toUpperCase()).join(', '))
    e.code = 'CALENDAR_UNCONFIGURED'
    throw e
  }
  if (!client) {
    client = new OAuth2Client(g.clientId, g.clientSecret)
    client.setCredentials({ refresh_token: g.refreshToken })
  }
  return client
}

function configured() {
  try { authClient(); return true } catch (_) { return false }
}

async function call(path, { method = 'GET', query = {}, body } = {}) {
  const { token } = await authClient().getAccessToken()
  const qs = new URLSearchParams(query).toString()
  const res = await fetch(API + path + (qs ? '?' + qs : ''), {
    method,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  if (!res.ok) {
    const e = new Error('Google Calendar ' + method + ' ' + path + ' failed (' + res.status + '): ' + text.slice(0, 300))
    e.code = res.status === 401 ? 'CALENDAR_UNAUTHORIZED' : 'CALENDAR_FAILED'
    e.status = res.status
    throw e
  }
  try { return JSON.parse(text) } catch (_) { return {} }
}

// Everyone who should see this lesson in their calendar: the two people in it, plus
// every linked parent. The same list the email queue writes to, for the same reason —
// a parent who is paying for the lesson should be able to see it.
async function guestsFor(sessionId) {
  const rows = await db.$queryRawUnsafe(
    `SELECT s.id::text AS id, s.title, s.subject, s.starts_at, s.ends_at, s.duration_min,
            s.meeting_link, s.timezone, s.status, s.calendar_event_id,
            st.id::text AS student_id, st.name AS student_name, st.email AS student_email,
            te.name AS teacher_name, te.email AS teacher_email
       FROM "sessions" s
       LEFT JOIN "users" st ON st.id = s.student_id
       LEFT JOIN "users" te ON te.id = s.teacher_id
      WHERE s.id = $1::uuid AND s.deleted_at IS NULL LIMIT 1`, sessionId)
  const s = rows[0]
  if (!s) return null

  const emails = []
  if (s.student_email) emails.push(s.student_email)
  if (s.teacher_email) emails.push(s.teacher_email)
  if (s.student_id) {
    const parents = await db.$queryRawUnsafe(
      `SELECT u.email FROM "parent_children" pc JOIN "users" u ON u.id = pc."parentId"
        WHERE pc."childId" = $1::uuid AND u.deleted_at IS NULL AND u.email IS NOT NULL`, s.student_id)
    for (const p of parents) if (!emails.includes(p.email)) emails.push(p.email)
  }
  return { session: s, emails }
}

function eventBody(s, emails) {
  const start = new Date(s.starts_at)
  const end = s.ends_at ? new Date(s.ends_at)
    : new Date(start.getTime() + (s.duration_min || 60) * 60000)
  const tz = s.timezone || config.meetings.gcal.timezone || 'Asia/Kolkata'

  return {
    summary: s.title || `${s.subject || 'Lesson'} with ${s.teacher_name || 'your teacher'}`,
    // The link goes in `location` as well as the description: calendar apps surface
    // location as a tappable row, which is where a person actually looks on the day.
    location: s.meeting_link || undefined,
    description: [
      s.meeting_link ? `Join: ${s.meeting_link}` : null,
      s.subject ? `Subject: ${s.subject}` : null,
      s.teacher_name ? `Teacher: ${s.teacher_name}` : null,
      s.student_name ? `Student: ${s.student_name}` : null,
      '',
      'This is a 1:1 Ailernova lesson. The link above is the same every time these two meet.',
    ].filter((x) => x !== null).join('\n'),
    start: { dateTime: start.toISOString(), timeZone: tz },
    end: { dateTime: end.toISOString(), timeZone: tz },
    attendees: emails.map((email) => ({ email })),
    // Only the organiser's copy obeys this — see the note at the top. It is set anyway
    // because it costs nothing and helps whoever runs the Ailernova calendar.
    reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 10 }] },
    // No conferenceData: the room already exists and belongs to the pair. Asking Google
    // for one here would mint a second, competing link.
  }
}

// Create or update this lesson's calendar entry. Idempotent: a session that already has
// an event id is PATCHed, so rescheduling moves the entry people already have rather
// than leaving a stale one behind and adding a second.
async function sync(sessionId) {
  const found = await guestsFor(sessionId)
  if (!found) return { ok: false, reason: 'session not found' }
  const { session: s, emails } = found
  if (!emails.length) return { ok: false, reason: 'nobody to invite' }

  const calendarId = config.meetings.gcal.calendarId || 'primary'
  const body = eventBody(s, emails)
  // sendUpdates=all is what actually emails the guests. Without it the event is created
  // silently and nobody is told, which looks identical to success from here.
  const query = { sendUpdates: 'all' }

  let ev
  if (s.calendar_event_id) {
    ev = await call(`/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(s.calendar_event_id)}`,
      { method: 'PATCH', query, body })
  } else {
    ev = await call(`/calendars/${encodeURIComponent(calendarId)}/events`, { method: 'POST', query, body })
  }

  await db.$executeRawUnsafe(
    `UPDATE "sessions" SET calendar_event_id = $2, calendar_synced_at = now() WHERE id = $1::uuid`,
    sessionId, ev.id || null)

  return { ok: true, eventId: ev.id, invited: emails, updated: !!s.calendar_event_id }
}

// Remove the entry when a lesson is cancelled, telling the guests as it goes. Without
// this a cancelled lesson sits in everyone's calendar looking perfectly real.
async function cancel(sessionId) {
  const rows = await db.$queryRawUnsafe(
    `SELECT calendar_event_id FROM "sessions" WHERE id = $1::uuid LIMIT 1`, sessionId)
  const id = rows[0] && rows[0].calendar_event_id
  if (!id) return { ok: true, skipped: 'no calendar entry' }

  const calendarId = config.meetings.gcal.calendarId || 'primary'
  try {
    await call(`/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(id)}`,
      { method: 'DELETE', query: { sendUpdates: 'all' } })
  } catch (e) {
    // Already gone is a success, not a failure: the desired state is "not in anyone's
    // calendar", and a 404 or 410 means we are there.
    if (e.status !== 404 && e.status !== 410) throw e
  }
  await db.$executeRawUnsafe(
    `UPDATE "sessions" SET calendar_event_id = NULL, calendar_synced_at = now() WHERE id = $1::uuid`, sessionId)
  return { ok: true, removed: id }
}

module.exports = { sync, cancel, configured, guestsFor }
