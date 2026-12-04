'use strict'

// Request-level enforcement helpers.
//
// A STUDENT SEES THEIR OWN CLASS AND NOTHING ELSE.
//
// Content class is the student's saved class, full stop. ?class= is honoured
// only for allowlisted tester accounts (scope.tester), which exist so QA can
// cover every class from one login instead of a signup per class.
//
// This reverses an earlier decision, so the reasoning is worth keeping. The
// argument for open browsing was consent: a Class 9 student asking to look
// ahead at Class 11 chose it, and a syllabus is curriculum rather than anyone's
// private data. True as far as it goes — but it made the app's own promise
// false. A class 8 child opening Practice saw eleven other years of material to
// wade through, and "study material for your class" became "study material,
// find your bit". The product decision is that a child's app shows their year.
//
// WHY A ?class= FROM A STUDENT IS IGNORED AND NOT REFUSED
// Old app builds in the wild still send it. Refusing would turn their Practice
// and Resources screens into error states on the day this ships; ignoring hands
// them their own class, which is what those screens should have shown anyway.
// Nothing is lost by being quiet here: the app no longer offers the choice, so a
// student-sent ?class= is a stale client, not a request to honour.
//
// THE ORIGINAL BUG THIS MUST NOT REINTRODUCE
// Before any of this, an absent class fell back to a FIXED class, so every user
// with an unfilled profile was shown Class 11 unasked. That is why the answer
// here is null and not a guess: no class means no content, never someone else's.
//
// What this does NOT change: paid content. /api routes are gated separately by
// requireFullAccess, so a free account still sees its own class's locked state.

const { isAllowedSubject } = require('./subjects')
const { normalizeClass } = require('./scope')

const err = (message, status) => { const e = new Error(message); e.status = status; return e }

// Authoritative class number for this request, or null when unknown.
// - Students: their saved class. Always.
// - Testers: the class they asked for (?class=), else their saved class.
// - Parents/teachers/incomplete profiles: null → empty content (they don't consume
//   the student content endpoints; parents read a child's data via parent.controller).
//
// This is the ONLY function allowed to honour ?class=. Anything that parses the
// query itself has opted out of this rule, which is how the hole reopened last
// time — see the helpers in browsingClass.js and the content controllers, which
// all now come through here.
function resolveClassNum(req) {
  const sc = req.scope
  // A scope with a role that is NOT 'student' (parent, teacher, admin) gets null:
  // they do not consume the student content endpoints. A scope with NO role is
  // read as a student, because locking is the safe default for an object we
  // cannot identify — deriveScope always sets a role, so in practice this is only
  // a hand-built request, and the restricted reading is the right one for those.
  if (!sc) return null
  if (sc.role && sc.role !== 'student') return null
  if (sc.tester) {
    const picked = normalizeClass(req.query && (req.query.class || req.query.className))
    if (picked) return picked
  }
  return sc.classNum || null
}
// "Class N" for the request, or null when the class is unknown (→ empty results).
const resolveClassName = (req) => {
  const n = resolveClassNum(req)
  return n ? `Class ${n}` : null
}

// Reject a content request for a subject outside the student's syllabus.
//
// Scoped to the class being VIEWED, not the saved one. When those differ the
// check is skipped altogether rather than run against the student's stream: a
// Class 9 student has no stream, and subjectsFor(11, null) answers with the
// science union — so a stream-based check would 403 Class 11 Accountancy for
// everyone browsing, which is the whole thing being fixed. The stream still
// applies to their OWN class, where it means what it was written to mean.
function assertSubjectAllowed(req, subject) {
  const sc = req.scope
  if (!sc || sc.role !== 'student' || !sc.classNum) return // only enforce for known students
  if (sc.tester) return // testers roam all classes → their saved stream doesn't apply
  if (resolveClassNum(req) !== sc.classNum) return // browsing another class, not enrolling
  // Only streams restrict subjects. Classes up to 10 take theirs from the DB, whose names
  // ("Old - Science", "Maths Olympiad") are not in the band lists; mock/online skip it too.
  if (sc.classNum <= 10) return
  if (!isAllowedSubject(subject, sc.classNum, sc.stream)) {
    throw err('This subject is not part of your syllabus.', 403)
  }
}

// Block non-students (parent/teacher) from student-only actions (attempting quizzes etc.).
function assertStudent(req) {
  if (req.scope && req.scope.role !== 'student') {
    throw err('Only students can do this.', 403)
  }
}

module.exports = { resolveClassNum, resolveClassName, assertSubjectAllowed, assertStudent }
