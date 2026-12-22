'use strict'
// A lesson that fails on our side gives the student's minutes back; a good one does not.
const test = require('node:test')
const assert = require('node:assert')
const { EventEmitter } = require('node:events')
const usage = require('../src/services/aiUsage.service')
const { config } = require('../src/config/env')
const { aiUsageLimit } = require('../src/middleware/aiUsageLimit')

for (const [code, want] of [[503, [60]], [200, []], [422, []]]) {
  test(`status ${code} refunds ${want.length ? 'the charge' : 'nothing'}`, async () => {
    config.aiUsage.limitSeconds = 1200
    const refunds = []
    usage.status = async () => ({ exhausted: false, usedSeconds: 100 })
    usage.charge = async () => ({ usedSeconds: 160, remainingSeconds: 1040 })
    usage.refund = async (_id, s) => { refunds.push(s) }
    const res = Object.assign(new EventEmitter(), { set() {}, statusCode: code })
    let passed = false
    await aiUsageLimit('lesson')({ user: { id: 'u', role: 'STUDENT' } }, res, () => { passed = true })
    res.emit('finish')
    assert.ok(passed)
    assert.deepStrictEqual(refunds, want)
  })
}
