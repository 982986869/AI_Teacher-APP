'use strict'

// The mail around a 1:1 class: who gets told what, and when.
//
// Nothing here sends mail inline. Every message becomes a row in session_notifications
// first, and a worker drains the queue. That indirection buys three things an inline
// send cannot:
//
//   1. A reminder due in six days needs somewhere to wait. A setTimeout does not
//      survive a deploy; a row does.
//   2. Saving a class must not fail because SMTP is briefly down. The booking is the
//      valuable act; the mail is a consequence of it.
//   3. Rescheduling has to WITHDRAW the reminder it supersedes. You cannot un-send a
//      mail, but you can mark a pending row withdrawn — which is the whole reason the
//      reminder is not sent at booking time.
//
// Each class produces four rows: invite and reminder, to the student and to the
// teacher, separately addressed. Never one mail to both — see sessionMailTemplates.

const db = require('../config/database')
const { sendMail } = require('./mailer')
const { BY_KIND } = require('./sessionMailTemplates')

// How early the reminder goes. The spec says 10 minutes; env can move it without a
// deploy if that turns out to be too tight for people to actually open a laptop.
const REMINDER_MIN = parseInt(process.env.SESSION_REMINDER_MIN || '10', 10) || 10

// How many rows one drain claims. Small enough that a crash mid-batch re-sends little,
// large enough that a minute-by-minute cron keeps up with a normal day.
const BATCH = 50

// Give up after this many tries. Without a ceiling a permanently bad address is retried
// for ever, and the queue slowly fills with rows that can never succeed.
const MAX_ATTEMPTS = 5

// Every parent linked to this student, so both guardians hear about the lesson rather
// than whichever one happens to be stored first.
//
// Returns [] for a student with no linked parent, which is an ordinary state — an older
// student may have no parent account at all — and not a reason to fail a booking.
async function parentsFor(studentId) {
  if (!studentId) return []
  return db.$queryRawUnsafe(
    `SELECT u.id::text AS id, u.name, u.email
       FROM "parent_children" pc
       JOIN "users" u ON u.id = pc."parentId"
      WHERE pc."childId" = $1::uuid
        AND u.deleted_at IS NULL
        AND u.email IS NOT NULL`, studentId)
}

// The two people on a 1:1 class, with the addresses to write to. Read live from users
// rather than copied into the row: an address corrected after booking should be the one
// the reminder goes to.
async function partiesFor(sessionId) {
  const rows = await db.$queryRawUnsafe(
    `SELECT s.id::text          AS session_id,
            s.title, s.subject, s.starts_at, s.duration_min, s.meeting_link, s.status,
            s.class_level,
            st.id::text         AS student_id,
            st.name             AS student_name,
            st.email            AS student_email,
            te.id::text         AS teacher_id,
            COALESCE(te.name, s.teacher_name) AS teacher_name,
            te.email            AS teacher_email
       FROM "sessions" s
       LEFT JOIN "users" st ON st.id = s.student_id
       LEFT JOIN "users" te ON te.id = s.teacher_id
      WHERE s.id = $1::uuid AND s.deleted_at IS NULL
      LIMIT 1`, sessionId)
  return rows[0] || null
}

// The people to write to, each with the name to greet them by. One list rather than a
// fixed pair, because the number of parents is not fixed.
async function recipientsFor(s) {
  const out = []
  if (s.student_email) out.push({ role: 'student', userId: s.student_id, email: s.student_email, name: s.student_name })
  if (s.teacher_email) out.push({ role: 'teacher', userId: s.teacher_id, email: s.teacher_email, name: s.teacher_name })
  for (const p of await parentsFor(s.student_id)) {
    // A parent who IS the student's own account would otherwise be mailed twice.
    if (p.email && p.email !== s.student_email) {
      out.push({ role: 'parent', userId: p.id, email: p.email, name: p.name })
    }
  }
  return out
}

// Build the arguments a template takes, from the reader's side.
function argsFor(role, s, extra = {}) {
  return Object.assign({
    role,
    // The greeting name is overridden per row at send time for a parent, whose name is
    // neither the student's nor the teacher's.
    name: role === 'teacher' ? s.teacher_name : s.student_name,
    studentName: s.student_name,
    studentClass: s.class_level,
    teacherName: s.teacher_name,
    subject: s.subject || s.title,
    startsAt: s.starts_at,
    durationMin: s.duration_min,
    joinUrl: s.meeting_link,
    minutes: REMINDER_MIN,
  }, extra)
}

// ── Allocations ──────────────────────────────────────────────────────────────
//
// A pairing is news before any lesson exists: the teacher has picked up a student, and
// the parent is being told who teaches their child. Same recipients as a lesson, same
// queue, no link — because there is nothing to join yet.

