'use strict'

// Google Meet via the Meet REST API v2 — the PAID path. Needs a Google Workspace domain
// (any paid tier) because the only way to create a room unattended is a service account
// with domain-wide delegation, and DWD is granted by a Workspace super admin.
//
// Google's auth guide is explicit: "For Meet REST API, you can only authenticate using
// user authentication." A service account acting as ITSELF is refused. DWD works because
// impersonating a user counts as user authentication — hence `subject` below, which is
// the one line that makes this whole provider legal.
//
// accessType: OPEN is load-bearing, not a nicety. Google defines it as "Anyone with the
// join information ... can join without knocking". Without it, students who are not on a
// calendar invite — which is most of ours, since many sign up by OTP with a non-Google
// address — would queue in a waiting room for the teacher to admit one by one. That is
// precisely the manual work this feature exists to remove.
//
// Rate limit to respect: spaces.create is in Google's "reduced write" tier at 100/min per
// project and 10/min per user per project, with no daily cap. We surface 429 as a
// retryable error so the caller (or the fallback provider) can decide, rather than
// swallowing it and leaving a class with no link.
//
// No new dependency: google-auth-library is already here for Google sign-in.

const { JWT, OAuth2Client } = require('google-auth-library')
const { config } = require('../../../config/env')

const name = 'google'
const SCOPE = 'https://www.googleapis.com/auth/meetings.space.created'
// Reading back a conference's recordings after the lesson. Separate scope, and it must
// be authorised for the service account alongside the one above or the recording job
// gets a 403 while room creation keeps working — a confusing half-broken state.
const SCOPE_READ = 'https://www.googleapis.com/auth/meetings.space.readonly'
const SCOPES = [SCOPE, SCOPE_READ]
// Adding the teacher to the space as a co-host. DELIBERATELY NOT in SCOPES above: a
// JWT asks for every scope at once and Google refuses the whole token if even one is
// missing from the domain-wide-delegation list. Bundling this would mean that the day
// this ships, every room stops being created until a super admin updates the Admin
// console. Kept separate, an unauthorised scope costs the co-host and nothing else.
const SCOPE_SETTINGS = 'https://www.googleapis.com/auth/meetings.space.settings'
const ENDPOINT = 'https://meet.googleapis.com/v2/spaces'
const API = 'https://meet.googleapis.com/v2/'

// The service-account JSON, accepted either as base64 (easiest to put in an env var
// without newline mangling) or as raw JSON.
function loadKey() {
  const raw = config.meetings.google.key
  if (!raw) {
    const e = new Error('MEET_PROVIDER=google needs GOOGLE_MEET_SA_KEY (base64 or raw service-account JSON)')
    e.code = 'MEETING_PROVIDER_UNCONFIGURED'
    throw e
  }
  let text = raw
  if (!raw.trim().startsWith('{')) {
    try { text = Buffer.from(raw, 'base64').toString('utf8') } catch (_) { /* fall through */ }
  }
  let sa
  try { sa = JSON.parse(text) } catch (_) {
    const e = new Error('GOOGLE_MEET_SA_KEY is not valid JSON (nor base64 of valid JSON)')
    e.code = 'MEETING_PROVIDER_UNCONFIGURED'
    throw e
  }
  if (!sa.client_email || !sa.private_key) {
    const e = new Error('GOOGLE_MEET_SA_KEY is missing client_email or private_key')
    e.code = 'MEETING_PROVIDER_UNCONFIGURED'
    throw e
  }
  return sa
}

// TWO WAYS TO BE A USER
//
// The Meet REST API accepts only USER authentication — never a service account acting
// as itself. There are two ways to satisfy that, and this supports both:
//
//   1. an OAuth refresh token belonging to a licensed Workspace user. Minted once by a
//      human, on a laptop, with scripts/google-meet-token.js. Nothing to configure in
//      the Admin console.
//   2. a service account with DOMAIN-WIDE DELEGATION impersonating that user. Needs a
//      super-admin to authorise the scopes in admin.google.com, and is the right answer
//      when the rooms should not depend on one person's consent.
//
// The refresh token is tried first because it is the one a small team can set up in
// five minutes. Both produce a token for the same Workspace user, so Meet cannot tell
// them apart — and the rooms, the recordings and the Drive they land in are identical.
let client = null
let authMode = null

