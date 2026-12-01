'use strict'

// Who is waiting in a lesson, and what to tell the other side.
//
// Read the header of prisma/sql/session_presence.sql first: this knows who pressed
// JOIN in an Ailernova app, NOT who is inside the Jitsi room. Everything below is
// written to be useful while being wrong in the safe direction — it may fail to notice
// someone who joined from their email, but it never claims somebody is there who isn't.

const db = require('../config/database')
const { AppError } = require('../middleware/errorHandler')

// Three missed 30-second heartbeats. See the note at the bottom of the migration.
const LIVE_WINDOW_SEC = 90

// How far either side of the start time the lobby is considered open. Before this, a
// student pressing Join is early rather than waiting; after it, the lesson is over and
// "your teacher hasn't joined" would be nonsense.
const LOBBY_OPENS_MIN = 15
const LOBBY_CLOSES_MIN = 15

async function loadSession(sessionId) {
  const rows = await db.$queryRawUnsafe(
    `SELECT s.id::text AS id, s.title, s.subject, s.starts_at, s.ends_at, s.duration_min,
            s.status, s.meeting_link,
            s.teacher_id::text AS teacher_id, COALESCE(t.name, s.teacher_name) AS teacher_name,
            s.student_id::text AS student_id, st.name AS student_name
       FROM "sessions" s
       LEFT JOIN "users" t  ON t.id = s.teacher_id
       LEFT JOIN "users" st ON st.id = s.student_id
      WHERE s.id = $1::uuid AND s.deleted_at IS NULL LIMIT 1`, sessionId)
  return rows[0] || null
}

// Which side of this lesson the caller is on. Returns null for someone with no business
// here, which the controller turns into a 403 — a lesson's lobby is two people's
// business, and a third watching who is waiting is a privacy leak, not a feature.
function roleIn(session, user) {
  const id = String(user.id)
  if (session.teacher_id === id) return 'teacher'
  if (session.student_id === id) return 'student'
  if (String(user.role || '').toUpperCase() === 'ADMIN') return 'admin'
  return null
}

// Mark the caller present, and refresh the clock. Called when Join is pressed and then
// every 30 seconds while the lesson screen is open.
//
// left_at is cleared on the way in: pressing Join again after leaving means you are
// back, and a stale left_at would keep you invisible for the rest of the lesson.
async function heartbeat(sessionId, user) {
  const session = await loadSession(sessionId)
  if (!session) throw new AppError('Session not found', 404)
  const role = roleIn(session, user)
  if (!role) throw new AppError('This is not your lesson', 403)

  await db.$executeRawUnsafe(
    `INSERT INTO "session_presence" (session_id, user_id, role, first_seen_at, last_seen_at)
     VALUES ($1::uuid, $2::uuid, $3, now(), now())
     ON CONFLICT (session_id, user_id)
     DO UPDATE SET last_seen_at = now(), left_at = NULL`,
    sessionId, user.id, role)

  return state(sessionId, user, session)
}

// Deliberately leaving. Different from going quiet: the other side can be told at once
// rather than waiting out the 90-second window.
async function leave(sessionId, user) {
  const session = await loadSession(sessionId)
  if (!session) throw new AppError('Session not found', 404)
  if (!roleIn(session, user)) throw new AppError('This is not your lesson', 403)
  await db.$executeRawUnsafe(
    `UPDATE "session_presence" SET left_at = now() WHERE session_id = $1::uuid AND user_id = $2::uuid`,
    sessionId, user.id)
  return state(sessionId, user, session)
}