async function allocationParties(allocationId) {
  const rows = await db.$queryRawUnsafe(
    `SELECT ts.id::text        AS allocation_id,
            ts.subject,
            t.id::text         AS teacher_id, t.name AS teacher_name, t.email AS teacher_email,
            s.id::text         AS student_id, s.name AS student_name, s.email AS student_email,
            s.grade            AS student_grade
       FROM "teacher_students" ts
       JOIN "users" t ON t.id = ts."teacherId"
       JOIN "users" s ON s.id = ts."studentId"
      WHERE ts.id = $1::uuid LIMIT 1`, allocationId)
  return rows[0] || null
}

// users.grade is prose ("Class 9"); the template wants a number or nothing.
const gradeNum = (g) => {
  const m = String(g == null ? '' : g).match(/\d+/)
  return m ? parseInt(m[0], 10) : null
}

async function onAllocated(allocationId) {
  const a = await allocationParties(allocationId)
  if (!a) return { ok: false, reason: 'allocation not found' }

  const people = []
  if (a.student_email) people.push({ role: 'student', userId: a.student_id, email: a.student_email })
  if (a.teacher_email) people.push({ role: 'teacher', userId: a.teacher_id, email: a.teacher_email })
  for (const p of await parentsFor(a.student_id)) {
    if (p.email && p.email !== a.student_email) people.push({ role: 'parent', userId: p.id, email: p.email })
  }
  if (!people.length) return { ok: false, reason: 'nobody has an email address' }

  const made = []
  for (const who of people) {
    const r = await db.$queryRawUnsafe(
      `INSERT INTO "session_notifications"
         (allocation_id, kind, channel, recipient_user_id, recipient_email, recipient_role, due_at, payload)
       VALUES ($1::uuid, 'allocated', 'email', $2::uuid, $3, $4, now(), '{}'::jsonb)
       ON CONFLICT DO NOTHING
       RETURNING id::text AS id`,
      allocationId, who.userId, who.email, who.role)
    made.push({ role: who.role, email: who.email, id: r[0] ? r[0].id : null })
  }
  kick()   // the pairing email is due now — send it, do not wait to be asked
  return { ok: true, kind: 'allocated', rows: made }
}

// ── Queueing ─────────────────────────────────────────────────────────────────

// One row per (kind, role). ON CONFLICT DO NOTHING is deliberate: pressing Save twice
// must not mail anyone twice, and the partial unique index below is what makes that
// true even when the two presses race.
async function enqueue(sessionId, kind, dueAt, payload = {}) {
  const s = await partiesFor(sessionId)
  if (!s) return { queued: 0, skipped: 'session not found' }

  const people = await recipientsFor(s)
  // Nobody to tell at all is worth reporting rather than returning quietly: it means a
  // lesson exists that no human will hear about, and the admin screen should say so.
  if (!people.length) return { kind, rows: [], skipped: 'nobody has an email address' }

  const made = []
  for (const who of people) {
    const r = await db.$queryRawUnsafe(
      `INSERT INTO "session_notifications"
         (session_id, kind, channel, recipient_user_id, recipient_email, recipient_role, due_at, payload)
       VALUES ($1::uuid, $2, 'email', $3::uuid, $4, $5, $6::timestamptz, $7::jsonb)
       ON CONFLICT DO NOTHING
       RETURNING id::text AS id`,
      sessionId, kind, who.userId, who.email, who.role,
      new Date(dueAt).toISOString(), JSON.stringify(payload))
    made.push({ role: who.role, email: who.email, id: r[0] ? r[0].id : null })
  }
  return { kind, rows: made }
}

// Booking: tell both now, and queue both reminders for REMINDER_MIN before the start.
//
// A class booked with less than that left on the clock gets its reminder due
// immediately rather than in the past — the next drain sends it, which is the honest
// behaviour for "your class starts in four minutes".
async function onBooked(sessionId) {
  const s = await partiesFor(sessionId)
  if (!s) return { ok: false, reason: 'session not found' }
  if (!s.meeting_link) return { ok: false, reason: 'no meeting link yet — nothing worth mailing' }

  const start = new Date(s.starts_at).getTime()
  const remindAt = new Date(Math.max(Date.now(), start - REMINDER_MIN * 60000))

  const invite = await enqueue(sessionId, 'invite', new Date())
  const reminder = await enqueue(sessionId, 'reminder', remindAt)
  kick()   // the invite is due now; the reminder waits for the cron
  return { ok: true, invite, reminder }
}