function authClient() {
  if (client) return client
  const g = config.meetings.google
  const oauth = config.meetings.gcal   // the same Google account; reuse its credentials

  // 1. OAuth refresh token — only if it was granted the Meet scopes. We cannot tell
  //    from here which scopes a token carries, so an explicit opt-in avoids silently
  //    trying a Calendar-only token and reporting a confusing 403.
  if (String(process.env.GOOGLE_MEET_USE_OAUTH || '').trim() === '1') {
    const missing = ['clientId', 'clientSecret', 'refreshToken'].filter((k) => !oauth[k])
    if (missing.length) {
      const e = new Error('GOOGLE_MEET_USE_OAUTH=1 needs the GOOGLE_CALENDAR_* client and refresh token, granted the Meet scopes')
      e.code = 'MEETING_PROVIDER_UNCONFIGURED'
      throw e
    }
    client = new OAuth2Client(oauth.clientId, oauth.clientSecret)
    client.setCredentials({ refresh_token: oauth.refreshToken })
    authMode = 'oauth'
    return client
  }

  // 2. Service account + domain-wide delegation.
  const sa = loadKey()
  const subject = g.impersonate
  if (!subject) {
    const e = new Error('MEET_PROVIDER=google needs GOOGLE_MEET_IMPERSONATE (the Workspace user that will own the rooms)')
    e.code = 'MEETING_PROVIDER_UNCONFIGURED'
    throw e
  }
  client = new JWT({
    email: sa.client_email,
    key: sa.private_key,
    scopes: SCOPES,
    subject, // ← domain-wide delegation: act AS this Workspace user
  })
  authMode = 'service-account'
  return client
}

// A second credential, holding ONLY the settings scope, for the co-host call. Same
// identity, same impersonated user — just asked for separately, for the reason given at
// SCOPE_SETTINGS. In OAuth mode the scopes live in the refresh token and cannot be
// re-asked for here, so the same client is reused and a missing scope shows up as a 403
// on the member call, which is handled.
let settings = null
function settingsClient() {
  if (settings) return settings
  const base = authClient()
  if (authMode === 'oauth') { settings = base; return settings }
  const sa = loadKey()
  settings = new JWT({
    email: sa.client_email,
    key: sa.private_key,
    scopes: [SCOPE_SETTINGS],
    subject: config.meetings.google.impersonate,
  })
  return settings
}

// Make the teacher a CO-HOST of the space.
//
// WHY A GUEST IS NOT ENOUGH, AND THIS IS
// Every space is created by the one licensed Workspace account, because that is the
// account whose licence records the class and whose Drive the file lands in — there is
// exactly one such link and it cannot be one a teacher made. But that account is this
// server. It never joins. And Google's rule is that auto-recording "won't start until
// the host or co-host joins the meeting": a space configured to record, with nobody in
// it who can trigger it, records nothing and says nothing. The teacher is the only
// human reliably in the room, so the teacher has to be the one who counts as a host.
//
// COHOST is the right role rather than making them an organiser: a co-host can run the
// meeting but, in Google's words, "cannot configure auto artifacts or alter moderation
// settings" — so a teacher cannot turn the recording off, by accident or otherwise.
//
// Never fatal. A class with a room and no co-host is a class that happens and may not
// be recorded; a booking that failed is a class that does not happen. But it is logged
// loudly, because "the recording is missing" must not be the way we find out.
async function addCoHost(spaceName, email, label) {
  if (!spaceName || !email) return { ok: false, skipped: true }
  try {
    const { token } = await settingsClient().getAccessToken()
    const res = await fetch(API + spaceName + '/members', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, role: 'COHOST' }),
    })
    if (res.ok) return { ok: true, email }
    const body = (await res.text()).slice(0, 300)
    console.warn(
      '[meeting] could not add ' + (label || email) + ' as co-host of ' + spaceName +
      ' (' + res.status + '): ' + body +
      ' — the room works, but with no host or co-host in it Google will NOT auto-record this class.' +
      (res.status === 403
        ? ' A 403 here usually means the service account is not authorised for ' + SCOPE_SETTINGS +
          ' in the Admin console, or this address is outside the Workspace domain.'
        : ''))
    return { ok: false, status: res.status }
  } catch (e) {
    console.warn('[meeting] co-host call failed for ' + spaceName + ': ' + (e.message || e) +
      ' — the class will not auto-record.')
    return { ok: false, error: e.message || String(e) }
  }
}

