'use strict'

// Signed, expiring links for /pdfs (STU-005). The PDFs used to be public static
// files, so anyone could enumerate the whole library. Now only authenticated API
// responses hand out links, each carrying ?e=<expiry>&s=<hmac>; the /pdfs route
// refuses anything else. Old app builds keep working: they open whatever href the
// server's HTML gives them, query string included.

const crypto = require('crypto')

const TTL_SEC = 12 * 60 * 60 // generous: a WebView left open for hours must still open its PDFs
const secret = () => process.env.PDF_SECRET || process.env.JWT_SECRET

const dec = (p) => { try { return decodeURIComponent(p) } catch { return p } }
const mac = (p, e) => crypto.createHmac('sha256', secret()).update(`${dec(p)}|${e}`).digest('base64url')

// p = path under /pdfs, e.g. "class6/23261/sample/30480.pdf" (no leading slash).
function signPath(p, now = Date.now()) {
  const e = Math.floor(now / 1000) + TTL_SEC
  return `${p}?e=${e}&s=${mac(p, e)}`
}

function verify(p, e, s, now = Date.now()) {
  if (!e || !s || !/^\d+$/.test(String(e))) return false
  if (Number(e) < now / 1000) return false
  const a = Buffer.from(String(s))
  const b = Buffer.from(mac(p, e))
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

// Rewrites every /pdfs/<path>.pdf in a string, absolute or relative, and drops any old signature.
const LINK = /\/pdfs\/([A-Za-z0-9_\-./%]+?\.pdf)(\?e=\d+&s=[A-Za-z0-9_-]+)?/g
const signLinks = (str, now) => str.replace(LINK, (_m, p) => `/pdfs/${signPath(p, now)}`)

// Express middleware for /api: sign PDF links in any JSON body that contains one.
function signJsonResponses(req, res, next) {
  const json = res.json.bind(res)
  res.json = (body) => {
    const str = JSON.stringify(body)
    if (!str || !str.includes('/pdfs/')) return json(body)
    return json(JSON.parse(signLinks(str)))
  }
  next()
}

// Express middleware in front of express.static('/pdfs').
function requireSignature(req, res, next) {
  const p = req.path.replace(/^\//, '')
  if (verify(p, req.query.e, req.query.s)) return next()
  res.status(403).type('text/plain').send('This link has expired. Go back and open the PDF again.')
}

module.exports = { signPath, verify, signLinks, signJsonResponses, requireSignature }

// Self-check: node src/utils/pdfSign.js
if (require.main === module) {
  const assert = require('assert')
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret'
  const html = '<a href="/pdfs/class6/23261/sample/30480.pdf">x</a> https://api.x.in/pdfs/a b.pdf'
  const out = signLinks(html)
  const [, p, e, s] = out.match(/\/pdfs\/(class6\/[^?]+)\?e=(\d+)&s=([\w-]+)/)
  assert.strictEqual(p, 'class6/23261/sample/30480.pdf')
  assert.ok(verify(p, e, s))
  assert.ok(!verify('class6/23261/sample/30481.pdf', e, s), 'other file must fail')
  assert.ok(!verify(p, e, s, (Number(e) + 1) * 1000), 'expired must fail')
  assert.ok(!verify(p, undefined, undefined), 'unsigned must fail')
  const t = Date.now()
  assert.strictEqual(signLinks(out, t), signLinks(html, t), 're-signing replaces the old signature')
  const enc = signLinks('/pdfs/x/my%20paper.pdf').match(/e=(\d+)&s=([\w-]+)/)
  assert.ok(verify('x/my paper.pdf', enc[1], enc[2]), 'encoded and decoded paths sign the same')
  console.log('pdfSign ok')
}
