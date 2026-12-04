'use strict'
// Which class a request is looking at. A STUDENT is locked to their own class: ?class=
// is ignored, however it is spelled. Only an allowlisted tester, or a teacher/admin,
// may ask for another one.
//
// These tests are the guard on that. The restriction was written once before, in
// resolveClassNum, and then quietly undone — while five controllers were still reading
// ?class= straight off the query and walking past it. If any of them starts doing that
// again, the first two tests here fail.
const test = require('node:test')
const assert = require('node:assert/strict')
const { browsingClass, browsingClassName } = require('../src/services/browsingClass')

const req = (query, scope) => ({ query, scope: scope || null })
const student = (classNum) => ({ role: 'student', classNum })
const tester = (classNum) => ({ role: 'student', classNum, tester: true })
const teacher = (classNum = null) => ({ role: 'teacher', classNum })

test('a student is locked to their own class — ?class= is ignored', () => {
  assert.equal(browsingClass(req({ class: '9' }, student(10))), 10)
  assert.equal(browsingClass(req({ class: 'Class 7' }, student(10))), 10)
  assert.equal(browsingClass(req({ class: '12' }, student(8))), 8)
  assert.equal(browsingClass(req({ className: '12' }, student(8))), 8)
})

test('a tester may ask for another class', () => {
  assert.equal(browsingClass(req({ class: '9' }, tester(10))), 9)
  assert.equal(browsingClass(req({ class: 'Class 7' }, tester(10))), 7)
  // Nothing asked for → their own class, as before.
  assert.equal(browsingClass(req({}, tester(10))), 10)
  // Nonsense is not a class: fall back rather than guess.
  assert.equal(browsingClass(req({ class: '13' }, tester(10))), 10)
})

test('a teacher may ask for another class — the lock is for children', () => {
  assert.equal(browsingClass(req({ class: '9' }, teacher(null))), 9)
  assert.equal(browsingClass(req({}, teacher(7))), 7)
  assert.equal(browsingClass(req({}, teacher(null))), null)
})

test('falls back to the profile class without a usable ?class=', () => {
  assert.equal(browsingClass(req({}, student(10))), 10)
  assert.equal(browsingClass(req({ class: '13' }, student(10))), 10)
  assert.equal(browsingClass(req({ class: 'abc' }, student(10))), 10)
  assert.equal(browsingClass(req({ class: '0' }, student(10))), 10)
  // A scope with no role at all is read as a student: locked, but still given
  // their own class rather than nothing.
  assert.equal(browsingClass(req({ class: '9' }, { classNum: 10 })), 10)
})

test('null when neither is known — never a guessed class', () => {
  assert.equal(browsingClass(req({}, student(null))), null)
  assert.equal(browsingClass(req({}, null)), null)
  assert.equal(browsingClass({ query: undefined }), null)
  // The original bug: no saved class once meant "show Class 11". It must mean
  // "show nothing", even when a class is asked for.
  assert.equal(browsingClass(req({ class: '11' }, student(null))), null)
})

test('browsingClassName gives the text form the content tables store', () => {
  assert.equal(browsingClassName(req({ class: '11' }, student(8))), 'Class 8')
  assert.equal(browsingClassName(req({ class: '11' }, tester(8))), 'Class 11')
  // Unknown class → empty string, which matches no row.
  assert.equal(browsingClassName(req({}, student(null))), '')
})
