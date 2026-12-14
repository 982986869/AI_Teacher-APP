'use strict'
// STU-024 self-check: node tests/recording.stream.test.js
// Streams a fake Drive file through streamDrive with and without Range, and checks the
// link signing the student endpoint relies on. No Google or DB needed.
const assert = require('assert')
const http = require('http')
const express = require('express')
process.env.GOOGLE_MEET_USE_OAUTH = '1'
Object.assign(process.env, { GOOGLE_CALENDAR_CLIENT_ID: 'id', GOOGLE_CALENDAR_CLIENT_SECRET: 'secret', GOOGLE_CALENDAR_REFRESH_TOKEN: 'rt' })
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret'

const { OAuth2Client } = require('google-auth-library')
OAuth2Client.prototype.getAccessToken = async () => ({ token: 'fake' })

const FILE = Buffer.from(Array.from({ length: 5000 }, (_, i) => i % 251))
const realFetch = global.fetch
global.fetch = async (url, opts = {}) => {
  if (!String(url).startsWith('https://www.googleapis.com/drive/v3/files/')) return realFetch(url, opts)
  assert.strictEqual(opts.headers.Authorization, 'Bearer fake')
  if (!String(url).includes('/files/GOOD?')) return new Response('nope', { status: 404 })
  const m = /bytes=(\d+)-(\d*)/.exec(opts.headers.Range || '')
  if (!m) return new Response(FILE, { status: 200, headers: { 'content-type': 'video/mp4', 'content-length': String(FILE.length) } })
  const a = +m[1]; const b = m[2] ? +m[2] : FILE.length - 1
  return new Response(FILE.subarray(a, b + 1), { status: 206, headers: {
    'content-type': 'video/mp4', 'content-length': String(b - a + 1), 'content-range': `bytes ${a}-${b}/${FILE.length}` } })
}

const { streamDrive, driveFileId } = require('../src/services/meetRecording.service')
const { signPath, verify } = require('../src/utils/pdfSign')

;(async () => {
  assert.strictEqual(driveFileId('https://drive.google.com/file/d/1QVN_d-X/view?usp=drive_web'), '1QVN_d-X')
  assert.strictEqual(driveFileId('https://youtu.be/abc'), null)

  const [, q] = signPath('rec/abc').split('?')
  const p = new URLSearchParams(q)
  assert.ok(verify('rec/abc', p.get('e'), p.get('s')))
  assert.ok(!verify('rec/other', p.get('e'), p.get('s')), 'a link for one class must not open another')

  const app = express()
  app.get('/:id', (req, res, next) => streamDrive(req.params.id, req, res).catch(next))
  const srv = http.createServer(app).listen(0)
  const base = `http://127.0.0.1:${srv.address().port}/`

  let r = await realFetch(base + 'GOOD')
  assert.strictEqual(r.status, 200)
  assert.ok(Buffer.from(await r.arrayBuffer()).equals(FILE))
  assert.strictEqual(r.headers.get('accept-ranges'), 'bytes')

  r = await realFetch(base + 'GOOD', { headers: { Range: 'bytes=1000-1999' } })
  assert.strictEqual(r.status, 206)
  assert.strictEqual(r.headers.get('content-range'), 'bytes 1000-1999/5000')
  assert.ok(Buffer.from(await r.arrayBuffer()).equals(FILE.subarray(1000, 2000)))

  r = await realFetch(base + 'MISSING')
  assert.strictEqual(r.status, 404)

  srv.close()
  console.log('recording.stream ok')
})().catch((e) => { console.error(e); process.exit(1) })
