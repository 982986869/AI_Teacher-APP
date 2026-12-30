'use strict'

const bcrypt = require('bcryptjs')
const jwt = require('jsonwebtoken')
const { validationResult } = require('express-validator')
const { OAuth2Client } = require('google-auth-library')
const { default: normalizeEmail } = require('validator/lib/normalizeEmail')
const db = require('../config/database')
const { config } = require('../config/env')
const { AppError } = require('../middleware/errorHandler')
const ApiResponse = require('../utils/ApiResponse')
const { deriveScope } = require('../services/personalization/scope')
const { setPassword } = require('../services/userSessions')
const { permissionsForUser } = require('../services/admin/permissions')
const { validateProfilePatch } = require('../services/personalization/validateProfile')
const { uploadImage, isConfigured: storageConfigured } = require('../services/storage')
const { GRACE_PERIOD_DAYS, purgeDueAt } = require('../services/accountDeletion')
const { sendMail } = require('../services/mailer')
const mailTemplates = require('../services/mailTemplates')

// Full personalization row (raw — these columns live outside the generated client).
async function fetchScopeUser(id) {
  const rows = await db.$queryRawUnsafe(
    // admin_role rides along because login/register hand this whole row back as `user`
    // and derive its `permissions` field from it — without the column here that field
    // would silently be [] for every admin/support account, no matter their real role.
    // is_active is the other half of that derivation (see permissionsForUser): a
    // deactivated account keeps its admin_role, so the role alone would still grant a
    // locked-out agent the Support tab on the app.
    // date_of_birth / parent_email / learning_prefs (prisma/sql/user_profile_fields.sql)
    // ride along so Edit Profile and Learning Preferences can prefill from `user` on
    // the very first render, without a second round trip of their own.
    // access_level is here because this row IS the `user` the app stores at sign-in,
    // and both deriveScope()s read it to decide whether to draw the paywall. Without
    // the column the value is undefined, which fails closed to 'free' — so a student
    // with full access signed in and saw every lesson locked for the whole session,
    // until a cold start replaced this row with /me's (which selects it, hence the
    // two disagreeing). Keep in step with the select in middleware/auth.js.
    `SELECT id, name, email, phone, grade, role::text AS role, admin_role, is_active, access_level,
            board, stream, language, school, account_type, linked_student_id, photo_url AS "photoUrl",
            to_char("date_of_birth", 'YYYY-MM-DD') AS "dateOfBirth",
            parent_email AS "parentEmail", learning_prefs AS "learningPrefs",
            ("passwordHash" IS NOT NULL) AS "hasPassword"
       FROM "users" WHERE id = $1::uuid LIMIT 1`,
    id,
  )
  return rows && rows[0]
}

// STU-021: whether a parent PIN is set — the hash itself never leaves the server.
// Separate, fail-soft query so a server deployed before parent_pin.sql still logs in;
// a wrong `false` only makes the app offer "set", which answers 409 and flips to verify.
async function withPinFlag(user) {
  if (!user) return user
  try {
    const rows = await db.$queryRawUnsafe(
      'SELECT parent_pin_hash IS NOT NULL AS "has" FROM "users" WHERE id = $1::uuid LIMIT 1', user.id,
    )
    user.hasParentPin = !!(rows[0] && rows[0].has)
  } catch (_) { user.hasParentPin = false }
  return user
}

async function readPinHash(userId) {
  const rows = await db.$queryRawUnsafe('SELECT parent_pin_hash FROM "users" WHERE id = $1::uuid LIMIT 1', userId)
  return rows[0] ? rows[0].parent_pin_hash : null
}

const PIN_RE = /^\d{4}$/

// POST /api/auth/parent-pin { pin, currentPin? } — set, or change (needs the current PIN).
async function setParentPin(req, res, next) {
  try {
    const { pin, currentPin } = req.body || {}
    if (!PIN_RE.test(String(pin || ''))) return ApiResponse.error(res, 'PIN must be exactly 4 digits', 422)
    const existing = await readPinHash(req.user.id)
    if (existing) {
      if (currentPin == null) return ApiResponse.error(res, 'A parent PIN is already set', 409)
      if (!(await bcrypt.compare(String(currentPin), existing))) return ApiResponse.error(res, 'Current PIN is incorrect', 401)
    }
    const hash = await bcrypt.hash(String(pin), 12)
    await db.$executeRawUnsafe('UPDATE "users" SET parent_pin_hash = $1 WHERE id = $2::uuid', hash, req.user.id)
    return ApiResponse.success(res, { hasParentPin: true }, 'Parent PIN saved')
  } catch (err) { next(err) }
}

