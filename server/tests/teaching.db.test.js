'use strict'
// The teacher dashboard, calendar, rescheduling and homework against the real DB: above
// all, that nobody reaches another teacher's students or lessons, or another student's
// homework. Skips without DATABASE_URL. Needs prisma/sql/teacher_one_pair_list.sql applied.
// Every row this file creates is deleted in teardown (fixed ids, so a crashed run is
// cleaned by the next one).
//
// Pairs are teacher_students rows (the admin's allocations); lessons carry teacher_id +
// student_id, exactly as Schedule Call books them.

try { require('dotenv').config() } catch (_) { /* dotenv optional */ }
const test = require('node:test')
const assert = require('node:assert/strict')

const hasDb = !!process.env.DATABASE_URL
const db = hasDb ? require('../src/config/database') : null
const { createTeachingService } = require('../src/services/teaching/teaching.service')
const svc = hasDb ? createTeachingService(db) : null

const id = (n) => `00000000-0000-4000-8000-0000000ec${String(n).padStart(3, '0')}`
const T1 = id(1); const T2 = id(2); const S1 = id(11); const S2 = id(12)
const P1 = id(21); const P2 = id(22)
const L1 = id(31); const L2 = id(32); const C1 = id(33); const L3 = id(34); const L4 = id(35); const LX = id(36)
const USERS = [T1, T2, S1, S2]
const LESSONS = [L1, L2, C1, L3, L4, LX]
const ROOM1 = 'https://meet.google.com/test-pair-one'

// Whole minutes, well clear of "now", so IST day maths and overlap checks are stable.
const MIN = 60000
const base = Math.ceil((Date.now() + 25 * MIN) / MIN) * MIN
const at = (mins) => new Date(base + mins * MIN)

async function cleanup() {
  await db.$executeRawUnsafe(`DELETE FROM sessions WHERE id = ANY($1::uuid[])`, LESSONS)
  await db.$executeRawUnsafe(`DELETE FROM homework WHERE student_id = ANY($1::uuid[]) OR teacher_id = ANY($1::uuid[])`, USERS)
  await db.$executeRawUnsafe(`DELETE FROM teacher_students WHERE "studentId" = ANY($1::uuid[]) OR "teacherId" = ANY($1::uuid[])`, USERS)
  await db.$executeRawUnsafe(`DELETE FROM users WHERE id = ANY($1::uuid[])`, USERS)
}

const lesson = (lid, title, subject, startsAt, teacherId, studentId, link, extra = '') => db.$executeRawUnsafe(
  `INSERT INTO sessions (id, title, subject, class_level, starts_at, duration_min, status, teacher_id, student_id, audience, meeting_link${extra ? ', description' : ''})
   VALUES ($1::uuid, $2, $3, 10, $4, 60, 'scheduled', $5::uuid, $6::uuid, $7, $8${extra ? ', $9' : ''})`,
  lid, title, subject, startsAt, teacherId, studentId, studentId ? 'one_to_one' : 'class', link, ...(extra ? [extra] : []))

test.before(async () => {
  if (!hasDb) return
  await cleanup()
  const user = (uid, name, type, grade) => db.$executeRawUnsafe(
    `INSERT INTO users (id, name, email, grade, account_type, "updatedAt") VALUES ($1::uuid, $2, $3, $4, $5, now())`,
    uid, name, `${uid}@test.invalid`, grade, type)
  await user(T1, 'Test Teacher One', 'teacher', null)
  await user(T2, 'Test Teacher Two', 'teacher', null)
  await user(S1, 'Test Student One', 'student', 'Class 10')
  await user(S2, 'Test Student Two', 'student', 'Class 10')
  await db.$executeRawUnsafe(
    `INSERT INTO teacher_students (id, "teacherId", "studentId", subject, meeting_link)
     VALUES ($1::uuid, $2::uuid, $3::uuid, 'Science', $4), ($5::uuid, $6::uuid, $7::uuid, 'Maths', NULL)`,
    P1, T1, S1, ROOM1, P2, T2, S2)
  await lesson(L1, 'Science with S1', 'Science', at(0), T1, S1, ROOM1)
  await lesson(L2, 'Maths with S2', 'Maths', at(0), T2, S2, null)
  await lesson(C1, 'Class 10 revision', 'Science', at(0), null, null, 'https://meet.google.com/class-room')
})
test.after(async () => {
  if (!hasDb) return
  await cleanup()
  await db.$disconnect()
})