// Moved: the old reminder is now wrong, so withdraw it before queueing the new one.
// Withdrawn, not deleted — "why did nobody get a reminder" is a question asked about
// classes that moved, and the answer should be visible in the table.
//
// `extra` rides along to the template: { reason, movedByRole, movedByName } when a teacher
// moved their own lesson (the student is told who moved it and why).
async function onRescheduled(sessionId, previousStartsAt, extra = {}) {
  const s = await partiesFor(sessionId)
  if (!s) return { ok: false, reason: 'session not found' }

  // A move notice still waiting to go out (e.g. mail was down) describes a time that no
  // longer holds. Replace it rather than let the unique index keep the stale one — but
  // keep ITS "was" time: whoever is waiting for it never heard about the middle move.
  const [waiting] = await db.$queryRawUnsafe(
    `SELECT payload->>'previousStartsAt' AS was FROM "session_notifications"
      WHERE session_id = $1::uuid AND kind = 'rescheduled' AND status = 'pending' AND withdrawn_at IS NULL
        AND payload ? 'previousStartsAt'
      ORDER BY due_at LIMIT 1`, sessionId)
  const was = (waiting && waiting.was) || previousStartsAt

  await withdrawPending(sessionId, ['reminder', 'invite', 'rescheduled'])
  const start = new Date(s.starts_at).getTime()
  const remindAt = new Date(Math.max(Date.now(), start - REMINDER_MIN * 60000))

  const notice = await enqueue(sessionId, 'rescheduled', new Date(), { ...extra, previousStartsAt: was })
  const reminder = await enqueue(sessionId, 'reminder', remindAt)
  kick()   // "your class has moved" is useless late
  return { ok: true, notice, reminder }
}

// Cancelled: withdraw everything still pending FIRST. A reminder for a class that is
// not happening is worse than no mail at all.
async function onCancelled(sessionId) {
  await withdrawPending(sessionId, ['invite', 'reminder', 'rescheduled'])
  const notice = await enqueue(sessionId, 'cancelled', new Date())
  kick()   // the sooner somebody knows not to turn up, the better
  return { ok: true, notice }
}

// Only pending rows: one already sent cannot be recalled, and marking it withdrawn
// would be a lie about what the recipient has in their inbox.
async function withdrawPending(sessionId, kinds) {
  const n = await db.$executeRawUnsafe(
    `UPDATE "session_notifications"
        SET withdrawn_at = now(), status = 'withdrawn', updated_at = now()
      WHERE session_id = $1::uuid
        AND status = 'pending'
        AND withdrawn_at IS NULL
        AND kind = ANY($2::text[])`,
    sessionId, kinds)
  return { withdrawn: n }
}

// ── Draining ─────────────────────────────────────────────────────────────────

// Claim-then-send, never select-then-send. FOR UPDATE SKIP LOCKED means a second
// worker — or a cron firing again while this one is still going — takes different
// rows rather than the same ones, so nobody is mailed twice.
//
// attempts is incremented AT CLAIM, not after a failure. A row that crashes the
// process mid-send has already been counted, so it cannot be retried for ever.
async function claim(limit = BATCH) {
  return db.$queryRawUnsafe(
    `UPDATE "session_notifications" n
        SET status = 'claimed', claimed_at = now(), attempts = n.attempts + 1, updated_at = now()
       FROM (
         SELECT id FROM "session_notifications"
          WHERE status = 'pending'
            AND withdrawn_at IS NULL
            AND due_at <= now()
            AND attempts < $2
          ORDER BY due_at
          FOR UPDATE SKIP LOCKED
          LIMIT $1
       ) picked
      WHERE n.id = picked.id
      RETURNING n.id::text AS id, n.session_id::text AS session_id,
                n.allocation_id::text AS allocation_id, n.kind,
                n.recipient_email, n.recipient_role, n.recipient_user_id::text AS recipient_user_id,
                n.attempts, n.payload`,
    limit, MAX_ATTEMPTS)
}

async function markSent(id) {
  await db.$executeRawUnsafe(
    `UPDATE "session_notifications" SET status='sent', sent_at=now(), last_error=NULL, updated_at=now()
      WHERE id = $1::uuid`, id)
}

// Back to pending so the next drain retries it, unless it has run out of attempts —
// then it is 'failed' and stops consuming the queue. Either way the error is recorded,
// because "no mail arrived" is unanswerable without it.
async function markFailed(id, attempts, err) {
  const dead = attempts >= MAX_ATTEMPTS
  await db.$executeRawUnsafe(
    `UPDATE "session_notifications"
        SET status = $2, last_error = $3, updated_at = now()
      WHERE id = $1::uuid`,
    id, dead ? 'failed' : 'pending', String((err && err.message) || err).slice(0, 500))
}

