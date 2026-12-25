'use strict'
// AI points: cost math, the monthly cap, and "our failure is not the student's money".
const test = require('node:test')
const assert = require('node:assert')
const { EventEmitter } = require('node:events')
const usage = require('../src/services/aiUsage.service')
const { aiUsageLimit } = require('../src/middleware/aiUsageLimit')

test('Haiku 4.5 is priced from the token counts', () => {
  // 10k in × $1 + 2k out × $5 + 4k cache-read × $0.10 + 1k cache-write × $1.25 per MTok
  const m = usage.costMicros('claude-haiku-4-5-20251001', {
    input_tokens: 10000, output_tokens: 2000, cache_read_input_tokens: 4000, cache_creation_input_tokens: 1000,
  })
  assert.strictEqual(m, 10000 + 10000 + 400 + 1250) // = $0.02165 ≈ 21 points
})

test('an unknown model pays the safe default, not nothing', () => {
  assert.strictEqual(usage.costMicros('some-new-model', { input_tokens: 1000, output_tokens: 1000 }), 3000 + 15000)
})

function run(code, status, spend) {
  usage.status = async () => status
  usage.charge = async () => 20
  const refunds = []
  usage.refund = async () => {}
  const realRefund = usage.refundStore
  usage.refundStore = async (store) => { refunds.push(store.micros) }
  const res = Object.assign(new EventEmitter(), {
    statusCode: code, headers: {}, set(k, v) { this.headers[k] = v },
    status(c) { this.statusCode = c; return this }, json(b) { this.body = b; return this },
  })
  let passed = false
  return aiUsageLimit('lesson')({ user: { id: 'u', role: 'STUDENT' } }, res, () => {
    passed = true
    if (spend) usage.recordUsage('claude-haiku-4-5', { input_tokens: 0, output_tokens: spend })
  }).then(() => { res.emit('close'); usage.refundStore = realRefund; return { passed, refunds, res } })
}

const OK = { exhausted: false, remainingPoints: 1500, limitPoints: 2000 }

test('a request inside the budget goes through', async () => {
  const { passed, res } = await run(200, OK)
  assert.ok(passed)
  assert.strictEqual(res.headers['X-AI-Points-Remaining'], '1500')
})

test('a spent budget answers 429 with the numbers', async () => {
  const { passed, res } = await run(200, { exhausted: true, limitPoints: 2000, remainingPoints: 0 })
  assert.ok(!passed)
  assert.strictEqual(res.statusCode, 429)
  assert.strictEqual(res.body.code, 'AI_DAILY_LIMIT_REACHED')
})

for (const [code, refunded] of [[503, true], [200, false], [422, false]]) {
  test(`status ${code} ${refunded ? 'gives the money back' : 'keeps the charge'}`, async () => {
    const { refunds } = await run(code, OK, 1000)
    assert.deepStrictEqual(refunds, refunded ? [5000] : [])
  })
}
