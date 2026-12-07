'use strict'

// Google Calendar as the room provider: create a calendar event, let Google attach the
// Meet conference, hand back its link.
//
// WHY THIS AND NOT THE MEET REST API
// The Meet REST API accepts only user authentication, which unattended means a service
// account with domain-wide delegation, which means a PAID Google Workspace domain. The
// Calendar API reached through a stored refresh token has no such requirement, so this
// runs on an ordinary free @gmail.com account.
//
// The piece that makes that safe is Google Cloud's "Personal" user type: such a project
// "limit[s] authorization requests exclusively to the single Google Account that created
// the application" and is explicitly "not subject to the OAuth user cap or 7-day test
// user token expiration" and does "not require OAuth app verification". A Testing-mode
// project would expire this refresh token every 7 days and silently stop minting rooms.
//
// Two further things come free with an event that do NOT come with a bare Meet space:
//   1. Google sends the reminder mail itself (reminders.overrides below), so the
//      10-minutes-before mail needs no cron of ours.
//   2. The class appears in a real calendar a human can look at.
//
// No new dependency: google-auth-library is already here for Google sign-in.

const crypto = require('crypto')
const { OAuth2Client } = require('google-auth-library')
const { config } = require('../../../config/env')

const name = 'gcal'
const API = 'https://www.googleapis.com/calendar/v3'

// Google may answer the insert before the conference exists; the guide says the status
// "changes to success after the conference information is populated". These bound the
// wait rather than leaving a session linkless because we gave up on the first read.
const POLL_TRIES = 3
const POLL_DELAY_MS = 700

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let client = null
function authClient() {
  if (client) return client
  const g = config.meetings.gcal
  const missing = ['clientId', 'clientSecret', 'refreshToken'].filter((k) => !g[k])
  if (missing.length) {
    const e = new Error(
      'MEET_PROVIDER=gcal needs ' +
      missing.map((k) => 'GOOGLE_CALENDAR_' + k.replace(/[A-Z]/g, (c) => '_' + c).toUpperCase()).join(', '))
    e.code = 'MEETING_PROVIDER_UNCONFIGURED'
    throw e
  }
  client = new OAuth2Client(g.clientId, g.clientSecret)
  // The refresh token is the whole credential: google-auth-library trades it for a fresh
  // access token on demand and caches that, so this is set once per process.
  client.setCredentials({ refresh_token: g.refreshToken })
  return client
}

async function token() {
  try {
    const { token: t } = await authClient().getAccessToken()
    if (!t) throw new Error('empty token')
    return t
  } catch (err) {
    // "Not set up yet" is not an auth failure, and the admin screen shows them
    // differently — so let the config error through with its own code rather than
    // relabelling it as a rejected credential.
    if (err && err.code === 'MEETING_PROVIDER_UNCONFIGURED') throw err
    // invalid_grant is the one failure worth naming precisely: it means the refresh token
    // is dead (revoked, or the project is still in Testing mode and 7 days have passed),
    // and no amount of retrying will fix it.
    const msg = String((err && err.message) || err)
    const e = new Error(
      /invalid_grant/i.test(msg)
        ? 'Google refused the refresh token (invalid_grant). It was revoked, or the Cloud project is in Testing mode where tokens expire after 7 days — set the project to Personal user type and re-authorise.'
        : 'Could not get a Google access token: ' + msg)
    e.code = 'MEETING_PROVIDER_UNAUTHORIZED'
    throw e
  }
}

