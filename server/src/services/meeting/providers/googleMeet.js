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

const { JWT } = require('google-auth-library')
const { config } = require('../../../config/env')

const name = 'google'
const SCOPE = 'https://www.googleapis.com/auth/meetings.space.created'
const ENDPOINT = 'https://meet.googleapis.com/v2/spaces'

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

// One client per process. Tokens are short-lived but google-auth-library refreshes them
// internally, so rebuilding this per call would only add latency.
let client = null
function authClient() {
  if (client) return client
  const sa = loadKey()
  const subject = config.meetings.google.impersonate
  if (!subject) {
    const e = new Error('MEET_PROVIDER=google needs GOOGLE_MEET_IMPERSONATE (the Workspace user that will own the rooms)')
    e.code = 'MEETING_PROVIDER_UNCONFIGURED'
    throw e
  }
  client = new JWT({
    email: sa.client_email,
    key: sa.private_key,
    scopes: [SCOPE],
    subject, // ← domain-wide delegation: act AS this Workspace user
  })
  return client
}

async function createRoom() {
  const auth = authClient()
  const { token } = await auth.getAccessToken()
  if (!token) {
    const e = new Error('Could not mint a Google access token — check the service-account key and that domain-wide delegation is authorized for scope ' + SCOPE)
    e.code = 'MEETING_PROVIDER_UNAUTHORIZED'
    throw e
  }

  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    // Only the access settings — Google assigns the code and URI itself.
    body: JSON.stringify({ config: { accessType: 'OPEN', entryPointAccess: 'ALL' } }),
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

  // Store space.name ("spaces/xxxx"), NOT meetingCode: Google warns a meetingCode
  // "shouldn't be stored long term as it can become dissociated from a meeting space and
  // it can be reused". space.name is the stable handle for later recording lookups.
  return { provider: name, joinUrl: space.meetingUri, providerRef: space.name || null }
}

// Lets a test or an admin screen prove the credentials work without creating a room.
function configured() {
  try { authClient(); return true } catch (_) { return false }
}

module.exports = { name, createRoom, configured }
