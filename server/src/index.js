'use strict'

require('dotenv').config()

const { validateEnv } = require('./config/env')
validateEnv() // Fail fast — crash on missing env vars before anything else starts

const path = require('path')
const http = require('http')
const express = require('express')
const cors = require('cors')
const helmet = require('helmet')
const compression = require('compression')
const { config } = require('./config/env')
const db = require('./config/database')
const routes = require('./routes')
const { requireSignature, signJsonResponses } = require('./utils/pdfSign')
const { notFound, errorHandler } = require('./middleware/errorHandler')
const { cleanupExpiredLessons } = require('./services/retention.service')
const { attachRealtime } = require('./realtime')

const app = express()

// Render (and any other host worth deploying to) terminates TLS in front of this
// process, so every request arrives from the proxy's address. Without this, req.ip is
// that one address for the entire internet — which would put every caller in the world
// into a single rate-limit bucket, so five strangers asking to restore their accounts
// would lock out the sixth.
//
// 1, not true: trusting every hop would let a caller forge X-Forwarded-For and hand
// themselves a fresh bucket per request, which is worse than not limiting at all.
// Locally, with no proxy and no such header, this changes nothing.
app.set('trust proxy', 1)

// ─── Security ────────────────────────────────────────────────────────────────
app.use(helmet())

// ─── CORS ────────────────────────────────────────────────────────────────────
app.use(
  cors({
    origin: config.cors.origins,
    credentials: true,
  })
)

// ─── Response compression ────────────────────────────────────────────────────
// gzip JSON responses (a real 10-slide lesson is ~21KB → ~6.6KB, -69%). SSE must
// NOT be compressed — buffering breaks the live token stream — so the /api/ai/ask
// stream (text/event-stream) is explicitly skipped; TTS audio/PDFs are skipped by
// compressible content-type. Transparent to clients; no contract change.
app.use(
  compression({
    filter: (req, res) => {
      const ct = res.getHeader('Content-Type')
      if (ct && String(ct).includes('text/event-stream')) return false
      return compression.filter(req, res)
    },
  })
)

// ─── Body parsing ────────────────────────────────────────────────────────────
app.use(express.json({ limit: '10mb' }))
app.use(express.urlencoded({ extended: true }))

// ─── Static PDFs (Class 6 Science NCERT / Worksheets / Notes) ─────────────────
// Signed links only (STU-005): /api responses sign every /pdfs link they carry
// (utils/pdfSign.js), and an unsigned or expired request gets a 403. Permissive
// CORP so helmet's default same-origin policy doesn't block cross-origin loads.
app.use('/pdfs', requireSignature, express.static(path.join(__dirname, '..', 'public', 'pdfs'), {
  setHeaders: (res) => {
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
    res.setHeader('Content-Type', 'application/pdf')
  },
}))

// ─── Static vendor JS (MathJax, mirrored locally) ─────────────────────────────
// The Resources/NCERT WebViews render formulas with MathJax, previously loaded
// from cdn.jsdelivr.net — external CDNs aren't reachable on every network (seen
// on-device: the script silently never loads and raw LaTeX source shows instead
// of the rendered formula). Serving our own copy means it only ever depends on
// reaching this server, which every other API call already proves it can.
// Question diagrams served from our own host. ~22,000 of them are currently hotlinked
// to media-mycbseguide.s3.amazonaws.com — someone else's bucket, which can disappear
// or block us at any time. Images migrated here are referenced by absolute URL in the
// question HTML, so nothing on the student side has to change.
app.use('/question-images', express.static(path.join(__dirname, '..', 'public', 'question-images'), {
  setHeaders: (res) => {
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
  },
}))
app.use('/vendor', express.static(path.join(__dirname, '..', 'public', 'vendor'), {
  setHeaders: (res, filePath) => {
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
    // In-app PDF viewer (STU-023): pdf.js renders fonts/images from blob:/data: URLs.
    if (filePath.endsWith(path.join('pdfjs', 'viewer.html'))) {
      res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; worker-src 'self' blob:; " +
        "img-src 'self' data: blob:; font-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'self'")
    }
    res.setHeader('Cache-Control', 'public, max-age=604800, immutable') // versionless static libs — a week is safe
  },
}))