// POST /api/auth/parent-pin/verify { pin } — rate limited in routes/auth.js.
async function verifyParentPin(req, res, next) {
  try {
    const pin = String((req.body && req.body.pin) || '')
    const existing = await readPinHash(req.user.id)
    if (!existing || !PIN_RE.test(pin) || !(await bcrypt.compare(pin, existing))) {
      return ApiResponse.error(res, 'Incorrect PIN', 401)
    }
    return ApiResponse.success(res, { ok: true })
  } catch (err) { next(err) }
}

// A student who never picks a profile photo still gets a real, distinct-looking
// avatar instead of a bare initial — a free deterministic avatar image, seeded by
// the user's own id. Fetched once and saved to our own uploads, so the app never
// depends on dicebear.com at runtime.
const defaultAvatarUrl = (userId) => `https://api.dicebear.com/9.x/adventurer/png?seed=${userId}`

// Backfill a missing photoUrl (new account, or an older account from before this
// feature existed) once, in place, so every response from here on already has one.
// If dicebear is unreachable the user simply has no photo yet; the next request retries.
async function ensurePhoto(user) {
  if (user && !user.photoUrl) {
    try {
      const res = await fetch(defaultAvatarUrl(user.id), { signal: AbortSignal.timeout(3000) })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const url = await uploadImage(Buffer.from(await res.arrayBuffer()), { contentType: 'image/png', folder: 'avatars' })
      await db.$executeRawUnsafe(`UPDATE "users" SET "photo_url" = $1 WHERE id = $2::uuid`, url, user.id)
      user.photoUrl = url
    } catch (e) {
      console.warn(`[auth] default avatar for ${user.id} failed: ${e.message}`)
    }
  }
  return user
}

// No client secret: this only ever verifies ID-token signatures against Google's
// public keys, which the library fetches and caches itself.
const googleClient = new OAuth2Client()

function signToken(userId) {
  return jwt.sign({ sub: userId }, config.auth.jwtSecret, {
    expiresIn: config.auth.jwtExpiresIn,
  })
}

// Fields returned on every user response — never expose passwordHash
const USER_SELECT = {
  id: true,
  name: true,
  email: true,
  phone: true,
  grade: true,
  provider: true,
  createdAt: true,
}

// is_deleted / deleted_at live outside the generated Prisma client (see schema.prisma),
// so they are read the raw way middleware/auth.js and deleteAccount already read them.
// Called only after the caller has proved they own the address, never before.
async function isSoftDeleted(userId) {
  const rows = await db.$queryRawUnsafe(
    'SELECT is_deleted FROM "users" WHERE id = $1::uuid LIMIT 1', userId,
  )
  return !!(rows && rows[0] && rows[0].is_deleted)
}

// One error, one code, three entry points (password, Google, register). The app
// branches on `code`, never on the wording — see AppError's note on why.
const deactivated = () => new AppError(
  `This account was deleted. You can restore it within ${GRACE_PERIOD_DAYS} days.`,
  403, 'ACCOUNT_DEACTIVATED',
)

// ─── Register ────────────────────────────────────────────────────────────────

async function register(req, res, next) {
  try {
    const errors = validationResult(req)
    if (!errors.isEmpty()) {
      return ApiResponse.error(res, errors.array()[0].msg, 422)
    }

    const { name, email, phone, password, grade } = req.body

    if (!email && !phone) {
      throw new AppError('Either email or phone number is required', 422)
    }

    // Duplicate check
    const orConditions = []
    if (email) orConditions.push({ email })
    if (phone) orConditions.push({ phone })

    const existing = await db.user.findFirst({ where: { OR: orConditions } })
    if (existing) {
      // A deleted account still holds its email, so the generic "already exists" would
      // strand the very person the grace period is for: told the address is taken, and
      // not told it is taken by their own deactivated account.
      if (await isSoftDeleted(existing.id)) throw deactivated()
      throw new AppError('An account with this email or phone already exists', 409)
    }

    const passwordHash = await bcrypt.hash(password, 12)

    const created = await db.user.create({
      data: {
        name,
        email: email || null,
        phone: phone || null,
        passwordHash,
        grade: grade || null,
        provider: 'EMAIL',
      },
      select: { id: true },
    })

    const user = await ensurePhoto(await fetchScopeUser(created.id))

    return ApiResponse.created(res, {
      token: signToken(user.id), user, scope: deriveScope(user),
      permissions: permissionsForUser(user),
    }, 'Account created')
  } catch (err) {
    next(err)
  }
}

