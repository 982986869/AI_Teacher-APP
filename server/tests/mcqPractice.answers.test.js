'use strict'
// STU-006: the app posts answers as { [questionId]: optionId }; the service must accept both shapes.
const assert = require('assert')
const { normaliseAnswers } = require('../src/services/mcqPractice.service')

assert.deepStrictEqual(normaliseAnswers({ 11: 101, 12: 202 }), [
  { questionId: '11', optionId: 101 },
  { questionId: '12', optionId: 202 },
])
const arr = [{ questionId: 5, optionId: 9 }]
assert.strictEqual(normaliseAnswers(arr), arr)
assert.deepStrictEqual(normaliseAnswers(null), [])
assert.deepStrictEqual(normaliseAnswers(undefined), [])
console.log('mcqPractice.answers ok')