// ── Sending without being asked ──────────────────────────────────────────────
//
// Queueing a row is not the same as sending it, and for anything due NOW the
// difference is invisible to the person waiting for the email. So every event that
// queues something immediate kicks a drain on its way out.
//
// Fire-and-forget on purpose. It is NOT awaited, because the admin pressing Allocate
// should not sit watching a spinner while SMTP negotiates — the pairing is saved, and
// the mail is a consequence of it.
//
// Coalesced, because generating a term of lessons queues dozens of rows in a loop and
// each one would otherwise start its own drain. One kick covers the burst.
//
// This does NOT replace the cron. Reminders are due minutes or days later and nothing
// in-process will be awake to notice; the cron is what sends those.
let kicking = false
function kick() {
  if (kicking) return
  kicking = true
  setTimeout(() => {
    drain()
      .then((out) => { if (out.sent) console.log('[sessionNotify] sent ' + out.sent + ' email(s)') })
      // Swallowed deliberately: an unhandled rejection here would take the process
      // down over an email. The row stays pending and the cron retries it.
      .catch((e) => console.warn('[sessionNotify] auto-drain failed: ' + e.message))
      .finally(() => { kicking = false })
  }, 200)
}

// sendMail reports failure as { ok: false } rather than throwing. Unchecked, a mail that
// never left would be marked sent and never retried.
async function sendOrThrow(mail) {
  const r = await sendMail(mail)
  if (!r || !r.ok) throw new Error((r && r.error) || 'mail not sent')
}

async function drain(limit = BATCH) {
  const rows = await claim(limit)
  const out = { claimed: rows.length, sent: 0, failed: 0, skipped: 0 }

  for (const row of rows) {
    try {
      // An allocation row is about two people, not about a class. It has no session to
      // read, no link to carry, and nothing to be skipped for.
      if (row.allocation_id) {
        const a = await allocationParties(row.allocation_id)
        if (!a) { await markFailed(row.id, MAX_ATTEMPTS, new Error('allocation no longer exists')); out.skipped += 1; continue }
        const name = row.recipient_role === 'teacher' ? a.teacher_name
          : row.recipient_role === 'parent' ? null
            : a.student_name
        const args = {
          role: row.recipient_role,
          name,
          teacherName: a.teacher_name,
          studentName: a.student_name,
          studentClass: gradeNum(a.student_grade),
          subject: a.subject,
        }
        if (row.recipient_role === 'parent' && row.recipient_user_id) {
          const [pu] = await db.$queryRawUnsafe(`SELECT name FROM "users" WHERE id = $1::uuid LIMIT 1`, row.recipient_user_id)
          if (pu && pu.name) args.name = pu.name
        }
        await sendOrThrow(Object.assign({ to: row.recipient_email }, BY_KIND.allocated(args)))
        await markSent(row.id)
        out.sent += 1
        continue
      }

      const s = await partiesFor(row.session_id)
      // The session was deleted, or lost its room, between queueing and now. Nothing
      // useful can be sent, and retrying will not change that.
      if (!s) { await markFailed(row.id, MAX_ATTEMPTS, new Error('session no longer exists')); out.skipped += 1; continue }
      if (row.kind !== 'cancelled' && !s.meeting_link) {
        await markFailed(row.id, MAX_ATTEMPTS, new Error('session has no meeting link')); out.skipped += 1; continue
      }

      const make = BY_KIND[row.kind]
      if (!make) { await markFailed(row.id, MAX_ATTEMPTS, new Error('unknown kind: ' + row.kind)); out.skipped += 1; continue }

      const extra = row.payload && typeof row.payload === 'object' ? row.payload : {}
      // A parent is greeted by their own name, which the session row does not carry.
      // Looked up per row rather than stored at queue time so a corrected name is the
      // one used, the same reasoning that keeps addresses out of the queued row.
      const args = argsFor(row.recipient_role, s, extra)
      if (row.recipient_role === 'parent' && row.recipient_user_id) {
        const [p] = await db.$queryRawUnsafe(
          `SELECT name FROM "users" WHERE id = $1::uuid LIMIT 1`, row.recipient_user_id)
        if (p && p.name) args.name = p.name
      }

      await sendOrThrow(Object.assign({ to: row.recipient_email }, make(args)))
      await markSent(row.id)
      out.sent += 1
    } catch (e) {
      await markFailed(row.id, row.attempts, e)
      out.failed += 1
      console.warn('[sessionNotify] ' + row.kind + ' to ' + row.recipient_email + ' failed: ' + e.message)
    }
  }
  return out
}

module.exports = {
  onBooked, onRescheduled, onCancelled, onAllocated, withdrawPending, drain, enqueue, kick,
  REMINDER_MIN, MAX_ATTEMPTS,
}