// What each app polls. Returns both sides' presence plus the single line to show.
async function state(sessionId, user, preloaded) {
  const session = preloaded || await loadSession(sessionId)
  if (!session) throw new AppError('Session not found', 404)
  const role = roleIn(session, user)
  if (!role) throw new AppError('This is not your lesson', 403)

  const rows = await db.$queryRawUnsafe(
    `SELECT role, user_id::text AS user_id,
            (left_at IS NULL AND last_seen_at > now() - make_interval(secs => $2::float)) AS present,
            first_seen_at, last_seen_at, left_at
       FROM "session_presence" WHERE session_id = $1::uuid`,
    sessionId, LIVE_WINDOW_SEC)

  const find = (r) => rows.find((x) => x.role === r) || null
  const teacher = find('teacher')
  const student = find('student')

  const start = new Date(session.starts_at).getTime()
  const now = Date.now()
  const lobbyOpen = session.status === 'scheduled'
    && now >= start - LOBBY_OPENS_MIN * 60000
    && now <= start + (session.duration_min || 60) * 60000 + LOBBY_CLOSES_MIN * 60000

  const teacherPresent = !!(teacher && teacher.present)
  const studentPresent = !!(student && student.present)

  // The one line each side sees. Phrased as what WE have observed, never as fact about
  // the room — because somebody who joined from their email is in the call and absent
  // from this table, and telling a student "your teacher hasn't joined" when they have
  // is worse than saying nothing.
  let notice = null
  if (lobbyOpen) {
    if (role === 'student' && !teacherPresent) {
      notice = {
        tone: 'wait',
        title: 'Waiting for your teacher',
        message: `We haven't seen ${session.teacher_name || 'your teacher'} join yet. Stay in the room — they may already be on their way, and you'll see them as soon as they arrive.`,
      }
    } else if (role === 'student' && teacherPresent) {
      notice = { tone: 'ready', title: `${session.teacher_name || 'Your teacher'} has joined`, message: 'Go ahead and join the room.' }
    } else if (role === 'teacher' && studentPresent) {
      notice = {
        tone: 'urgent',
        title: `${session.student_name || 'Your student'} is waiting for you`,
        message: `${session.student_name || 'They'} pressed Join${student && student.first_seen_at ? ' ' + agoText(student.first_seen_at) : ''}. Please join the room.`,
      }
    } else if (role === 'teacher' && !studentPresent) {
      notice = { tone: 'wait', title: 'No student yet', message: `We haven't seen ${session.student_name || 'your student'} join yet.` }
    }
  }

  return {
    sessionId: session.id,
    role,
    lobbyOpen,
    startsAt: session.starts_at,
    meetingLink: session.meeting_link,
    teacher: { name: session.teacher_name, present: teacherPresent, firstSeenAt: teacher ? teacher.first_seen_at : null },
    student: { name: session.student_name, present: studentPresent, firstSeenAt: student ? student.first_seen_at : null },
    notice,
    // Said out loud in the payload so no client ever treats this as room truth.
    basis: 'who pressed Join in an Ailernova app; the meeting room itself is not observable',
  }
}

function agoText(ts) {
  const mins = Math.floor((Date.now() - new Date(ts).getTime()) / 60000)
  if (mins < 1) return 'just now'
  if (mins === 1) return '1 minute ago'
  return `${mins} minutes ago`
}

// Lessons starting soon or running now, for the caller. This is what a teacher's app
// polls when it is NOT on a lesson screen — it is how "your student is waiting" can
// reach a teacher who has not opened the lesson yet, which is the whole point.
async function waitingFor(user) {
  const rows = await db.$queryRawUnsafe(
    `SELECT s.id::text AS id, s.title, s.subject, s.starts_at, s.meeting_link,
            CASE WHEN s.teacher_id = $1::uuid THEN 'teacher' ELSE 'student' END AS my_role,
            st.name AS student_name, COALESCE(t.name, s.teacher_name) AS teacher_name,
            EXISTS (
              SELECT 1 FROM "session_presence" p
               WHERE p.session_id = s.id AND p.role = 'student'
                 AND p.left_at IS NULL AND p.last_seen_at > now() - make_interval(secs => $2::float)
            ) AS student_present,
            EXISTS (
              SELECT 1 FROM "session_presence" p
               WHERE p.session_id = s.id AND p.role = 'teacher'
                 AND p.left_at IS NULL AND p.last_seen_at > now() - make_interval(secs => $2::float)
            ) AS teacher_present
       FROM "sessions" s
       LEFT JOIN "users" st ON st.id = s.student_id
       LEFT JOIN "users" t  ON t.id  = s.teacher_id
      WHERE s.deleted_at IS NULL AND s.status = 'scheduled'
        AND (s.teacher_id = $1::uuid OR s.student_id = $1::uuid)
        AND s.starts_at BETWEEN now() - make_interval(mins => $3::int) AND now() + make_interval(mins => $4::int)
      ORDER BY s.starts_at`,
    user.id, LIVE_WINDOW_SEC, (60 + LOBBY_CLOSES_MIN), LOBBY_OPENS_MIN)

  return rows.map((r) => ({
    sessionId: r.id,
    title: r.title,
    subject: r.subject,
    startsAt: r.starts_at,
    meetingLink: r.meeting_link,
    role: r.my_role,
    // The flag each app acts on: a teacher is told only about a waiting student, and a
    // student only about an arrived teacher. Neither is told about themselves.
    otherSideWaiting: r.my_role === 'teacher' ? !!r.student_present : !!r.teacher_present,
    otherSideName: r.my_role === 'teacher' ? r.student_name : r.teacher_name,
  }))
}

module.exports = { heartbeat, leave, state, waitingFor, LIVE_WINDOW_SEC }
