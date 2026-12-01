'use strict'
// Fake mailer and database: sends nothing and never touches a real DB.
const test = require('node:test')
const assert = require('node:assert/strict')

let mailResult
let rows
let updates
const stub = (path, exports) => {
  const id = require.resolve(path)
  require.cache[id] = { id, filename: id, loaded: true, exports }
}
stub('../src/services/mailer', { sendMail: async () => mailResult })
stub('../src/config/database', {
  $queryRawUnsafe: async (sql) => {
    if (sql.includes("SET status = 'claimed'")) return rows
    if (sql.includes('FROM "teacher_students"')) {
      return [{ teacher_name: 'T', student_name: 'S', student_grade: 'Class 9', subject: 'Maths' }]
    }
    if (sql.includes('FROM "sessions"')) {
      return [{
        session_id: 's1', title: 'Maths', subject: 'Maths', class_level: 9,
        starts_at: new Date('2030-01-01T10:00:00Z'), duration_min: 60,
        meeting_link: 'https://example.test/room', student_name: 'S', teacher_name: 'T',
      }]
    }
    throw new Error('unexpected query: ' + sql)
  },
  $executeRawUnsafe: async (sql, ...args) => {
    updates.push(sql.includes("status='sent'") ? 'sent' : { status: args[1], error: args[2] })
  },
})
const { drain, MAX_ATTEMPTS } = require('../src/services/sessionNotify.service')

const KINDS = {
  allocation: { allocation_id: 'a1', kind: 'allocated' },
  session: { session_id: 's1', kind: 'reminder' },
}
const run = async (kind, attempts, result) => {
  mailResult = result
  updates = []
  rows = [{ id: 'n1', recipient_email: 'x@example.test', recipient_role: 'student', attempts, ...KINDS[kind] }]
  return drain()
}

for (const kind of Object.keys(KINDS)) {
  test(`${kind}: a delivered mail is marked sent`, async () => {
    const out = await run(kind, 1, { ok: true, id: 'm1' })
    assert.deepEqual(updates, ['sent'])
    assert.equal(out.sent, 1)
    assert.equal(out.failed, 0)
  })

  test(`${kind}: { ok: false } goes back to pending, not sent`, async () => {
    const out = await run(kind, 1, { ok: false, error: 'smtp down' })
    assert.deepEqual(updates, [{ status: 'pending', error: 'smtp down' }])
    assert.equal(out.sent, 0)
    assert.equal(out.failed, 1)
  })

  test(`${kind}: the last attempt ends as failed`, async () => {
    await run(kind, MAX_ATTEMPTS, { ok: false, error: 'smtp down' })
    assert.deepEqual(updates, [{ status: 'failed', error: 'smtp down' }])
  })
}
