'use strict'

// The wording of the 1:1 class emails.
//
// Ailernova sells one teacher to one student for one subject, so every one of these
// goes to a named individual — never a class list, never a BCC. Each message is
// written twice over, once from each side: the student is told who is teaching them,
// the teacher is told who they are teaching. Sending one body to both would make one
// of the two read as a mistake.
//
// Each returns { subject, text, html }, the exact shape mailer.sendMail takes, so a
// caller is: sendMail({ to, ...sessionInvite({ … }) }).
//
// The text part matters as much as the HTML. These carry a join link, and a person
// reading plain text with no link is a person who misses their class.

const { layout, p, hello, shortDay } = require('./mailTemplates')
const { istDate, istRange, istTime } = require('./trialBooking')

// Everything here is quoted IST and says so. A class at "3:35" with no zone is an
// invitation to join an hour out, and our teachers and students are in one country.
const when = (startsAt, durationMin) =>
  `${istDate(startsAt)}, ${istRange(startsAt, durationMin)} (IST)`

// Who the other person is, from the reader's side. This single line is the whole
// reason these templates take a role.
//
// A parent is not a participant but a third party, so theirs names BOTH people: "Physics
// with Swati for Aarav". A parent with two children needs to know which one this is
// about, and a line that only said "Physics with Swati" would not tell them.
function counterpart(role, { studentName, studentClass, teacherName, subject }) {
  if (role === 'teacher') {
    const who = studentClass ? `${studentName} (Class ${studentClass})` : studentName
    return `${subject} with ${who}`
  }
  if (role === 'parent') return `${subject} with ${teacherName} for ${studentName}`
  return `${subject} with ${teacherName}`
}

// Parents are told about their child's lesson; the other two are told about their own.
// Kept as one helper so a change of voice lands in every message at once.
const theirs = (role) => (role === 'parent' ? 'Your child’s class' : 'Your class')

// The link, twice: a button and bare text. Some clients strip the button styling, and
// a link nobody can copy is not a link.
const joinBlock = (joinUrl, label) => [
  `    <p style="margin:0 0 20px;"><a href="${joinUrl}" style="display:inline-block;background:#5b3df5;color:#ffffff;text-decoration:none;font-weight:700;font-size:15px;padding:14px 22px;border-radius:10px;">${label}</a></p>`,
  p(`Or copy this link: <a href="${joinUrl}">${joinUrl}</a>`),
].join('\n')

const detailBox = (rows) =>
  `    <div style="background:#f6f6f9;border-radius:10px;padding:16px 18px;margin:0 0 20px;font-size:15px;line-height:1.7;">
${rows.filter(Boolean).map(([k, v]) => `      <div><strong>${k}:</strong> ${v}</div>`).join('\n')}
    </div>`

// The facts of one lesson, every time, in the same order and under the same labels.
//
// Written out in full rather than as a sentence ("Physics with Swati") because this
// block is what a parent screenshots and sends to someone else, and what a teacher
// scans on a phone between lessons. A field that is sometimes present under one name
// and sometimes folded into prose cannot be scanned at all.
//
// Order is deliberate: who is teaching, who is being taught, then what and when, then
// the link last — the link is the thing you act on, so it sits closest to the button.
function lessonRows({ teacherName, studentName, studentClass, subject, startsAt, durationMin, joinUrl, strikeTime }) {
  const t = when(startsAt, durationMin)
  return [
    ['Teacher', teacherName || '—'],
    ['Student assigned', studentName || '—'],
    // Only when we actually know it. "Class: —" invites the reader to wonder whether
    // something is broken; leaving the row out says nothing and is true.
    studentClass != null && studentClass !== '' ? ['Class', `Class ${studentClass}`] : null,
    subject ? ['Subject', subject] : null,
    ['Class time', strikeTime ? `<span style="text-decoration:line-through;color:#8a8a94;">${t}</span>` : t],
    joinUrl ? ['Meet link', `<a href="${joinUrl}">${joinUrl}</a>`] : null,
  ]
}

// The same facts as plain text, for the readers who never see the HTML.
const lessonLines = (args) =>
  lessonRows(args).filter(Boolean).map(([k, v]) => `${k}: ${String(v).replace(/<[^>]+>/g, '')}`)

const sign = (role) => (role === 'teacher' ? 'Ailernova' : 'See you there,<br>Ailernova')
const signText = (role) => (role === 'teacher' ? 'Ailernova' : 'See you there,\nAilernova')