test('a teacher sees only their own lesson, student and room link', { skip: !hasDb }, async () => {
  const d1 = await svc.dashboard(T1)
  assert.equal(d1.next.id, L1)
  assert.equal(d1.next.roomLink, ROOM1)
  assert.equal(d1.next.studentName, 'Test Student One')
  assert.equal(d1.next.assignmentId, P1)
  assert.equal(d1.next.state, 'upcoming')
  assert.ok(d1.week.some((w) => w.lessons.some((l) => l.id === L1)))
  assert.ok(!JSON.stringify(d1).includes(L2) && !JSON.stringify(d1).includes(C1))
  assert.deepEqual(d1.students.map((s) => s.studentId), [S1])
  assert.equal(d1.students[0].roomLink, ROOM1)
  assert.equal(d1.students[0].classLevel, 10)
  const d2 = await svc.dashboard(T2)
  assert.ok(!JSON.stringify(d2).includes(L1) && !JSON.stringify(d2).includes(ROOM1))
})

test('homework: only into your own pair, only your own student ticks it', { skip: !hasDb }, async () => {
  const due = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10)
  await assert.rejects(svc.giveHomework(T1, { assignmentId: P2, title: 'Not mine', dueOn: due }), { statusCode: 404 })
  await assert.rejects(svc.giveHomework(T1, { assignmentId: 'nope', title: 'x', dueOn: due }), { statusCode: 422 })
  const hw = await svc.giveHomework(T1, { assignmentId: P1, title: 'Read 6.1', details: 'Questions 1-3', dueOn: due })
  assert.equal(hw.status, 'assigned')
  assert.equal(hw.studentName, 'Test Student One')
  assert.equal(hw.assignmentId, P1)
  assert.equal(hw.subject, 'Science')
  assert.equal(hw.classLevel, 10)

  assert.deepEqual((await svc.studentHomework(S1)).map((h) => h.id), [hw.id])
  assert.deepEqual(await svc.studentHomework(S2), [])
  assert.equal((await svc.studentHomework(S1))[0].teacherName, 'Test Teacher One')
  assert.deepEqual((await svc.listHomework(T1, { assignmentId: P1 })).map((h) => h.id), [hw.id])
  await assert.rejects(svc.listHomework(T1, { assignmentId: P2 }), { statusCode: 404 })

  await assert.rejects(svc.markHomework(S2, hw.id, true), { statusCode: 404 }) // not S2's
  const done = await svc.markHomework(S1, hw.id, true)
  assert.equal(done.status, 'done')
  assert.ok(done.doneAt)
  const cls = await svc.myClass(T1)
  assert.deepEqual(cls.map((c) => [c.studentId, c.homework]), [[S1, { given: 1, done: 1, overdue: 0 }]])

  await assert.rejects(svc.editHomework(T2, hw.id, { title: 'hijack' }), { statusCode: 404 }) // not T2's
  const edited = await svc.editHomework(T1, hw.id, { title: 'Read 6.1 and 6.2' })
  assert.equal(edited.title, 'Read 6.1 and 6.2')
  assert.deepEqual(await svc.editHomework(T1, hw.id, { delete: true }), { id: hw.id, deleted: true })
  assert.deepEqual(await svc.studentHomework(S1), [])
})