async function createRoom({ guests } = {}) {
  const auth = authClient()
  const { token } = await auth.getAccessToken()
  if (!token) {
    const e = new Error('Could not mint a Google access token — check the credential (' + (authMode || 'unknown') + ') and that it carries the scopes ' + SCOPES.join(' '))
    e.code = 'MEETING_PROVIDER_UNAUTHORIZED'
    throw e
  }

  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    // Google assigns the code and URI itself; we set only the policy.
    //
    // autoRecordingGeneration starts the recording without anyone pressing anything —
    // which is the only way an unattended lesson gets recorded, since the teacher may
    // not think to, and a child certainly will not.
    //
    // It is NOT unconditional. Google defines it as recording "when a user with
    // recording privileges joins", so it fires only if someone in the room holds a
    // Workspace licence that permits recording. A teacher joining as an unlicensed
    // guest produces a space that is configured to record and never does — silently.
    // Whoever buys the licences needs to know that; see docs/recording.md.
    body: JSON.stringify({
      config: {
        accessType: 'OPEN',
        entryPointAccess: 'ALL',
        artifactConfig: { recordingConfig: { autoRecordingGeneration: 'ON' } },
      },
    }),
  })

  const body = await res.text()
  if (!res.ok) {
    const e = new Error('Google Meet spaces.create failed (' + res.status + '): ' + body.slice(0, 400))
    // 429 = over the 10/min-per-user or 100/min-per-project quota. 403 is usually DWD not
    // authorized for the scope, or the impersonated user lacking a Meet licence.
    e.code = res.status === 429 ? 'MEETING_PROVIDER_RATE_LIMITED'
      : res.status === 403 ? 'MEETING_PROVIDER_UNAUTHORIZED'
        : 'MEETING_PROVIDER_FAILED'
    e.retryable = res.status === 429 || res.status >= 500
    e.status = res.status
    throw e
  }

  let space
  try { space = JSON.parse(body) } catch (_) {
    const e = new Error('Google Meet returned a non-JSON response')
    e.code = 'MEETING_PROVIDER_FAILED'
    throw e
  }
  if (!space.meetingUri) {
    const e = new Error('Google Meet created a space but returned no meetingUri')
    e.code = 'MEETING_PROVIDER_FAILED'
    throw e
  }

  // The space exists and the link is good from here on, so nothing below may throw.
  const teacher = (Array.isArray(guests) ? guests : []).find((g) => g && g.role === 'teacher' && g.email)
  const coHost = teacher ? await addCoHost(space.name, teacher.email, teacher.name) : null
  if (!teacher) {
    console.warn('[meeting] space ' + space.name + ' has no teacher address, so no co-host. ' +
      'Auto-recording needs a host or co-host in the room; this class will not record.')
  }

  // Students are deliberately NOT members. The space is accessType OPEN, so they walk
  // in without knocking anyway, and a co-host can mute, remove and end — not powers to
  // hand a ten-year-old over their own teacher.

  // Store space.name ("spaces/xxxx"), NOT meetingCode: Google warns a meetingCode
  // "shouldn't be stored long term as it can become dissociated from a meeting space and
  // it can be reused". space.name is the stable handle for later recording lookups.
  return {
    provider: name,
    joinUrl: space.meetingUri,
    providerRef: space.name || null,
    coHost: coHost && coHost.ok ? teacher.email : null,
  }
}

// Lets a test or an admin screen prove the credentials work without creating a room.
function configured() {
  try { authClient(); return true } catch (_) { return false }
}

module.exports = { name, createRoom, configured }