// ─── 1. Your class is booked ─────────────────────────────────────────────────
//
// Sent the moment the session is saved. Carries the link, because the commonest way
// to lose a class is to have to go looking for the link on the day.

function sessionInvite(args) {
  const { role, name, startsAt, durationMin, joinUrl } = args
  const what = counterpart(role, args)
  const w = when(startsAt, durationMin)
  const opener = role === 'teacher'
    ? 'A class has been scheduled for you.'
    : role === 'parent'
      ? `${args.studentName}'s class is booked.`
      : 'Your class is booked.'

  // What each reader is expected to DO. A parent is not joining the call, so telling
  // them to check their audio would be wrong; they need the link because they are
  // often the one who opens it.
  const advice = role === 'teacher'
    ? 'Please open the room a few minutes early so your student is not waiting.'
    : role === 'parent'
      ? 'The link above is the same one your child needs. Please have them join a few minutes early.'
      : 'Please join a few minutes early so your teacher can check the audio.'

  const text = [
    hello(name), '',
    opener, '',
    ...lessonLines(args),
    '',
    advice,
    'You will get a reminder with this link 10 minutes before it starts.', '',
    signText(role),
  ].join('\n')

  const html = layout([
    p(hello(name)),
    p(opener),
    detailBox(lessonRows(args)),
    joinBlock(joinUrl, 'Join the class'),
    p(advice),
    p('You will get a reminder with this link 10 minutes before it starts.'),
    p(sign(role)),
  ].join('\n'))

  return { subject: `Class booked — ${shortDay(startsAt)} at ${istTime(startsAt)}`, text, html }
}

// ─── 2. Starting in 10 minutes ───────────────────────────────────────────────
//
// Short on purpose. It is read on a phone, standing up, with one minute of attention,
// and it exists to deliver one thing: the link.

function sessionReminder(args) {
  const { role, name, startsAt, durationMin, joinUrl, minutes = 10 } = args
  const what = counterpart(role, args)

  const text = [
    hello(name), '',
    `${theirs(role)} starts in ${minutes} minutes.`, '',
    ...lessonLines(args),
    '',
    'Ailernova',
  ].join('\n')

  const html = layout([
    p(hello(name)),
    p(`<strong>${theirs(role)} starts in ${minutes} minutes.</strong>`),
    detailBox(lessonRows(args)),
    joinBlock(joinUrl, 'Join now'),
    p('Ailernova'),
  ].join('\n'))

  return { subject: `Starting in ${minutes} minutes — ${what}`, text, html }
}

// ─── 3. Moved ────────────────────────────────────────────────────────────────
//
// The old time is stated as well as the new one. A message that gives only the new
// time leaves the reader unsure whether it is a change or a duplicate of the booking
// they already have — and that doubt is what produces a missed class.

// When the teacher moved it themselves, the student and parents are told so, with the
// teacher's reason; the teacher's own copy just confirms it. The reason is the teacher's
// free text, so it is escaped before it goes into the HTML.
const escHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function sessionRescheduled(args) {
  const { role, name, startsAt, durationMin, joinUrl, previousStartsAt, reason, movedByRole, movedByName } = args
  const what = counterpart(role, args)
  const w = when(startsAt, durationMin)
  const was = previousStartsAt ? `${istDate(previousStartsAt)}, ${istTime(previousStartsAt)} (IST)` : null
  const byTeacher = movedByRole === 'teacher'
  const why = typeof reason === 'string' && reason.trim() ? reason.trim() : null
  const headline = byTeacher && role !== 'teacher'
    ? `${theirs(role)} has been moved by ${movedByName || 'the teacher'}.`
    : byTeacher ? 'You moved this class. Here are the new details.' : `${theirs(role)} has been moved.`

  const text = [
    hello(name), '',
    headline, '',
    ...(was ? [`Was: ${was}`] : []),
    ...lessonLines(args),
    ...(why ? [`Reason: ${why}`] : []),
    '',
    'The earlier reminder has been cancelled. You will get a new one 10 minutes before the new time.', '',
    'Ailernova',
  ].join('\n')

  const html = layout([
    p(hello(name)),
    p(byTeacher ? escHtml(headline) : headline),
    detailBox([
      ...(was ? [['Was', `<span style="text-decoration:line-through;color:#8a8a94;">${was}</span>`]] : []),
      ...lessonRows(args).filter(Boolean),
      ...(why ? [['Reason', escHtml(why)]] : []),
    ]),
    joinBlock(joinUrl, 'Join at the new time'),
    p('The earlier reminder has been cancelled. You will get a new one 10 minutes before the new time.'),
    p('Ailernova'),
  ].join('\n'))

  return { subject: `Class moved to ${shortDay(startsAt)} at ${istTime(startsAt)}`, text, html }
}

