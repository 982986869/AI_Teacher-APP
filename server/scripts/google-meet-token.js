'use strict'

// Gets a refresh token for the Google MEET REST API, once, so that Ailernova can create
// permanent meeting spaces and read back their recordings.
//
// WHY THIS AND NOT A SERVICE ACCOUNT
// The Meet API accepts only user authentication. A service account with domain-wide
// delegation satisfies that, but needs a super-admin to authorise scopes in the Admin
// console. A refresh token belonging to a licensed Workspace user is user auth too, and
// a person can mint it in five minutes with no admin involvement.
//
// THE ACCOUNT MATTERS. Recordings are written to the MEETING ORGANISER's Drive, and
// auto-recording only fires when someone with recording privileges joins. Sign in as a
// user who HOLDS A WORKSPACE LICENCE, or you will get rooms that never record.
//
//   node scripts/google-meet-token.js
//
// It starts a tiny local server on 5055, opens Google's consent screen, catches the
// redirect, trades the code for a refresh token and prints the three .env lines.
//
// WHY A REFRESH TOKEN AND NOT A SERVICE ACCOUNT
// The Meet REST API accepts only user authentication, which unattended means a service
// account with domain-wide delegation, which means a PAID Workspace domain. The
// Calendar API reached through a stored refresh token has no such requirement, so this
// runs on an ordinary @gmail.com account.
//
// BEFORE RUNNING — in console.cloud.google.com, once:
//
//   1. Create a project (or pick one).
//   2. APIs & Services -> Library -> enable "Google Meet API" AND "Google Calendar API".
//   3. APIs & Services -> OAuth consent screen -> User type: PERSONAL.
//      This is the step that matters. A Personal project limits sign-in to the single
//      account that created it, is "not subject to the OAuth user cap or 7-day test
//      user token expiration", and does "not require OAuth app verification".
//      On a Testing project the refresh token below DIES EVERY 7 DAYS and lessons
//      silently stop getting links. Personal is a ONE-WAY choice — such a project can
//      never become External or Internal later.
//   4. Credentials -> Create credentials -> OAuth client ID -> Web application.
//      Authorised redirect URI, exactly:  http://localhost:5055/oauth2callback
//   5. Copy the client ID and secret, then run this script.

const http = require('http')
const crypto = require('crypto')
const { OAuth2Client } = require('google-auth-library')

// 5055, not a port of its own: this is the redirect URI already registered on the
// OAuth client. A second port would mean a second trip to the Cloud Console to
// register it, for no benefit — the two scripts never run at the same time.
const PORT = 5055
const REDIRECT = `http://localhost:${PORT}/oauth2callback`

// calendar.events is enough to create, move and delete lesson entries. Deliberately NOT
// the full `calendar` scope: this should not be able to delete the person's calendars.
const SCOPES = [
  // Create the permanent room for a pair.
  'https://www.googleapis.com/auth/meetings.space.created',
  // Read back the conference and its recording after the lesson.
  'https://www.googleapis.com/auth/meetings.space.readonly',
  // Lessons still appear as calendar events alongside the Meet space.
  'https://www.googleapis.com/auth/calendar.events',
  // Make the teacher a co-host. Auto-recording only starts once a host or co-host joins,
  // and the owning account never does, so without this rooms record nothing.
  'https://www.googleapis.com/auth/meetings.space.settings',
  // Share each recording with the class's teacher. Meet writes the file, not this app,
  // so drive.file cannot see it and full drive is the only scope that can share it.
  // That makes this token able to read the whole Drive of the account: keep it secret.
  'https://www.googleapis.com/auth/drive',
]

const [, , argId, argSecret] = process.argv
const CLIENT_ID = argId || process.env.GOOGLE_CALENDAR_CLIENT_ID
const CLIENT_SECRET = argSecret || process.env.GOOGLE_CALENDAR_CLIENT_SECRET

if (!CLIENT_ID || !CLIENT_SECRET) {
  console.error('\nUsage: node scripts/google-meet-token.js <client-id> <client-secret>')
  console.error('   or set GOOGLE_CALENDAR_CLIENT_ID and GOOGLE_CALENDAR_CLIENT_SECRET first.\n')
  process.exit(1)
}

