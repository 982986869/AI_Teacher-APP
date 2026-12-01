'use strict'

const { Router } = require('express')
const { requireJobSecret, deletionDigest, sessionNotifications, meetRecordings } = require('../controllers/jobs.controller')

const router = Router()

// Deliberately NOT behind adminAuthenticate: the caller is an external scheduler with
// no account and no session. The shared secret below is the whole gate, so it is applied
// to the router rather than to each route — a job added here cannot forget it.
router.use(requireJobSecret)

// POST, not GET: it sends mail. A GET would be fetched by link previewers and crawlers.
router.post('/deletion-digest', deletionDigest)

// The 1:1 class mail queue. Call this every minute: a reminder promised for ten
// minutes before the class is only as punctual as the cron that drains it.
router.post('/session-notifications', sessionNotifications)

// Hourly. Google publishes a recording some time AFTER the lesson ends, so this
// looks back over a window rather than at the last few minutes.
router.post('/meet-recordings', meetRecordings)

module.exports = router