async function call(path, { method = 'GET', query = {}, body } = {}) {
  const qs = new URLSearchParams(query).toString()
  const res = await fetch(API + path + (qs ? '?' + qs : ''), {
    method,
    headers: { Authorization: 'Bearer ' + (await token()), 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  if (!res.ok) {
    const e = new Error('Google Calendar ' + method + ' ' + path + ' failed (' + res.status + '): ' + text.slice(0, 400))
    // 429 is "slow down". 403 is NOT: Google returns it for an insufficient scope or a
    // disabled API, and calling that rate-limiting sends an operator off to wait for a
    // quota that was never the problem. Only treat 403 as a quota issue when Google
    // says so in the body.
    const quota403 = res.status === 403 && /rateLimitExceeded|quotaExceeded|userRateLimit/i.test(text)
    e.code = res.status === 429 || quota403 ? 'MEETING_PROVIDER_RATE_LIMITED'
      : res.status === 401 || res.status === 403 ? 'MEETING_PROVIDER_UNAUTHORIZED'
        : 'MEETING_PROVIDER_FAILED'
    e.retryable = res.status === 429 || quota403 || res.status >= 500
    e.status = res.status
    throw e
  }
  try { return JSON.parse(text) } catch (_) { return {} }
}

// hangoutLink is the convenient field; entryPoints is the documented one. Read both,
// because an event created with a non-Meet conference type has entry points and no
// hangoutLink, and we would rather hand back a working link than insist on one field.
function meetLink(ev) {
  if (ev && ev.hangoutLink) return ev.hangoutLink
  const eps = (ev && ev.conferenceData && ev.conferenceData.entryPoints) || []
  const video = eps.find((p) => p && p.entryPointType === 'video' && p.uri)
  return video ? video.uri : null
}

// The event's guest list, from the people the caller says are in the class.
//
// WHY THERE IS A GUEST LIST AT ALL
// The link is always created by this one account and never by the teacher, because a
// Workspace records the meeting for the account that owns it — one account, one
// auto-recording link. The teacher therefore joins a room they do not own, and Google
// makes a participant who is NOT on the event's guest list ask to be let in. The host
// that could let them in is this server. Nobody is there to click it. So being on the
// guest list is the difference between a teacher walking into their class and a teacher
// knocking at a door with nobody behind it.
//
// An address we do not have is normal, not an error: email is optional on a user, and
// young students often have none. They simply are not on the list.
function attendeesFor(guests) {
  if (config.meetings.gcal.inviteGuests === false) return []
  const seen = new Set()
  const out = []
  for (const g of Array.isArray(guests) ? guests : []) {
    const email = String((g && g.email) || '').trim()
    if (!email) continue
    const key = email.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ email, displayName: (g && g.name) || undefined })
  }
  return out
}

function pending(ev) {
  const st = ev && ev.conferenceData && ev.conferenceData.createRequest &&
             ev.conferenceData.createRequest.status
  return !!st && st.statusCode === 'pending'
}

async function createRoom({ title, startsAt, durationMin, sessionId, guests } = {}) {
  const g = config.meetings.gcal
  const calendarId = g.calendarId || 'primary'

  const start = startsAt ? new Date(startsAt) : new Date()
  if (Number.isNaN(start.getTime())) {
    const e = new Error('googleCalendar needs a valid startsAt')
    e.code = 'MEETING_PROVIDER_FAILED'
    throw e
  }
  const mins = Number(durationMin) > 0 ? Number(durationMin) : 60
  const end = new Date(start.getTime() + mins * 60000)

  const body = {
    summary: title || 'Ailernova class',
    description: sessionId ? 'Ailernova session ' + sessionId : undefined,
    start: { dateTime: start.toISOString(), timeZone: g.timezone || 'Asia/Kolkata' },
    end: { dateTime: end.toISOString(), timeZone: g.timezone || 'Asia/Kolkata' },
    // Google's own words: "always generate a unique conference for each event by using
    // the createRequest field". Reusing one would leak a class into another class.
    conferenceData: {
      createRequest: {
        requestId: crypto.randomUUID(),
        conferenceSolutionKey: { type: 'hangoutsMeet' },
      },
    },
    // This is what removes the reminder cron from the critical path: Google mails the
    // attendees itself. Our own session_notifications queue stays for in-app and push,
    // and as the fallback if we ever move off Calendar.
    reminders: {
      useDefault: false,
      overrides: [
        { method: 'email', minutes: g.reminderMin || 10 },
        { method: 'popup', minutes: g.reminderMin || 10 },
      ],
    },
  }

  const attendees = attendeesFor(guests)
  if (attendees.length) {
    body.attendees = attendees
    // The guest list IS the door policy of a two-person room, so it is not the guests'
    // to edit: a pair room with a third guest added to it is no longer a room for two
    // people. Google's defaults allow both, so both have to be said.
    body.guestsCanInviteOthers = false
    body.guestsCanModify = false
  }

  // Without conferenceDataVersion=1 the insert SUCCEEDS and silently creates no
  // conference — the documented pitfall, and the reason a link would come back null.
  //
  // sendUpdates=all is what actually delivers the invitation. Left at Google's default
  // the teacher is on the guest list and never hears about it, which is the one failure
  // mode nobody would think to check for.
  let ev = await call('/calendars/' + encodeURIComponent(calendarId) + '/events', {
    method: 'POST',
    query: { conferenceDataVersion: '1', sendUpdates: attendees.length ? 'all' : 'none' },
    body,
  })

  for (let i = 0; i < POLL_TRIES && !meetLink(ev) && pending(ev); i += 1) {
    await sleep(POLL_DELAY_MS)
    ev = await call('/calendars/' + encodeURIComponent(calendarId) + '/events/' + encodeURIComponent(ev.id), {
      query: { conferenceDataVersion: '1' },
    })
  }

  const link = meetLink(ev)
  if (!link) {
    // Most likely cause is an account whose calendar cannot create Meet conferences.
    // Say so, and say how to check, rather than returning a session with no room.
    const e = new Error(
      'Google created the event but attached no Meet link. Check that this calendar allows it: ' +
      'GET /calendars/' + calendarId + ' and look for "hangoutsMeet" in conferenceProperties.allowedConferenceSolutionTypes.')
    e.code = 'MEETING_PROVIDER_FAILED'
    throw e
  }

  // providerRef is the calendar event id, which is what lets a later job move or cancel
  // the real event when the class is rescheduled.
  return { provider: name, joinUrl: link, providerRef: ev.id || null, htmlLink: ev.htmlLink || null }
}

// Does this account's calendar actually offer Meet? Runtime-checkable, and Google
// documents no other way to know, so the admin screen can ask instead of guessing.
async function canCreateMeet() {
  const calendarId = (config.meetings.gcal.calendarId) || 'primary'
  try {
    const cal = await call('/calendars/' + encodeURIComponent(calendarId))
    const types = (cal && cal.conferenceProperties && cal.conferenceProperties.allowedConferenceSolutionTypes) || []
    return { calendarId, allowed: types, ok: types.includes('hangoutsMeet') }
  } catch (e) {
    // Reading calendar METADATA needs calendar.readonly; this token holds only
    // calendar.events, which is all that creating a lesson actually requires. Widening
    // the scope just to run a pre-flight check would be the tail wagging the dog.
    //
    // So an unanswerable check reports itself as unanswerable — never as a failure. The
    // honest test of whether Meet works is creating a room, and createRoom already says
    // precisely what to do if Google attaches no link.
    if (e.code === 'MEETING_PROVIDER_UNAUTHORIZED') {
      return { calendarId, allowed: null, ok: null, unknown: true,
        reason: 'needs the calendar.readonly scope to check; room creation does not need it' }
    }
    throw e
  }
}

function configured() {
  try { authClient(); return true } catch (_) { return false }
}

module.exports = { name, createRoom, canCreateMeet, configured }