test('homework outlives the pair: removing the allocation keeps the child\'s homework', { skip: !hasDb }, async () => {
  const due = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10)
  const hw = await svc.giveHomework(T2, { assignmentId: P2, title: 'Keep me', dueOn: due })
  await db.$executeRawUnsafe(`DELETE FROM teacher_students WHERE id = $1::uuid`, P2)
  const still = (await svc.studentHomework(S2)).find((h) => h.id === hw.id)
  assert.ok(still, 'the homework is still there')
  assert.equal(still.assignmentId, null)
  assert.equal(still.teacherName, 'Test Teacher Two')
  assert.ok((await svc.listHomework(T2)).some((h) => h.id === hw.id))
  await db.$executeRawUnsafe(
    `INSERT INTO teacher_students (id, "teacherId", "studentId", subject, meeting_link) VALUES ($1::uuid, $2::uuid, $3::uuid, 'Maths', NULL)`, P2, T2, S2)
  await svc.editHomework(T2, hw.id, { delete: true })
})

test('a student sees their own classes and room link, never another student\'s', { skip: !hasDb }, async () => {
  const c1 = await svc.studentClasses(S1)
  assert.equal(c1.length, 1)
  assert.equal(c1[0].teacherName, 'Test Teacher One')
  assert.equal(c1[0].subject, 'Science')
  assert.equal(c1[0].roomLink, ROOM1)
  assert.equal(c1[0].next.id, L1)
  assert.equal(c1[0].next.state, 'upcoming')
  const c2 = await svc.studentClasses(S2)
  assert.ok(!JSON.stringify(c2).includes(ROOM1) && !JSON.stringify(c2).includes(L1))
  assert.deepEqual(await svc.studentClasses(T1), []) // a teacher has no classes as a student
})

test('Sessions: the class session for everyone, a 1:1 lesson only for its own student', { skip: !hasDb }, async () => {
  const { forStudent } = require('../src/controllers/sessions.controller')
  const sessionsOf = async (userId) => {
    let body = null
    await forStudent({ user: { id: userId }, scope: { classNum: 10 }, get: () => 'test' }, { status() { return this }, json(b) { body = b; return this } }, (e) => { throw e })
    return body.data.sessions
  }
  const s1 = await sessionsOf(S1)
  const byId = Object.fromEntries(s1.map((s) => [s.id, s]))
  assert.ok(byId[C1] && byId[C1].private === false)
  assert.ok(byId[L1], 'S1 sees their own lesson')
  assert.equal(byId[L1].meetingLink, ROOM1)          // the pair's room
  assert.equal(byId[L1].teacherName, 'Test Teacher One')
  assert.equal(byId[L1].private, true)
  assert.equal(byId[L1].title, 'Science with Test Teacher One') // the student's side of it
  assert.ok(!byId[L2], "S1 never sees S2's lesson")
  const s2 = (await sessionsOf(S2)).map((s) => s.id)
  assert.ok(s2.includes(C1) && s2.includes(L2))
  assert.ok(!s2.includes(L1) && !JSON.stringify(await sessionsOf(S2)).includes(ROOM1), "S2 never sees S1's lesson or room")
  // A teacher's id as a "student" gets only the class sessions.
  const asTeacher = (await sessionsOf(T1)).map((s) => s.id)
  assert.ok(!asTeacher.includes(L1) && !asTeacher.includes(L2))
})

test('the calendar: the teacher\'s own lessons by IST day, cancelled ones too, nobody else\'s', { skip: !hasDb }, async () => {
  const day = (d) => new Date(d.getTime() + 330 * MIN).toISOString().slice(0, 10)
  const from = day(at(0)); const to = day(at(3 * 24 * 60))
  await lesson(LX, 'Cancelled one', 'Science', at(2 * 24 * 60), T1, S1, ROOM1)
  await db.$executeRawUnsafe(`UPDATE sessions SET status = 'cancelled' WHERE id = $1::uuid`, LX)
  const cal = await svc.calendar(T1, { from, to })
  const ids = cal.lessons.map((l) => l.id)
  assert.ok(ids.includes(L1) && ids.includes(LX))
  assert.ok(!ids.includes(L2) && !ids.includes(C1))
  const lx = cal.lessons.find((l) => l.id === LX)
  assert.equal(lx.status, 'cancelled')
  assert.equal(lx.canReschedule, false)
  assert.equal(cal.lessons.find((l) => l.id === L1).studentName, 'Test Student One')
  await assert.rejects(svc.calendar(T1, { from: 'x', to }), { statusCode: 422 })
  await assert.rejects(svc.calendar(T1, { from: to, to: from }), { statusCode: 422 })
  await assert.rejects(svc.calendar(T1, { from: '2026-01-01', to: '2026-06-01' }), { statusCode: 422 })
})

