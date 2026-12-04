'use strict'

// Which class a request is looking at.
//
// For a STUDENT this is their own class and nothing else — ?class= is ignored.
// The single rule lives in personalization/enforce.js; this delegates to it
// rather than parsing the query a second time, because parsing it here is
// exactly how a student could once reach another year's textbooks by editing a
// URL while Practice and Resources were already locked down.
//
// Teachers and admins DO still choose: a teacher takes several classes, and an
// admin checking a Class 4 chapter is not a child browsing. They are not who
// the restriction is for, and they do not reach this through the student app.

const { resolveClassNum } = require('./personalization/enforce')

function explicitClass(req) {
  const q = req && req.query ? req.query.class : undefined
  if (q == null || q === '') return null
  const m = String(q).match(/\d{1,2}/)
  const n = m ? parseInt(m[0], 10) : NaN
  return n >= 1 && n <= 12 ? n : null
}

function browsingClass(req) {
  const role = (req && req.scope && req.scope.role) || 'student'
  if (role === 'student') return resolveClassNum(req)
  return explicitClass(req) || (req && req.scope && req.scope.classNum) || null
}

// "Class 8", for the tables that store the class as text (ncert_solutions and
// friends). Empty string rather than null, because those queries compare it to a
// column and an empty string is the value that matches nothing.
function browsingClassName(req) {
  const n = browsingClass(req)
  return n ? 'Class ' + n : ''
}

module.exports = { browsingClass, browsingClassName }
