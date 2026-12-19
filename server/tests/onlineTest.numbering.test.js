'use strict'
// STU-076: online-test chapters carry the book's chapter number, or none at all.
const test = require('node:test')
const assert = require('node:assert/strict')
const { numberChapters } = require('../src/services/onlineTest.service')

const pos = new Map([['a', 1], ['b', 2], ['c', 3]])

test('a book whose first chapter has no tests starts at 2', () => {
  assert.deepEqual(numberChapters([{ name: 'B' }, { name: ' c ' }], pos).map((c) => c.number), [2, 3])
})
test('an unknown chapter or a wrong order sends no numbers', () => {
  assert.equal(numberChapters([{ name: 'B' }, { name: 'zzz' }], pos)[0].number, undefined)
  assert.equal(numberChapters([{ name: 'C' }, { name: 'B' }], pos)[0].number, undefined)
})