test('reschedule: own lessons only, a reason, clashes refused with a clear reason, history kept', { skip: !hasDb }, async () => {
  const reason = 'Student asked'
  // Not T2's to move; and nonsense ids look the same as someone else's.
  await assert.rejects(svc.reschedule(T2, L1, { startsAt: at(120).toISOString(), reason }), { statusCode: 404 })
  await assert.rejects(svc.reschedule(T1, 'nope', { startsAt: at(120).toISOString(), reason }), { statusCode: 404 })
  await assert.rejects(svc.reschedule(T1, L1, { startsAt: at(120).toISOString(), reason: '' }), { statusCode: 422 })
  await assert.rejects(svc.reschedule(T1, L1, { startsAt: new Date(Date.now() - MIN).toISOString(), reason }), { statusCode: 422 })
  await assert.rejects(svc.reschedule(T1, L1, { startsAt: at(0).toISOString(), reason }), { statusCode: 422 }) // same time

  // The teacher is busy then (a class session of theirs).
  await lesson(L3, 'Class 10 extra', 'Science', at(180), T1, null, null)
  await assert.rejects(svc.reschedule(T1, L1, { startsAt: at(150).toISOString(), reason }),
    (e) => e.statusCode === 409 && /You already have a lesson/.test(e.message))
  // The student is busy then (with another teacher) — said without naming that teacher.
  await lesson(L4, 'Maths with S1', 'Maths', at(300), T2, S1, null)
  await assert.rejects(svc.reschedule(T1, L1, { startsAt: at(330).toISOString(), reason }),
    (e) => e.statusCode === 409 && /Test Student One has another lesson/.test(e.message) && !/Teacher Two/.test(e.message))

  // A clean move.
  const to = at(24 * 60 + 60)
  const out = await svc.reschedule(T1, L1, { startsAt: to.toISOString(), reason }, new Date(), { teacherName: 'Test Teacher One' })
  assert.equal(out.lesson.id, L1)
  assert.equal(out.lesson.startsAt, to.toISOString())
  assert.equal(out.lesson.endsAt, new Date(to.getTime() + 60 * MIN).toISOString())
  assert.ok(out.lesson.movedAt)
  assert.equal(out.previousStartsAt, at(0).toISOString())
  assert.equal(out.studentId, S1)
  assert.equal(out.reason, reason)
  const [hist] = await db.$queryRawUnsafe(
    `SELECT moved_by::text AS by, moved_by_role AS role, moved_by_name AS name, from_starts_at, to_starts_at, reason
       FROM session_reschedules WHERE session_id = $1::uuid`, L1)
  assert.equal(hist.by, T1)
  assert.equal(hist.role, 'teacher')
  assert.equal(hist.name, 'Test Teacher One')
  assert.equal(new Date(hist.from_starts_at).toISOString(), at(0).toISOString())
  assert.equal(new Date(hist.to_starts_at).toISOString(), to.toISOString())
  assert.equal(hist.reason, reason)
  // The student's own views follow the move.
  assert.equal((await svc.studentClasses(S1))[0].next.startsAt, to.toISOString())

  // A cancelled lesson cannot be moved.
  await assert.rejects(svc.reschedule(T1, LX, { startsAt: at(600).toISOString(), reason }),
    (e) => e.statusCode === 409 && /cancelled/.test(e.message))
  // A lesson that has already started (or was missed) still can: no cut-off.
  await db.$executeRawUnsafe(`UPDATE sessions SET starts_at = now() - interval '2 hours' WHERE id = $1::uuid`, L3)
  const late = await svc.reschedule(T1, L3, { startsAt: at(2 * 24 * 60).toISOString(), reason: 'Missed it' })
  assert.equal(late.studentId, null)       // a class session: nobody to mail one-to-one
})

