'use strict'
// The teacher dashboard's shape, homework rules and the teacher gate — no DB.
const test = require('node:test')
const assert = require('node:assert/strict')

const { buildDashboard, lessonOut, weekWindow, istDateKey } = require('../src/services/teaching/dashboard')
const { cleanHomework, validDate } = require('../src/services/teaching/teaching.service')
const { requireTeacher } = require('../src/middleware/auth')

// 2026-11-28 15:30 IST = 10:00 UTC
const NOW = new Date('2026-11-28T10:00:00Z')
const lesson = (id, startUtc, min = 60, extra = {}) => ({ id, assignmentId: 'a1', studentName: 'Aarav', subject: 'Science', classLevel: 10, startsAt: startUtc, endsAt: new Date(new Date(startUtc).getTime() + min * 60000), roomLink: 'https://meet.google.com/abc', ...extra })

test('IST days: an 11:30 PM IST lesson is on that IST day, not the next UTC one', () => {
  assert.equal(istDateKey('2026-11-28T18:00:00Z'), '2026-11-28') // 23:30 IST
  assert.equal(istDateKey('2026-11-28T18:30:00Z'), '2026-11-29') // 00:00 IST next day
  const w = weekWindow(NOW)
  assert.equal(w.today, '2026-11-28')
  assert.equal(w.from.toISOString(), '2026-11-27T18:30:00.000Z') // IST midnight
  assert.equal(w.to.toISOString(), '2026-12-04T18:30:00.000Z')   // 7 days later
})

test('Join opens 10 minutes before and stays open until the lesson ends', () => {
  const l = (start) => lessonOut(lesson('x', start), NOW)
  assert.equal(l('2026-11-28T10:25:00Z').state, 'upcoming')   // starts in 25 min
  assert.equal(l('2026-11-28T10:25:00Z').joinOpensAt, '2026-11-28T10:15:00.000Z')
  assert.equal(l('2026-11-28T10:10:00Z').state, 'joinable')   // starts in 10 min
  assert.equal(l('2026-11-28T09:30:00Z').state, 'joinable')   // started 30 min ago, 60 min long
  assert.equal(l('2026-11-28T08:59:00Z').state, 'over')       // ended a minute ago
  // no stored end: start + duration
  assert.equal(lessonOut({ id: 'y', startsAt: '2026-11-28T09:30:00Z', durationMin: 45 }, NOW).endsAt, '2026-11-28T10:15:00.000Z')
})

