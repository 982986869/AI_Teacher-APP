'use strict'

// The ONE function a controller calls to get a meeting room. Which system actually mints
// it is a deploy-time setting (MEET_PROVIDER), never a code path — so moving from the
// free Jitsi rooms to paid Google Meet is an .env change plus a restart. No edit in here,
// no migration, and sessions already scheduled keep the links they were given, because a
// room that exists does not stop existing when we change who mints the next one.
//
// Every provider returns the same three fields, so sessions.meeting_link is filled
// identically whoever produced it:
//
//     { provider, joinUrl, providerRef }
//
// providerRef is the minting system's own id for the room (a Jitsi room name, a Meet
// "spaces/xxx"). It is what lets us later ask Google for the recording of a given class.

const { config } = require('../../config/env')

const PROVIDERS = {
  static: require('./providers/static'),
  jitsi: require('./providers/jitsi'),
  google: require('./providers/googleMeet'),
  // Creates a real calendar event and takes the Meet link Google attaches to it. Unlike
  // `google` above it needs NO paid Workspace — a stored refresh token on an ordinary
  // account is enough — and Google sends the reminder mail itself.
  gcal: require('./providers/googleCalendar'),
}

const NAMES = Object.keys(PROVIDERS)

function resolve(key) {
  const k = String(key || '').trim().toLowerCase()
  return Object.prototype.hasOwnProperty.call(PROVIDERS, k) ? PROVIDERS[k] : null
}

// Which provider is live right now — for the admin screen, so an operator can see what
// will happen BEFORE creating a session rather than inferring it from the link afterwards.
function activeProvider() {
  const key = String(config.meetings.provider || 'static').toLowerCase()
  return { key, known: !!resolve(key), fallback: String(config.meetings.fallback || '').toLowerCase() || null }
}

// `meta` is passed through to the provider:
//
//   { sessionId, title, startsAt, durationMin, guests }
//
// `guests` is [{ email, name, role }] — the people in the class, with role 'teacher' or
// 'student'. Jitsi and static ignore it (a random room name has no guest list). The two
// Google providers do not, and for the same reason: the room is owned by one account
// that never joins, so Google treats everyone who turns up as an outsider. `gcal` puts
// them on the calendar invite so they are not made to knock; `google` makes the teacher
// a co-host, which is additionally what lets auto-recording start at all.
//
// An empty or absent guest list is never an error — it means a room anyone with the link
// can use, which is what the free providers give you anyway.
async function createRoom(meta = {}) {
  const primaryKey = String(config.meetings.provider || 'static').toLowerCase()
  const primary = resolve(primaryKey)
  if (!primary) {
    const e = new Error('MEET_PROVIDER="' + primaryKey + '" is not a known provider. Use one of: ' + NAMES.join(', '))
    e.code = 'MEETING_PROVIDER_UNKNOWN'
    throw e
  }

  try {
    return await primary.createRoom(meta)
  } catch (err) {
    const fb = resolve(config.meetings.fallback)
    // No fallback configured, or it is the same provider that just failed → surface the
    // real error. Failing loudly beats a class with a silently wrong link.
    if (!fb || fb.name === primary.name) throw err

    // Deliberately loud: a fallback means the paid provider is broken or throttled, and
    // the degraded room has no recording. We would rather the class happen and the log
    // shout than the class not happen at all — but nobody should discover this from a
    // parent complaining that a recording is missing.
    console.warn(
      '[meeting] provider "' + primary.name + '" failed (' + (err.code || err.message) +
      ') — falling back to "' + fb.name + '". Rooms created now will NOT be recorded.'
    )
    const room = await fb.createRoom(meta)
    return Object.assign({}, room, { degradedFrom: primary.name })
  }
}

module.exports = { createRoom, activeProvider, PROVIDER_NAMES: NAMES }
