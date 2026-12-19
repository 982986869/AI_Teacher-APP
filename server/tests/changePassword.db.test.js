'use strict'
// STU-064: a password change ends every older sign-in and nothing else, whichever of the
// four routes made it. Skips without DATABASE_URL; needs prisma/sql/sessions_valid_from.sql.

try { require('dotenv').config() } catch (_) { /* dotenv optional */ }
const test = require('node:test')
const assert = require('node:assert/strict')
const { isRevoked } = (() => { try { return require('../src/services/userSessions') } catch (_) { return {} } })()

const hasDb = !!process.env.DATABASE_URL
const opts = { skip: !hasDb }
const U = '00000000-0000-4000-8000-0000000cb001'
const G = '00000000-0000-4000-8000-0000000cb002'
const A = '00000000-0000-4000-8000-0000000cb003'
const EMAIL = `${U}@test.invalid`
let db, jwt, bcrypt, secret, sha256, server, base

const del = () => db.$executeRawUnsafe('DELETE FROM users WHERE id = ANY($1::uuid[])', [U, G, A])
// A token as if signed in a minute ago (or `age` seconds ago).
const token = (id, age = 60) => jwt.sign({ sub: id, iat: Math.floor(Date.now() / 1000) - age }, secret, { expiresIn: '7d' })
const call = async (path, { t, body, form, method } = {}) => {
  const res = await fetch(base + path, {
    method: method || (body || form ? 'POST' : 'GET'),
    headers: { accept: 'application/json', 'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json', ...(t && { authorization: `Bearer ${t}` }) },
    body: form ? new URLSearchParams(form) : body && JSON.stringify(body),
  })
  return { status: res.status, body: await res.json() }
}
const change = (t, currentPassword, newPassword) => call('/auth/change-password', { t, body: { currentPassword, newPassword } })
const reset = async (password) => {
  await db.$executeRawUnsafe('UPDATE users SET "passwordHash" = $2, sessions_valid_from = NULL WHERE id = $1::uuid', U, await bcrypt.hash(password, 4))
}

test.before(async () => {
  if (!hasDb) return
  db = require('../src/config/database'); jwt = require('jsonwebtoken'); bcrypt = require('bcryptjs')
  secret = require('../src/config/env').config.auth.jwtSecret
  sha256 = require('../src/controllers/passwordReset.controller').sha256
  const { errorHandler } = require('../src/middleware/errorHandler')
  await del()
  for (const [id, hash, admin] of [[U, 'x', null], [G, null, null], [A, 'x', 'super_admin']]) {
    await db.$executeRawUnsafe(
      `INSERT INTO users (id, name, email, "passwordHash", admin_role, is_active, "updatedAt") VALUES ($1::uuid, 'Test', $2, $3, $4, true, now())`,
      id, `${id}@test.invalid`, hash, admin)
  }
  const express = require('express')
  const app = express()
  app.use(express.json())
  app.use('/auth', require('../src/routes/auth'))
  app.use('/admin', require('../src/routes/admin'))
  app.use(errorHandler)
  await new Promise((r) => { server = app.listen(0, r) })
  base = `http://127.0.0.1:${server.address().port}`
})
test.after(async () => {
  if (!hasDb) return
  await del(); server.close(); await db.$disconnect()
})

test('isRevoked: never by default, then only for older tokens', opts, () => {
  const at = new Date('2026-01-01T00:00:10.700Z'); const sec = Math.floor(at / 1000)
  assert.equal(isRevoked({ iat: 1 }, null), false)
  assert.equal(isRevoked({ iat: sec - 1 }, at), true)
  assert.equal(isRevoked({ iat: sec }, at), false, 'the token issued with the change must work')
  assert.equal(isRevoked({}, at), true, 'no iat = cannot prove it is newer')
})

