'use strict'

const { AppError } = require('./errorHandler')

// Route guard factory: requireRole('TEACHER', 'ADMIN'). Must run AFTER `authenticate`
// (which sets req.user and req.scope). Any user matching none of the allowed roles is
// rejected with a 403.
//
// Two sources are checked, because the two disagree by design. users.role is the auth
// enum and only has ADMIN and STUDENT in it; a teacher is marked by account_type, which
// is what deriveScope() reads to produce req.scope.role. Checking users.role alone would
// 403 every teacher on the system — they all carry role = 'STUDENT'.
//
// Taking either as sufficient does not widen admin access: deriveScope treats the DB
// role as authoritative for admin, so scope.role is 'admin' exactly when users.role is.
function requireRole(...roles) {
  const allowed = roles.map((r) => String(r).toUpperCase())
  return function (req, res, next) {
    if (!req.user) return next(new AppError('Authentication required', 401))
    const authRole = String(req.user.role || '').toUpperCase()
    const scopeRole = String((req.scope && req.scope.role) || '').toUpperCase()
    if (!allowed.includes(authRole) && !allowed.includes(scopeRole)) {
      return next(new AppError('You do not have permission to perform this action', 403))
    }
    next()
  }
}

module.exports = { requireRole }
