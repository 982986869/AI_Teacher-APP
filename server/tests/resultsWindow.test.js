'use strict'
// STU-094: the Progress week ends on today's INDIA date, even in the hours when UTC is
// still on the previous day (00:00-05:30 IST).
const test = require('node:test')
const assert = require('node:assert')
const { computeWindow } = require('../src/services/results.service')

test('03:00 IST on 23 Dec (21:30 UTC on 22 Dec) is in the week ending 23 Dec', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-22T21:30:00Z') })
  const w = computeWindow('week', 0)
  assert.strictEqual(w.rangeLabel, '17 Dec – 23 Dec 2026')
})

test('20:00 IST on 23 Dec is still the week ending 23 Dec', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-23T14:30:00Z') })
  assert.strictEqual(computeWindow('week', 0).rangeLabel, '17 Dec – 23 Dec 2026')
})
