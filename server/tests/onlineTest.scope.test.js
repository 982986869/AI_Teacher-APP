'use strict'
// Which online test a student may open: their own class's, and no other — asking for
// another class with ?class= does not change the answer. Testers still roam, because
// one QA login has to cover every class.
//
// The stream check is the second half of this: it applies only to the student's OWN
// class (the rule assertSubjectAllowed uses), or a tester looking at Class 6 would get
// a 403 on every test.
const test = require('node:test')
const assert = require('node:assert/strict')

const svc = require('../src/services/onlineTest.service')
const { getTest } = require('../src/controllers/onlineTest.controller')

const TESTS = {
  1: { classLevel: 6, subject: 'Old - Maths', subjectSlug: 'old-maths' },
  2: { classLevel: 11, subject: 'Biology', subjectSlug: 'biology' },
  3: { classLevel: 11, subject: 'Physics', subjectSlug: 'physics' },
}
svc.getTestMeta = async (id) => TESTS[id] || null
svc.getTest = async (id) => (TESTS[id] ? { id: Number(id), questions: [{ id: 1 }] } : null)

const student = (classNum, stream = null) => ({ role: 'student', classNum, stream })
// An allowlisted QA account: same shape, plus the flag deriveScope sets for them.
const tester = (classNum, stream = null) => ({ role: 'student', classNum, stream, tester: true })

async function call(testId, query, scope) {
  const req = { params: { testId: String(testId) }, query, scope }
  const res = {
    statusCode: 200,
    body: null,
    status(c) { this.statusCode = c; return this },
    json(b) { this.body = b; return this },
  }
  let nextErr = null
  await getTest(req, res, (e) => { nextErr = e })
  if (nextErr) throw nextErr
  return res
}

test('a Class 11 student canNOT open a Class 6 test by asking for ?class=6', async () => {
  // The param is ignored, so the class checked is still 11 and a Class 6 test is refused.
  const res = await call(1, { class: '6' }, student(11, 'pcm'))
  assert.equal(res.statusCode, 403)
})

test('a TESTER browsing Class 6 can open a Class 6 test', async () => {
  const res = await call(1, { class: '6' }, tester(11, 'pcm'))
  assert.equal(res.statusCode, 200)
  assert.equal(res.body.data.id, 1)
})

test('without ?class= the saved class decides, so another class is refused', async () => {
  const res = await call(1, {}, student(11, 'pcm'))
  assert.equal(res.statusCode, 403)
})

test('a third class is refused however it is asked for', async () => {
  const res = await call(1, { class: '7' }, student(11, 'pcm'))
  assert.equal(res.statusCode, 403)
})

test('the stream check still applies to the student\'s own class', async () => {
  const res = await call(2, { class: '11' }, student(11, 'commerce'))
  assert.equal(res.statusCode, 403)
  assert.match(res.body.error, /syllabus/)
})

test('an in-stream test in the student\'s own class opens', async () => {
  const res = await call(3, {}, student(11, 'pcm'))
  assert.equal(res.statusCode, 200)
})
