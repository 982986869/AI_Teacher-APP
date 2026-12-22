'use strict'

// ─────────────────────────────────────────────────────────────────────────────
// The gate on the daily AI Teacher budget.
//
//   router.post('/ask', aiUsageLimit('chat'), askRules, ask)
//   router.post('/lesson/generate', aiUsageLimit('lesson'), generateRules, generateLesson)
//
// It runs BEFORE the handler, so an exhausted student never reaches the model —
// which is the point: a cap that refused after the call had been paid for would
// cost exactly as much as no cap at all.
//
// WHY ONLY SOME ROUTES
// It belongs on the routes that ASK SOMETHING OF THE MODEL. Reading a lesson
// that already exists, reporting progress, or fetching the doubt history take
// nothing from the budget, and charging them would mean a student who ran out
// could no longer open work they had already done — a punishment nobody asked
// for and one that would make the remaining-time figure wrong as well.
//
// TEACHERS AND ADMINS ARE EXEMPT
// Not a privilege: a teacher demonstrating the AI Teacher to a class, or an
// admin reproducing a bug, is not a child who needs protecting from it. Role
// detection goes through BOTH users.role and scope.role, as middleware/roles.js
// explains — teachers carry role = 'STUDENT' and are identified by
// account_type, so checking users.role alone would exempt nobody.
// ─────────────────────────────────────────────────────────────────────────────

const usage = require('../services/aiUsage.service')
const { config } = require('../config/env')

function isExempt(req) {
  const authRole = String((req.user && req.user.role) || '').toUpperCase()
  const scopeRole = String((req.scope && req.scope.role) || '').toUpperCase()
  return authRole === 'ADMIN' || scopeRole === 'ADMIN' || scopeRole === 'TEACHER'
}

const minutes = (s) => Math.max(1, Math.round(s / 60))

function aiUsageLimit(kind = 'chat') {
  return async function (req, res, next) {
    // limitSeconds = 0 means the cap is switched off (AI_DAILY_LIMIT_MIN=0).
    if (!config.aiUsage.limitSeconds) return next()
    if (!req.user || isExempt(req)) return next()

    try {
      const before = await usage.status(req.user.id)
      if (before.exhausted) {
        // Answered here rather than through AppError because the app needs the
        // NUMBERS — how long the limit is, when it comes back — to say anything
        // useful to a child, and the error handler only carries a message and a
        // code. Same envelope as ApiResponse.error, plus that data.
        return res.status(429).json({
          success: false,
          error: 'You have used all ' + minutes(before.limitSeconds) +
                 ' minutes of AI Teacher time for today. It comes back tomorrow.',
          code: 'AI_DAILY_LIMIT_REACHED',
          data: before,
        })
      }

      // Spend the time, then let the request through. The student is allowed to
      // FINISH the request that takes them over the line: cutting someone off
      // mid-question to save the last few seconds would read as a bug, and the
      // overage is bounded by one request.
      req.aiUsage = await usage.charge(req.user.id, kind)
      // Our failure is not the student's time: a 5xx answer gives the seconds back.
      const spent = req.aiUsage.usedSeconds - before.usedSeconds
      res.on('finish', () => {
        if (res.statusCode >= 500) usage.refund(req.user.id, spent).catch((e) => console.error('[aiUsageLimit] refund failed: ' + e.message))
      })
      res.set('X-AI-Minutes-Remaining', String(Math.floor(req.aiUsage.remainingSeconds / 60)))
      return next()
    } catch (e) {
      // A broken ledger must not take the AI Teacher down with it. Failing OPEN
      // is the deliberate choice: the cost of an uncapped afternoon is money,
      // and the cost of failing closed is every child locked out of lessons by
      // a bug in the accounting. Loud, because silent uncapping is how a bill
      // becomes a surprise.
      console.error('[aiUsageLimit] budget check failed, allowing the request: ' + (e && e.message))
      return next()
    }
  }
}

module.exports = { aiUsageLimit, isExempt }