// ─── Login ───────────────────────────────────────────────────────────────────

// Write a 'login' row to student_events — the same log the activity dashboard reads
// for note/solution/lesson views, so "when did they last sign in" and "what did they
// study" come from one place and sort together on one timeline.
//
// Best-effort by design: swallowed errors, never awaited. A failed analytics insert
// must not turn a valid sign-in into an error the student sees.
function recordLogin(userId, method) {
  db.$executeRaw`
    INSERT INTO student_events ("userId", type, detail)
    VALUES (${userId}::uuid, 'login', ${JSON.stringify({ method })}::jsonb)`
    .catch(() => {})
}

async function login(req, res, next) {
  try {
    const errors = validationResult(req)
    if (!errors.isEmpty()) {
      return ApiResponse.error(res, errors.array()[0].msg, 422)
    }

    const { email, password } = req.body

    // Fetch including passwordHash for comparison
    const user = await db.user.findUnique({
      where: { email },
      select: { ...USER_SELECT, passwordHash: true },
    })

    // Unified message prevents user enumeration
    const invalid = new AppError('Invalid email or password', 401)

    if (!user || !user.passwordHash) return next(invalid)

    const valid = await bcrypt.compare(password, user.passwordHash)
    if (!valid) return next(invalid)

    // A soft-deleted account is recognised, not hidden: the student is told it is
    // deactivated and offered the way back (POST /api/auth/reactivate/request).
    //
    // Deliberately AFTER the password check. Before it, anyone could feed in a list
    // of addresses and learn which ones have accounts here — which is exactly what
    // the unified `invalid` message above exists to prevent.
    if (await isSoftDeleted(user.id)) return next(deactivated())

    const { passwordHash: _omit, ...safeUser } = user
    const full = await withPinFlag(await ensurePhoto((await fetchScopeUser(user.id)) || safeUser)) // STU-021

    // Login history for the activity dashboard. Recorded HERE rather than from the
    // client so it cannot be skipped, replayed or backdated by the app — the server
    // is the only thing that knows a login actually succeeded. Fire-and-forget and
    // deliberately not awaited: an analytics write must never fail a sign-in.
    recordLogin(user.id, 'password')

    return ApiResponse.success(res, {
      token: signToken(user.id), user: full, scope: deriveScope(full),
      permissions: permissionsForUser(full),
    })
  } catch (err) {
    next(err)
  }
}

// ─── Google ──────────────────────────────────────────────────────────────────

// Verified against every configured client ID at once: Android returns an idToken
// audienced to the *web* client, iOS to the iOS client.
async function googleAuth(req, res, next) {
  try {
    const errors = validationResult(req)
    if (!errors.isEmpty()) {
      return ApiResponse.error(res, errors.array()[0].msg, 422)
    }

    if (!config.google.clientIds.length) {
      throw new AppError('Google sign-in is not configured on this server', 503)
    }

    const { idToken } = req.body

    let payload
    try {
      const ticket = await googleClient.verifyIdToken({
        idToken,
        audience: config.google.clientIds,
      })
      payload = ticket.getPayload()
    } catch (err) {
      throw new AppError('Invalid Google token', 401)
    }

    // Google only omits email when the token lacks the email scope; an unverified
    // address must never be trusted to match an existing account.
    if (!payload || !payload.email) {
      throw new AppError('Google account did not return an email address', 422)
    }
    if (payload.email_verified === false) {
      throw new AppError('This Google email address is not verified', 403)
    }

    // Must match how /register stores addresses, or a Gmail user who signed up with
    // "First.Last@gmail.com" (stored dot-stripped as "firstlast@gmail.com") would miss
    // their own account here and get a second one.
    const email = normalizeEmail(payload.email) || payload.email.toLowerCase()
    let user = await db.user.findUnique({ where: { email }, select: USER_SELECT })
    let isNewUser = false

    // Google has just vouched for this address, which is the same proof of ownership
    // the password check gives on the other path — so the deleted account may be named.
    if (user && (await isSoftDeleted(user.id))) throw deactivated()

    if (!user) {
      isNewUser = true
      user = await db.user.create({
        data: {
          name: payload.name || payload.given_name || email.split('@')[0],
          email,
          provider: 'GOOGLE',
        },
        select: USER_SELECT,
      })
    }

    const full = await withPinFlag(await ensurePhoto((await fetchScopeUser(user.id)) || user)) // STU-021

    // Same login history as the password path — without this, every Google user
    // shows a blank sign-in record on the activity dashboard. `isNewUser` separates
    // a first-ever signup from a returning sign-in, which the dashboard needs to
    // avoid counting account creation as a study session.
    recordLogin(user.id, isNewUser ? 'google-signup' : 'google')

    // `permissions` must ride along here exactly as it does on login/register. The app
    // stores whatever signIn() is handed and never re-fetches /me until the next cold
    // start, so omitting it costs a support agent who taps "Continue with Google" their
    // Support tab for the entire session.
    return ApiResponse.success(
      res,
      {
        token: signToken(user.id), user: full, scope: deriveScope(full), isNewUser,
        permissions: permissionsForUser(full),
      },
      isNewUser ? 'Account created' : 'Signed in',
    )
  } catch (err) {
    next(err)
  }
}

