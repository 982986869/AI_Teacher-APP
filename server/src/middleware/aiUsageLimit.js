'use strict'

// ─────────────────────────────────────────────────────────────────────────────
// The gate on the monthly AI Teacher budget (AI points, see aiUsage.service).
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

function isExempt(req) {
  const authRole = String((req.user && req.user.role) || '').toUpperCase()
  const scopeRole = String((req.scope && req.scope.role) || '').toUpperCase()
  return authRole === 'ADMIN' || scopeRole === 'ADMIN' || scopeRole === 'TEACHER'
}

function aiUsageLimit(kind = 'chat') {
  return async function (req, res, next) {
    if (!req.user || isExempt(req)) return next()

    let before = null
    try {
      before = await usage.status(req.user.id)
    } catch (e) {
      // A broken ledger must not take the AI Teacher down with it. Failing OPEN
      // is the deliberate choice: the cost of an uncapped afternoon is money,
      // and the cost of failing closed is every child locked out of lessons by
      // a bug in the accounting. Loud, because silent uncapping is how a bill
      // becomes a surprise.
      console.error('[aiUsageLimit] budget check failed, allowing the request: ' + (e && e.message))
    }

    if (before && before.exhausted) {
      // Answered here rather than through AppError because the app needs the
      // NUMBERS — the limit, when it comes back — to say anything useful to a
      // child. Same envelope as ApiResponse.error, plus that data.
      return res.status(429).json({
        success: false,
        error: 'You have used all ' + before.limitPoints.toLocaleString('en-IN') +
               ' AI points for this month. They come back on the 1st.',
        code: 'AI_DAILY_LIMIT_REACHED', // name kept: the app already understands it
        data: before,
      })
    }

    // Every model call made while serving this request is charged to this student
    // (services/aiUsage.service recordUsage). The student may FINISH the request
    // that takes them over the line: the overage is bounded by one request.
    return usage.runAs(req.user.id, (store) => {
      let seconds = 0
      usage.charge(req.user.id, kind)
        .then((s) => { seconds = s })
        .catch((e) => console.error('[aiUsageLimit] could not count time: ' + e.message))
      // Our failure is not the student's budget: a 5xx gives back the money and time.
      res.on('close', () => {
        if (res.statusCode < 500) return
        usage.refundStore(store).catch((e) => console.error('[aiUsageLimit] refund failed: ' + e.message))
        if (seconds) usage.refund(req.user.id, seconds).catch((e) => console.error('[aiUsageLimit] time refund failed: ' + e.message))
      })
      if (before) res.set('X-AI-Points-Remaining', String(before.remainingPoints))
      return next()
    })
  }
}

module.exports = { aiUsageLimit, isExempt }
