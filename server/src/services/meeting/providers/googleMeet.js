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

async function createRoom() {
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
