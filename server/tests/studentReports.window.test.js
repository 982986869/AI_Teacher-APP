'use strict'
// Student Reports: the window starts at 00:00 India time, (days - 1) days before today.
const test = require('node:test')
const assert = require('node:assert/strict')
const { windowStart } = require('../src/controllers/admin/studentReports.controller')

const IST_MS = 330 * 60 * 1000
const istDay = (ms) => new Date(ms + IST_MS).toISOString().slice(0, 10)

test('a 1-day window is today from 00:00 IST', () => {
  const { since, sinceDay } = windowStart(1)
  const ms = Date.parse(since)
  assert.equal(sinceDay, istDay(Date.now()))
  // 00:00 IST is 18:30 UTC the evening before.
  assert.equal(new Date(ms).toISOString().slice(11, 16), '18:30')
  assert.equal(istDay(ms), sinceDay)
})

test('a 7-day window covers today and the 6 days before it', () => {
  const one = Date.parse(windowStart(1).since)
  const seven = Date.parse(windowStart(7).since)
  assert.equal(one - seven, 6 * 86400000)
})