// ─── Me ──────────────────────────────────────────────────────────────────────

async function me(req, res) {
  const user = await withPinFlag(await ensurePhoto(req.user)) // STU-021: hasParentPin, never the hash
  // The app gates its Support tab and its reply/resolve buttons on this list. It is the
  // server's copy of the role map, never a second one kept in the app — a new role or a
  // regranted permission must not need an app release.
  return ApiResponse.success(res, {
    user, scope: req.scope, permissions: permissionsForUser(user),
  })
}

// ─── Change password (STU-064) ───────────────────────────────────────────────

// POST /api/auth/change-password  { currentPassword, newPassword } → { token }
// Ends every other sign-in; the fresh token keeps this one. Wrong current password is a
// 400, not a 401: 401 means "your session is over" to every client.
async function changePassword(req, res, next) {
  try {
    const errors = validationResult(req)
    if (!errors.isEmpty()) return ApiResponse.error(res, errors.array()[0].msg, 422)
    const { currentPassword, newPassword } = req.body

    const rows = await db.$queryRawUnsafe('SELECT "passwordHash" FROM "users" WHERE id = $1::uuid LIMIT 1', req.user.id)
    const hash = rows[0] && rows[0].passwordHash
    if (!hash) return ApiResponse.error(res, 'This account signs in with Google or phone and has no password', 409)
    if (!(await bcrypt.compare(currentPassword, hash))) return ApiResponse.error(res, 'Current password is incorrect', 400)
    if (newPassword === currentPassword) return ApiResponse.error(res, 'New password must be different from the current one', 422)

    await setPassword(req.user.id, newPassword)
    return ApiResponse.success(res, { token: signToken(req.user.id) }, 'Password changed')
  } catch (err) { next(err) }
}

// ─── Update profile (migration / complete-profile) ─────────────────────────────

async function updateProfile(req, res, next) {
  try {
    const errors = validationResult(req)
    if (!errors.isEmpty()) return ApiResponse.error(res, errors.array()[0].msg, 422)

    const { name, grade, board, stream, language, school, dateOfBirth, parentEmail, learningPrefs } = req.body

    // Role/class/stream validation — the backend is the authority, not the client.
    const v = validateProfilePatch(req.body, req.user)
    if (v.error) return ApiResponse.error(res, v.error, 422)
    const { normalizedAccount } = v

    const sets = []
    const vals = []
    // `cast` matters for the two non-text columns. Every value crosses the wire as a
    // string, and Postgres will not put text into a DATE or a JSONB on its own — the
    // update fails with "column is of type date but expression is of type text" unless
    // the placeholder says what it is. The TEXT columns pass no cast and are unchanged.
    const add = (col, val, cast = '') => {
      sets.push(`"${col}" = $${sets.length + 1}${cast}`)
      vals.push(val)
    }
    // `name` is NOT NULL on the table, so an empty string here would be a way to erase
    // a display name into a blank row — the validator's min:1 already rejects that, and
    // this skips it a second time rather than writing '' if the rule ever loosens.
    if (name !== undefined && String(name).trim()) add('name', String(name).trim())
    if (grade !== undefined) add('grade', grade || null)
    if (board !== undefined) add('board', board || null)
    if (stream !== undefined) add('stream', stream || null)
    if (language !== undefined) add('language', language || null)
    if (school !== undefined) add('school', school || null)
    if (dateOfBirth !== undefined) add('date_of_birth', dateOfBirth || null, '::date')
    if (parentEmail !== undefined) add('parent_email', parentEmail || null)
    // Written whole: the Learning Preferences screen always sends the complete sheet,
    // so a partial merge here would only be able to disagree with what the user sees.
    if (learningPrefs !== undefined) {
      add('learning_prefs', learningPrefs === null ? null : JSON.stringify(learningPrefs), '::jsonb')
    }
    if (normalizedAccount !== undefined) add('account_type', normalizedAccount)
    if (!sets.length) return ApiResponse.error(res, 'Nothing to update', 400)

    vals.push(req.user.id)
    await db.$executeRawUnsafe(`UPDATE "users" SET ${sets.join(', ')} WHERE id = $${vals.length}::uuid`, ...vals)

    const user = await withPinFlag(await fetchScopeUser(req.user.id)) // STU-021: keep hasParentPin on the stored user
    return ApiResponse.success(res, { user, scope: deriveScope(user) }, 'Profile updated')
  } catch (err) {
    next(err)
  }
}