test('refusals change nothing', opts, async () => {
  await reset('old-password')
  const t = token(U)
  assert.equal((await call('/auth/change-password', { body: { currentPassword: 'a', newPassword: 'b' } })).status, 401)
  assert.equal((await change(t, 'wrong-password', 'new-password')).status, 400)
  assert.equal((await change(t, 'old-password', 'short')).status, 422)
  assert.equal((await change(t, 'old-password', 'old-password')).status, 422)
  assert.equal((await change(t, { $ne: 1 }, 'new-password')).status, 422)
  assert.equal((await change(token(G), 'anything', 'new-password')).status, 409)
  assert.equal((await call('/auth/me', { t })).status, 200)
})

test('success: old sign-ins end, the returned token and new password work', opts, async () => {
  await reset('old-password')
  const mine = token(U); const other = token(U, 3600)
  const r = await change(mine, 'old-password', 'new-password')
  assert.equal(r.status, 200)
  for (const t of [mine, other]) assert.equal((await call('/auth/me', { t })).status, 401)
  const me = await call('/auth/me', { t: r.body.data.token })
  assert.equal(me.status, 200)
  assert.equal(me.body.data.user.hasPassword, true)
  assert.ok(!('sessions_valid_from' in me.body.data.user) && !('passwordHash' in me.body.data.user))
  assert.equal((await call('/auth/login', { body: { email: EMAIL, password: 'old-password' } })).status, 401)
  const login = await call('/auth/login', { body: { email: EMAIL, password: 'new-password' } })
  assert.equal(login.status, 200)
  assert.equal(login.body.data.user.hasPassword, true)
  assert.equal((await call('/auth/me', { t: token(G) })).body.data.user.hasPassword, false)
})

const issue = (raw, code) => db.$executeRawUnsafe(
  `INSERT INTO password_reset_tokens ("userId", "tokenHash", "codeHash", "expiresAt") VALUES ($1::uuid, $2, $3, now() + interval '30 minutes')`,
  U, sha256(raw), sha256(code))

for (const [name, run] of [
  ['email code', () => call('/auth/reset-password/code', { body: { email: EMAIL, code: '123456', password: 'reset-password' } })],
  ['email link', () => call('/auth/reset-password', { form: { token: 'r'.repeat(64), password: 'reset-password' } })],
  ['admin reset', () => call(`/admin/users/${U}/reset-password`, { t: token(A), body: { password: 'reset-password' } })],
]) {
  test(`${name}: ends old sign-ins and spends other reset codes`, opts, async () => {
    await reset('old-password')
    await db.$executeRawUnsafe('DELETE FROM password_reset_tokens WHERE "userId" = $1::uuid', U)
    await issue('o'.repeat(64), '999999'); await issue('r'.repeat(64), '123456')
    const t = token(U)
    assert.equal((await call('/auth/me', { t })).status, 200)
    const r = await run()
    assert.equal(r.status, 200, JSON.stringify(r.body))
    assert.equal((await call('/auth/me', { t })).status, 401)
    assert.equal((await call('/auth/login', { body: { email: EMAIL, password: 'reset-password' } })).status, 200)
    const left = await db.$queryRawUnsafe('SELECT count(*)::int n FROM password_reset_tokens WHERE "userId" = $1::uuid AND "usedAt" IS NULL', U)
    assert.equal(left[0].n, 0)
  })
}

test('admin portal refuses a sign-in from before the change', opts, async () => {
  const t = token(A)
  assert.equal((await call(`/admin/users/${U}`, { t })).status, 200)
  await db.$executeRawUnsafe('UPDATE users SET sessions_valid_from = now() WHERE id = $1::uuid', A)
  assert.equal((await call(`/admin/users/${U}`, { t })).status, 401)
})

test('eleventh attempt in 15 minutes is refused', opts, async () => {
  await reset('old-password')
  const t = token(U); let last
  for (let i = 0; i < 11; i++) last = await change(t, 'wrong-password', 'new-password')
  assert.equal(last.status, 429)
})