// ─── 4. Cancelled ────────────────────────────────────────────────────────────
//
// Carries no link. The room may still technically open, and offering it here would
// invite someone to sit in an empty call waiting for a person who is not coming.

function sessionCancelled(args) {
  const { role, name, startsAt, durationMin } = args
  const what = counterpart(role, args)
  const w = when(startsAt, durationMin)

  const text = [
    hello(name), '',
    `${theirs(role)} has been cancelled.`, '',
    ...lessonLines({ ...args, joinUrl: null }),
    '',
    role === 'teacher'
      ? 'Nothing is needed from you. The slot is free again.'
      : 'Nothing is needed from you. We will write again when a new time is set.', '',
    'Ailernova',
  ].join('\n')

  const html = layout([
    p(hello(name)),
    p(`${theirs(role)} has been cancelled.`),
    // No Meet link on a cancellation: the room may still open, and offering it would
    // send somebody to sit in an empty call. The time is struck through instead.
    detailBox(lessonRows({ ...args, joinUrl: null, strikeTime: true })),
    p(role === 'teacher'
      ? 'Nothing is needed from you. The slot is free again.'
      : 'Nothing is needed from you. We will write again when a new time is set.'),
    p('Ailernova'),
  ].join('\n'))

  return { subject: `Class cancelled — ${shortDay(startsAt)} at ${istTime(startsAt)}`, text, html }
}

// ─── 5. You have been paired ─────────────────────────────────────────────────
//
// Sent when an admin allocates a teacher to a student, BEFORE any lesson exists. It
// deliberately carries no link and no time, because there is no class yet — promising
// one here is how a parent ends up waiting on a Tuesday for something nobody booked.
//
// What it does carry is the other person's name. For a parent that is the whole point:
// they are being told who is teaching their child.

function allocationAssigned(args) {
  const { role, name, teacherName, studentName, studentClass, subject } = args
  const who = studentClass ? `${studentName} (Class ${studentClass})` : studentName

  const headline = role === 'teacher'
    ? `You are now ${studentName}'s ${subject} teacher.`
    : role === 'parent'
      ? `${teacherName} is now ${studentName}'s ${subject} teacher.`
      : `${teacherName} is now your ${subject} teacher.`

  // Same labels as a lesson email, minus the two facts that do not exist yet: there
  // is no time and no room until somebody books one. Keeping the labels identical is
  // what lets a reader recognise the second email as being about the first.
  const rows = [
    ['Teacher', teacherName],
    ['Student assigned', studentName],
    studentClass != null && studentClass !== '' ? ['Class', `Class ${studentClass}`] : null,
    ['Subject', subject],
  ].filter(Boolean)

  const next = role === 'teacher'
    ? 'Lessons will appear in your timetable once they are scheduled, and you will be emailed each one with the link.'
    : role === 'parent'
      ? 'You will be emailed when each lesson is booked, and again 10 minutes before it starts.'
      : 'You will be emailed when your lessons are booked, and again 10 minutes before each one starts.'

  const text = [
    hello(name), '',
    headline, '',
    ...rows.map(([k, v]) => `${k}: ${v}`), '',
    next, '',
    signText(role),
  ].join('\n')

  const html = layout([
    p(hello(name)),
    p(`<strong>${headline}</strong>`),
    detailBox(rows),
    p(next),
    p(sign(role)),
  ].join('\n'))

  // The subject line is written from the reader's side too. A parent is not the
  // student, so "your teacher is…" would be addressed to the wrong person in the one
  // line that shows in an inbox list.
  const line = role === 'teacher' ? `you are teaching ${studentName}`
    : role === 'parent' ? `${studentName}'s teacher is ${teacherName}`
      : `your teacher is ${teacherName}`
  return { subject: `${subject} — ${line}`, text, html }
}

// kind → template, so the notification worker can dispatch on the row's own `kind`
// rather than carrying a switch that drifts out of step with the database.
const BY_KIND = {
  invite: sessionInvite,
  reminder: sessionReminder,
  rescheduled: sessionRescheduled,
  cancelled: sessionCancelled,
  allocated: allocationAssigned,
}

module.exports = {
  sessionInvite, sessionReminder, sessionRescheduled, sessionCancelled,
  allocationAssigned, BY_KIND,
}