// ─── Upload / change profile photo ──────────────────────────────────────────
// Used both right after signup (if the student picked a photo) and later from
// the Profile screen ("change photo"). Same storage bucket the admin content-
// image upload uses, just its own `avatars/` folder within it.

const PHOTO_MIME = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp'])

async function uploadPhoto(req, res, next) {
  try {
    if (!storageConfigured()) return ApiResponse.error(res, 'Image storage is not configured on the server.', 503)
    if (!req.file || !req.file.buffer) return ApiResponse.error(res, 'No photo was uploaded.', 400)
    const mime = String(req.file.mimetype || '').toLowerCase()
    if (!PHOTO_MIME.has(mime)) return ApiResponse.error(res, 'Only JPG, PNG or WebP images are allowed.', 415)

    const url = await uploadImage(req.file.buffer, { contentType: mime, originalName: req.file.originalname, folder: 'avatars' })
    await db.$executeRawUnsafe(`UPDATE "users" SET "photo_url" = $1 WHERE id = $2::uuid`, url, req.user.id)

    const user = await withPinFlag(await fetchScopeUser(req.user.id)) // STU-021
    return ApiResponse.success(res, { user, scope: deriveScope(user) }, 'Profile photo updated')
  } catch (err) {
    next(err)
  }
}

/**
 * DELETE /api/auth/me — the account holder deletes their own account.
 *
 * This is a SOFT delete: the row and everything hanging off it stay in the database.
 * The person is signed out and cannot sign in again — but for the next 30 days they
 * can bring the account back themselves, from the address they deleted it with.
 * Removing the data for good stays a separate, staff-triggered action from the
 * admin console. See services/accountDeletion for the grace period.
 *
 * The email and phone are left exactly as they are. They still belong to this person,
 * and recognising the address is the whole mechanism by which they come back — an
 * earlier release rewrote them here, which is precisely what made returning impossible.
 *
 * is_active is deliberately NOT touched: that column means "staff suspended this
 * person", and a student deleting their own account is not that.
 */
async function deleteAccount(req, res, next) {
  try {
    const rows = await db.$queryRawUnsafe(
      'SELECT id::text AS id, name, email, phone, is_deleted FROM "users" WHERE id = $1::uuid LIMIT 1',
      req.user.id,
    )
    const user = rows && rows[0]
    if (!user) return next(new AppError('User no longer exists', 401))
    if (user.is_deleted) return next(new AppError('This account is already deleted', 409))

    // RETURNING rather than a second read: the deadline in the email below has to be
    // the one the database actually recorded, not one recomputed from a clock here.
    const updated = await db.$queryRawUnsafe(
      'UPDATE "users" SET is_deleted = true, deleted_at = now() WHERE id = $1::uuid RETURNING deleted_at',
      user.id,
    )

    // Fire-and-forget, exactly like recordLogin above. The account is already deleted
    // and the app is waiting on this response to sign the student out — a slow or
    // unreachable SMTP server must not hold that up. send() logs its own failures and
    // never rejects, so there is nothing here to catch.
    // sendMail resolves rather than throwing, so there is nothing here to catch. An
    // account with no address (the phone signup path) simply has nothing to send to.
    if (user.email) {
      sendMail({
        to: user.email,
        ...mailTemplates.accountDeleted({
          name: user.name,
          purgeDueAt: purgeDueAt(updated[0].deleted_at),
        }),
      })
    }

    // 200 with no body: the app signs out on success, so there is nothing to render.
    return ApiResponse.success(res, null, 'Account deleted')
  } catch (err) {
    next(err)
  }
}