const client = new OAuth2Client(CLIENT_ID, CLIENT_SECRET, REDIRECT)

// state ties the redirect back to this run, so a stray request to the port cannot feed
// us somebody else's code.
const state = crypto.randomBytes(16).toString('hex')

const url = client.generateAuthUrl({
  // offline is what makes Google issue a REFRESH token rather than only an access
  // token; prompt=consent forces it to be re-issued even if this account has approved
  // the app before, which is the usual reason this script appears to "work" but prints
  // no refresh token.
  access_type: 'offline',
  prompt: 'consent',
  scope: SCOPES,
  state,
})

const page = (title, body) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title>` +
  `<body style="font:16px/1.6 system-ui,sans-serif;max-width:40em;margin:4em auto;padding:0 1em">` +
  `<h2>${title}</h2>${body}</body>`

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, `http://localhost:${PORT}`)
  if (u.pathname !== '/oauth2callback') { res.writeHead(404).end(); return }

  const send = (code, html) => { res.writeHead(code, { 'Content-Type': 'text/html' }); res.end(html) }

  if (u.searchParams.get('state') !== state) {
    send(400, page('Wrong state', '<p>That redirect did not come from this run. Start the script again.</p>'))
    return
  }
  const err = u.searchParams.get('error')
  if (err) {
    send(400, page('Refused', `<p>Google said: <code>${err}</code></p>`))
    console.error('\nGoogle refused: ' + err + '\n')
    server.close(); process.exit(1)
  }

  try {
    const { tokens } = await client.getToken(u.searchParams.get('code'))
    if (!tokens.refresh_token) {
      send(200, page('No refresh token', '<p>Google returned an access token but no refresh token. ' +
        'Remove Ailernova at <a href="https://myaccount.google.com/permissions">myaccount.google.com/permissions</a> and run this again.</p>'))
      console.error('\nNo refresh_token returned. This happens when the account has already granted')
      console.error('access: revoke it at https://myaccount.google.com/permissions and re-run.\n')
      server.close(); process.exit(1)
    }

    send(200, page('Done', '<p>Ailernova can now create calendar invites. You can close this tab — the token is in your terminal.</p>'))

    console.log('\n' + '-'.repeat(72))
    console.log('Paste these into server/.env (and set them on the EC2 server too):')
    console.log('-'.repeat(72))
    console.log(`GOOGLE_CALENDAR_CLIENT_ID=${CLIENT_ID}`)
    console.log(`GOOGLE_CALENDAR_CLIENT_SECRET=${CLIENT_SECRET}`)
    console.log(`GOOGLE_CALENDAR_REFRESH_TOKEN=${tokens.refresh_token}`)
    console.log(`GOOGLE_MEET_USE_OAUTH=1`)
    console.log(`GOOGLE_CALENDAR_ID=primary`)
    console.log(`GOOGLE_CALENDAR_TZ=Asia/Kolkata`)
    console.log('-'.repeat(72))
    console.log('This token carries the MEET scopes, so set the provider to google:')
    console.log('MEET_PROVIDER=google')
    console.log('-'.repeat(72))
    console.log('This refresh token is a credential. It does not expire on a PERSONAL')
    console.log('project, and it is not in git — keep it out of screenshots and chat.\n')

    server.close(); process.exit(0)
  } catch (e) {
    send(500, page('Failed', `<p><code>${String(e.message).slice(0, 300)}</code></p>`))
    console.error('\nToken exchange failed: ' + e.message + '\n')
    server.close(); process.exit(1)
  }
})

server.listen(PORT, () => {
  console.log('\nOpen this in the browser signed in as the Ailernova Google account:\n')
  console.log('  ' + url + '\n')
  console.log(`Waiting for the redirect on ${REDIRECT} …`)
  console.log('(If the consent screen warns the app is unverified, that is expected for a')
  console.log(' Personal project — continue.)\n')
})