test('the dashboard: next lesson, today (past ones too), 7 days, my students', () => {
  const lessons = [
    lesson('past', '2026-11-28T05:00:00Z'),                       // this morning, over
    lesson('soon', '2026-11-28T10:25:00Z'),                       // in 25 min
    lesson('late', '2026-11-28T18:00:00Z', 60, { assignmentId: 'a2', studentName: 'Riya', subject: 'Maths' }), // 23:30 IST today
    lesson('tue', '2026-12-01T11:30:00Z'),
  ]
  const pairs = [
    { assignmentId: 'a1', studentId: 's1', studentName: 'Aarav', classLevel: 10, subject: 'Science', roomLink: 'https://meet.google.com/abc' },
    { assignmentId: 'a2', studentId: 's2', studentName: 'Riya', classLevel: 9, subject: 'Maths', roomLink: null },
    { assignmentId: 'a3', studentId: 's3', studentName: 'Kabir', classLevel: 8, subject: 'English', roomLink: null, nextLessonAt: '2026-12-20T10:00:00Z' },
  ]
  const d = buildDashboard({ now: NOW, pairs, lessons })
  assert.equal(d.next.id, 'soon')
  assert.deepEqual(d.today.map((l) => l.id), ['past', 'soon', 'late'])
  assert.equal(d.today[0].state, 'over')
  assert.equal(d.week.length, 7)
  assert.deepEqual(d.week.map((w) => w.label), ['Today', 'Tomorrow', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri'])
  assert.deepEqual(d.week[3].lessons.map((l) => l.id), ['tue'])
  assert.equal(d.students[0].nextLessonAt, '2026-11-28T10:25:00.000Z')
  assert.equal(d.students[1].nextLessonAt, '2026-11-28T18:00:00.000Z')
  assert.equal(d.students[2].nextLessonAt, '2026-12-20T10:00:00.000Z') // beyond this week, from the DB
})

test('the next lesson can be after this week; no lessons at all → nulls and empty days', () => {
  const later = lesson('later', '2026-12-15T10:00:00Z')
  assert.equal(buildDashboard({ now: NOW, lessons: [], nextRow: later }).next.id, 'later')
  const empty = buildDashboard({ now: NOW })
  assert.equal(empty.next, null)
  assert.deepEqual(empty.today, [])
  assert.ok(empty.week.every((w) => w.lessons.length === 0))
})

test('homework input: title, details and a real, not-past due date', () => {
  assert.deepEqual(cleanHomework({ title: '  Chapter 6   questions ', details: ' 1 to 5 ', dueOn: '2026-11-30' }, { now: NOW }),
    { title: 'Chapter 6 questions', details: '1 to 5', dueOn: '2026-11-30' })
  assert.deepEqual(cleanHomework({ title: 'x', dueOn: '2026-11-28' }, { now: NOW }).dueOn, '2026-11-28') // today is fine
  const bad = [
    [{ title: '', dueOn: '2026-11-30' }, /title/],
    [{ title: 'a'.repeat(121), dueOn: '2026-11-30' }, /120/],
    [{ title: 'x', dueOn: '2026-11-27' }, /past/],
    [{ title: 'x', dueOn: '2026-02-30' }, /due date/],
    [{ title: 'x', dueOn: '30-11-2026' }, /due date/],
    [{ title: 'x', details: 'd'.repeat(2001), dueOn: '2026-11-30' }, /2000/],
  ]
  for (const [b, re] of bad) assert.throws(() => cleanHomework(b, { now: NOW }), re, JSON.stringify(b).slice(0, 60))
  // an edit may send only some fields
  assert.deepEqual(cleanHomework({ details: 'new' }, { partial: true, now: NOW }), { details: 'new' })
  assert.equal(validDate('2028-02-29'), true)
  assert.equal(validDate('2027-02-29'), false)
})

test('only a teacher (made by an admin) passes the teacher gate', () => {
  const run = (req) => { let err = 'none'; requireTeacher(req, {}, (e) => { err = e }); return err }
  assert.equal(run({ user: { id: 't', is_active: true }, scope: { role: 'teacher' } }), undefined)
  assert.equal(run({ user: { id: 's' }, scope: { role: 'student' } }).statusCode, 403)
  assert.equal(run({ user: { id: 'p' }, scope: { role: 'parent' } }).statusCode, 403)
  assert.equal(run({ user: { id: 'a' }, scope: { role: 'admin' } }).statusCode, 403)
  assert.equal(run({ user: { id: 't', is_active: false }, scope: { role: 'teacher' } }).statusCode, 403)
  assert.equal(run({}).statusCode, 401)
})

test('a pair lesson never shows in the class Sessions list', async () => {
  const dbPath = require.resolve('../src/config/database')
  const seen = []
  require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { $queryRawUnsafe: async (sql) => { seen.push(sql); return [] } } }
  delete require.cache[require.resolve('../src/controllers/sessions.controller')]
  const { forStudent } = require('../src/controllers/sessions.controller')
  await forStudent({ scope: { classNum: 10 }, get: () => 'test' }, { status() { return this }, json() { return this } }, (e) => { throw e })
  // A class session has no student on it and is not meant for one student; anything with
  // a student goes only to that student.
  assert.match(seen[0], /s\.student_id IS NULL AND s\.assignment_id IS NULL/)
  assert.match(seen[0], /<> 'one_to_one'/)
  assert.match(seen[0], /OR s\.student_id = \$\d+::uuid/)
  delete require.cache[dbPath]
  delete require.cache[require.resolve('../src/controllers/sessions.controller')]
})

test('reschedule input: a real future instant with a zone, and a reason; no cut-off before the lesson', () => {
  const { cleanReschedule, REASON_MAX } = require('../src/services/teaching/teaching.service')
  const ok = cleanReschedule({ startsAt: '2026-11-28T10:30:00Z', reason: '  Student  asked ' }, NOW)
  assert.equal(ok.to.toISOString(), '2026-11-28T10:30:00.000Z')
  assert.equal(ok.reason, 'Student asked')
  assert.equal(cleanReschedule({ startsAt: '2026-11-29T16:00:00+05:30', reason: 'x' }, NOW).to.toISOString(), '2026-11-29T10:30:00.000Z')
  const bad = [
    [{ reason: 'x' }, /new date and time/],
    [{ startsAt: '2026-11-29 16:00', reason: 'x' }, /new date and time/],        // no zone
    [{ startsAt: '2026-11-28T09:59:00Z', reason: 'x' }, /future/],               // past
    [{ startsAt: '2028-01-01T10:00:00Z', reason: 'x' }, /next year/],
    [{ startsAt: '2026-11-29T10:00:00Z', reason: '   ' }, /reason/],
    [{ startsAt: '2026-11-29T10:00:00Z', reason: 'x'.repeat(REASON_MAX + 1) }, /at most/],
  ]
  for (const [body, re] of bad) assert.throws(() => cleanReschedule(body, NOW), (e) => e.statusCode === 422 && re.test(e.message), JSON.stringify(body))
})

test('a lesson says whether it can still be moved, whether it repeats, and when it was moved', () => {
  const l = lessonOut(lesson('x', '2026-11-28T08:00:00Z', 60, { status: 'scheduled', seriesId: 'ser1', movedAt: '2026-11-27T09:00:00Z', studentId: 's1' }), NOW)
  assert.equal(l.state, 'over')
  assert.equal(l.canReschedule, true)            // a missed lesson can still be moved
  assert.equal(l.repeating, true)
  assert.equal(l.movedAt, '2026-11-27T09:00:00.000Z')
  assert.equal(l.studentId, 's1')
  assert.equal(lessonOut(lesson('y', '2026-11-29T08:00:00Z', 60, { status: 'cancelled' }), NOW).canReschedule, false)
  assert.equal(lessonOut(lesson('z', '2026-11-29T08:00:00Z'), NOW).status, 'scheduled')
})

test('the "class moved" email names the teacher and their reason, escaped; the teacher gets a confirmation', () => {
  const { BY_KIND } = require('../src/services/sessionMailTemplates')
  const base = {
    studentName: 'Aarav', studentClass: 9, teacherName: 'Swati', subject: 'Maths',
    startsAt: new Date('2026-12-03T11:30:00Z'), durationMin: 60, joinUrl: 'https://meet.example/room',
    previousStartsAt: '2026-12-02T11:30:00Z', reason: 'Exam <b>week</b> & "travel"', movedByRole: 'teacher', movedByName: 'Swati',
  }
  const student = BY_KIND.rescheduled({ ...base, role: 'student', name: 'Aarav' })
  assert.match(student.text, /Your class has been moved by Swati\./)
  assert.match(student.text, /Reason: Exam <b>week<\/b> & "travel"/)
  assert.match(student.text, /Was: /)
  assert.match(student.html, /Exam &lt;b&gt;week&lt;\/b&gt; &amp; &quot;travel&quot;/)
  assert.ok(!student.html.includes('<b>week</b>'))
  assert.match(student.subject, /Class moved to/)
  const parent = BY_KIND.rescheduled({ ...base, role: 'parent', name: 'Mrs Rao' })
  assert.match(parent.text, /Your child’s class has been moved by Swati\./)
  const teacher = BY_KIND.rescheduled({ ...base, role: 'teacher', name: 'Swati' })
  assert.match(teacher.text, /You moved this class/)
  // An admin's move reads as before, with no reason line.
  const byAdmin = BY_KIND.rescheduled({ ...base, role: 'student', name: 'Aarav', reason: undefined, movedByRole: undefined })
  assert.match(byAdmin.text, /Your class has been moved\./)
  assert.ok(!/Reason:/.test(byAdmin.text))
})

test('homework photos: only this server\'s homework uploads, at most 5, no duplicates', () => {
  const { cleanImages } = require('../src/services/teaching/teaching.service')
  const P = 'https://api.example/uploads/homework/'
  assert.equal(cleanImages(undefined, P), undefined)
  assert.deepEqual(cleanImages([`${P}aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpg`, `${P}aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpg`, `${P}bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.png`], P), [`${P}aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpg`, `${P}bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.png`])
  for (const bad of [[`https://evil/x.jpg`], [`${P}../../etc/passwd`], [`${P}a b.jpg`], [7], 'x']) {
    assert.throws(() => cleanImages(bad, P), undefined, JSON.stringify(bad))
  }
  assert.throws(() => cleanImages([1, 2, 3, 4, 5, 6].map((n) => `${P}${String(n).repeat(32)}.jpg`), P), /5/)
})