// ─── Phone sign-in (code by email) ───────────────────────────────────────────
//
// No SMS yet: the code is mailed to the email on the account that owns the number.
// ponytail: in-memory store, fine for the single pm2 api process; a restart only drops
// codes in flight (10 min TTL). Move to a table if the api ever runs >1 instance.
const OTP_TTL_MIN = 10
const OTP_MAX_ATTEMPTS = 5
const OTP_MAX_PER_HOUR = 5
const otpStore = new Map()   // phone10 -> { userId, codeHash, expiresAt, attempts, sends: [ts] }
const crypto = require('crypto')
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex')
const phone10 = (p) => String(p || '').replace(/\D/g, '').slice(-10)

// POST /api/auth/send-otp  { phone }
// Same answer whether or not the number is registered, so it is not a lookup tool.
async function sendPhoneOtp(req, res, next) {
  const generic = 'If this number is registered, a code was sent to the email on that account.'
  try {
    const p = phone10(req.body && req.body.phone)
    if (p.length !== 10) return ApiResponse.error(res, 'Enter a valid 10-digit phone number.', 422)

    const rows = await db.$queryRawUnsafe(
      `SELECT id::text AS id, name, email FROM "users"
        WHERE right(regexp_replace(coalesce(phone, ''), '\\D', '', 'g'), 10) = $1
          AND NOT is_deleted AND email IS NOT NULL AND email <> ''
        ORDER BY "createdAt" LIMIT 1`, p)
    const user = rows && rows[0]
    if (!user) return ApiResponse.success(res, null, generic)

    const now = Date.now()
    const prev = otpStore.get(p)
    const sends = (prev && prev.userId === user.id ? prev.sends : []).filter((t) => now - t < 3600e3)
    if (sends.length >= OTP_MAX_PER_HOUR) {
      console.warn(`[otp] hourly cap hit for ${user.id}`)
      return ApiResponse.success(res, null, generic)
    }

    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0')
    otpStore.set(p, {
      userId: user.id, codeHash: sha(code), expiresAt: now + OTP_TTL_MIN * 60e3,
      attempts: 0, sends: [...sends, now],
    })
    const { subject, html, text } = mailTemplates.loginCode({
      name: (user.name || '').split(' ')[0], code, minutes: OTP_TTL_MIN,
    })
    sendMail({ to: user.email, subject, html, text })
      .then((r) => { if (!r.ok) console.error(`[otp] mail not sent for ${user.id}: ${r.error}`) })
      .catch(() => {})
    return ApiResponse.success(res, null, generic)
  } catch (err) { return next(err) }
}

// POST /api/auth/verify-otp  { phone, otp }  → same payload as /login
async function verifyPhoneOtp(req, res, next) {
  const bad = 'That code is not right, or it has expired. Request a new one.'
  try {
    const p = phone10(req.body && req.body.phone)
    const code = String((req.body && req.body.otp) || '').trim()
    const entry = otpStore.get(p)
    if (!/^\d{6}$/.test(code) || !entry || !entry.codeHash || entry.expiresAt < Date.now()) {
      return ApiResponse.error(res, bad, 400)
    }
    const a = Buffer.from(sha(code)), b = Buffer.from(entry.codeHash)
    if (!crypto.timingSafeEqual(a, b)) {
      entry.attempts += 1
      if (entry.attempts >= OTP_MAX_ATTEMPTS) entry.codeHash = null   // spent
      return ApiResponse.error(res, bad, 400)
    }
    entry.codeHash = null   // single use; keep `sends` for the hourly cap

    if (await isSoftDeleted(entry.userId)) return next(deactivated())
    const full = await withPinFlag(await ensurePhoto(await fetchScopeUser(entry.userId)))
    if (!full) return ApiResponse.error(res, bad, 400)
    recordLogin(entry.userId, 'phone_otp')
    return ApiResponse.success(res, {
      token: signToken(entry.userId), user: full, scope: deriveScope(full),
      permissions: permissionsForUser(full),
    })
  } catch (err) { return next(err) }
}

module.exports = { sendPhoneOtp, verifyPhoneOtp, register, login, changePassword, googleAuth, me, updateProfile, uploadPhoto, deleteAccount, setParentPin, verifyParentPin }