// ─── Uploaded images / attachments (services/storage.js) ─────────────────────
// Random names that are never overwritten, so a year-long immutable cache is safe.
app.use('/uploads', express.static(path.join(__dirname, '..', 'uploads'), {
  immutable: true,
  maxAge: '1y',
  setHeaders: (res) => {
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
  },
}))

// ─── Static textbook covers (rendered by scripts/textbooks/extract.py) ─────────
// Same permissive CORP as the other static mounts, or the app's web build (and any
// cross-origin <Image>) gets ERR_BLOCKED_BY_RESPONSE from helmet's default.
app.use('/books', express.static(path.join(__dirname, '..', 'public', 'books'), {
  setHeaders: (res) => {
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
    res.setHeader('Cache-Control', 'public, max-age=86400')
  },
}))

// ─── Routes ──────────────────────────────────────────────────────────────────
app.use('/api', signJsonResponses, routes)

// ─── Error handling (must come last) ─────────────────────────────────────────
app.use(notFound)
app.use(errorHandler)

// ─── Start ───────────────────────────────────────────────────────────────────
async function start() {
  try {
    await db.$connect()
    console.log('✓ Database connected')

    // socket.io needs the raw HTTP server, so the app no longer listens by itself.
    const httpServer = http.createServer(app)
    attachRealtime(httpServer)
    httpServer.listen(config.port, () => {
      console.log(
        `✓ Server running on http://localhost:${config.port} [${config.nodeEnv}]`
      )
    })

    // AI Teacher session retention: hard-delete lessons untouched for 7+ days.
    // A daily interval is plenty for a cleanup job — no cron dependency needed.
    // Fire once shortly after boot (not immediately, so it never competes with
    // the startup request burst), then every 24h.
    const DAY_MS = 24 * 60 * 60 * 1000
    const runCleanup = () => {
      cleanupExpiredLessons()
        .then(({ deleted }) => { if (deleted) console.log(`[retention] deleted ${deleted} expired lesson(s)`) })
        .catch((err) => console.error('[retention] cleanup failed:', err && err.message ? err.message : err))
    }
    setTimeout(runCleanup, 60 * 1000)
    setInterval(runCleanup, DAY_MS)
  } catch (err) {
    console.error('Failed to start server:', err)
    await db.$disconnect()
    process.exit(1)
  }
}

// ─── Graceful shutdown ───────────────────────────────────────────────────────
async function shutdown(signal) {
  console.log(`\n${signal} received — shutting down gracefully`)
  await db.$disconnect()
  process.exit(0)
}

process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))

// Last-resort guards: a transient async failure (e.g. a Supabase pooler
// connection reset surfacing as an unhandled rejection) should be logged, not
// crash the whole server. Requests still fail individually via the error handler.
process.on('unhandledRejection', (reason) => {
  console.error('[unhandledRejection]', reason && reason.message ? reason.message : reason)
})
// An uncaught exception leaves the process in an undefined state — the connection
// pool, any open transaction and every in-flight request may be inconsistent. Keeping
// it alive serves corrupted responses, so log loudly and exit; the supervisor
// (Render/systemd) restarts a clean process. Unlike the rejection handler above, this
// is never a routine transient failure.
process.on('uncaughtException', (err) => {
  console.error('[uncaughtException] shutting down —', err && err.stack ? err.stack : err)
  db.$disconnect()
    .catch(() => {})
    .finally(() => process.exit(1))
  // Hard backstop: never hang if $disconnect stalls.
  setTimeout(() => process.exit(1), 3000).unref()
})

start()

module.exports = app
