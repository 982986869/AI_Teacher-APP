'use strict'
// Which mock test a student may open: their own class's, and no other — asking for
// another class with ?class= does not change the answer. Testers still roam, because
// one QA login has to cover every class.
//
// The stream check is the second half of this: it applies only to the student's OWN
// class (the rule assertSubjectAllowed uses), or a tester looking at Class 9 would get
// "not part of your syllabus" on every test.
const test = require('node:test')
const assert = require('node:assert/strict')

const svc = require('../src/services/mockTest.service')
const { getQuestions } = require('../src/controllers/mockTest.controller')
const { errorHandler } = require('../src/middleware/errorHandler')

const TESTS = {
  1: { classLevel: 9, subject: 'Old - Maths' },
  2: { classLevel: 11, subject: 'Biology' },
  3: { classLevel: 11, subject: 'Physics' },
}
svc.getTestMeta = async (id) => TESTS[id] || null
svc.getQuestions = async (id) => ({ questions: [{ id: 1 }], total: 1, testId: id })

const student = (classNum, stream = null) => ({ role: 'student', classNum, stream })
// An allowlisted QA account: same shape, plus the flag deriveScope sets for them.
const tester = (classNum, stream = null) => ({ role: 'student', classNum, stream, tester: true })

async function call(id, query, scope) {
  const req = { params: { id: String(id) }, query, scope }
  const res = {
    statusCode: 200,
    body: null,
    status(c) { this.statusCode = c; return this },
    json(b) { this.body = b; return this },
  }
  // AppError carries `statusCode`, which the controller forwards to next(); Express
  // then hands it to the global errorHandler — do the same here.
  let nextErr = null
  await getQuestions(req, res, (e) => { nextErr = e })
  if (nextErr) errorHandler(nextErr, req, res, () => {})
  return res
}

test('a Class 11 student canNOT open a Class 9 mock by asking for ?class=9', async () => {
  // The whole point of the lock: the param is ignored, so the class checked is
  // still 11 and a Class 9 test is refused.
  const res = await call(1, { class: '9' }, student(11, 'pcm'))
  assert.equal(res.statusCode, 403)
})

test('a TESTER browsing Class 9 can open a Class 9 mock', async () => {
  const res = await call(1, { class: '9' }, tester(11, 'pcm'))
  assert.equal(res.statusCode, 200)
  assert.equal(res.body.data.questions.length, 1)
})

test('without ?class= the saved class decides, so another class is refused', async () => {
  const res = await call(1, {}, student(11, 'pcm'))
  assert.equal(res.statusCode, 403)
})

test('a third class is refused however it is asked for', async () => {
  const res = await call(1, { class: '10' }, student(11, 'pcm'))
  assert.equal(res.statusCode, 403)
})

test('the stream check still applies to the student\'s own class', async () => {
  const res = await call(2, { class: '11' }, student(11, 'commerce'))
  assert.equal(res.statusCode, 403)
  assert.match(res.body.error, /syllabus/)
})

test('an in-stream mock in the student\'s own class opens', async () => {
  const res = await call(3, {}, student(11, 'pcm'))
  assert.equal(res.statusCode, 200)
})