test('a teacher can be counted by their lessons (the admin\'s "remove teacher role" check)', { skip: !hasDb }, async () => {
  // The query admin/users.controller.js runs before removing a teacher's role.
  const [{ n }] = await db.$queryRawUnsafe(
    `SELECT count(*)::int AS n FROM "sessions" WHERE teacher_id = $1::uuid AND deleted_at IS NULL AND status = 'scheduled' AND starts_at > now()`, T1)
  assert.ok(n >= 1)
})

test('photos: teacher attaches, student hands in work, teacher checks — each only on their own', { skip: !hasDb }, async () => {
  const PFX = 'http://test.local/uploads/homework/'
  const psvc = createTeachingService(db, { uploadsPrefix: PFX })
  const due = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10)
  // only this server's homework uploads are accepted
  await assert.rejects(psvc.giveHomework(T1, { assignmentId: P1, title: 'x', dueOn: due, images: ['https://evil.example/a.jpg'] }), { statusCode: 422 })
  await assert.rejects(psvc.giveHomework(T1, { assignmentId: P1, title: 'x', dueOn: due, images: [`${PFX}../avatars/a.jpg`] }), { statusCode: 422 })
  const hw = await psvc.giveHomework(T1, { assignmentId: P1, title: 'Worksheet 3', dueOn: due, images: [`${PFX}aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpg`] })
  assert.deepEqual(hw.images, [`${PFX}aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpg`])
  assert.equal(hw.submission, null)

  // the student sees the teacher's photo and hands in work
  assert.deepEqual((await psvc.studentHomework(S1)).find((h) => h.id === hw.id).images, [`${PFX}aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpg`])
  await assert.rejects(psvc.submitHomework(S1, hw.id, {}), { statusCode: 422 })                       // nothing to hand in
  await assert.rejects(psvc.submitHomework(S2, hw.id, { note: 'mine' }), { statusCode: 404 })          // not S2's
  const sub = await psvc.submitHomework(S1, hw.id, { note: 'Done, see photo', images: [`${PFX}bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.jpg`] })
  assert.equal(sub.status, 'done')
  assert.equal(sub.submission.note, 'Done, see photo')
  assert.deepEqual(sub.submission.images, [`${PFX}bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.jpg`])
  assert.ok(sub.submission.submittedAt)

  // the teacher sees it, and checks it with a comment; another teacher cannot
  const mine = (await psvc.listHomework(T1)).find((h) => h.id === hw.id)
  assert.deepEqual(mine.submission.images, [`${PFX}bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.jpg`])
  await assert.rejects(psvc.checkHomework(T2, hw.id, { comment: 'x' }), { statusCode: 404 })
  const checked = await psvc.checkHomework(T1, hw.id, { comment: 'Good. Redo Q3.' })
  assert.ok(checked.checkedAt)
  assert.equal(checked.teacherComment, 'Good. Redo Q3.')
  const seen = (await psvc.studentHomework(S1)).find((h) => h.id === hw.id)
  assert.ok(seen.checkedAt && seen.teacherComment === 'Good. Redo Q3.')

  // STU-049: checked homework cannot be un-ticked by the student
  await assert.rejects(psvc.markHomework(S1, hw.id, false), { statusCode: 409 })

  // handing in again clears the check (the teacher looks again)
  const again = await psvc.submitHomework(S1, hw.id, { note: 'Redid Q3', images: [] })
  assert.equal(again.checkedAt, null)
  // undo keeps the draft but it is no longer handed in
  const undone = await psvc.markHomework(S1, hw.id, false)
  assert.equal(undone.status, 'assigned')
  assert.equal(undone.submission.note, 'Redid Q3')
  assert.equal(undone.submission.submittedAt, null)

  // who may upload: a teacher, a student with a teacher — not a stranger
  assert.equal(await psvc.mayUpload(T1, 'teacher'), true)
  assert.equal(await psvc.mayUpload(S1, 'student'), true)
  assert.equal(await psvc.mayUpload('00000000-0000-4000-8000-000000000999', 'student'), false)
  await psvc.editHomework(T1, hw.id, { delete: true })
})
