'use strict'

// The meeting room that belongs to one teacher–student pair.
//
// Swati and Aarav always meet at the same link. Swati and Rhea meet at a different one.
// That is the whole design, and it is what makes the link both learnable and private:
// learnable because it never changes, private because a room with exactly two people in
// its guest list cannot leak one child's lesson into another's.
//
// Minted on the pair's FIRST booking rather than when the pairing is created, so a
// pairing set up in advance does not leave a live room standing unused for weeks.
//
// The room comes from services/meeting, so MEET_PROVIDER decides what a room IS — a
// Jitsi room today, a Google Meet space once the Calendar credentials are in place —
// without a line changing here.

const db = require('../config/database')
const meeting = require('./meeting')
const { AppError } = require('../middleware/errorHandler')

// The allocation row for this pair and subject, if there is one.
async function findPairing(teacherId, studentId, subject) {
  const rows = await db.$queryRawUnsafe(
    `SELECT id::text AS id, subject, meeting_link AS link,
            meeting_provider AS provider, meeting_provider_ref AS ref
       FROM "teacher_students"
      WHERE "teacherId" = $1::uuid AND "studentId" = $2::uuid
        AND ($3::text IS NULL OR lower(subject) = lower($3))
      ORDER BY (meeting_link IS NULL), "addedAt"
      LIMIT 1`, teacherId, studentId, subject || null)
  return rows[0] || null
}

// The teacher as the room's guest list. Google Meet makes them co-host, and without a
// co-host in the room auto-recording never starts (see providers/googleMeet.js).
async function teacherGuest(teacherId) {
  if (!teacherId) return []
  const rows = await db.$queryRawUnsafe(
    `SELECT email, name FROM "users" WHERE id = $1::uuid LIMIT 1`, teacherId)
  const t = rows[0]
  return t && t.email ? [{ email: t.email, name: t.name, role: 'teacher' }] : []
}

// The pair's room, created on first use.
//
// Returns { link, provider, ref, created }. `created` lets a caller tell an operator
// that this pair's room was just set up, rather than silently handing back a link that
// did not exist a second ago.
//
// A pair with no allocation row still gets a room — a one-off lesson between two people
// who do not normally work together is legitimate — it just cannot be a PERMANENT one,
// because there is nowhere to keep it. That case returns created:true every time, which
// is honest: each such lesson really does get its own room.
async function getOrCreate({ teacherId, studentId, subject, title, startsAt, durationMin }) {
  if (!teacherId || !studentId) throw new AppError('A room needs both a teacher and a student', 422)

  const pairing = await findPairing(teacherId, studentId, subject)
  if (pairing && pairing.link) {
    return { link: pairing.link, provider: pairing.provider, ref: pairing.ref, created: false, pairingId: pairing.id }
  }

  const room = await meeting.createRoom({
    title: title || 'Ailernova lesson', startsAt, durationMin, guests: await teacherGuest(teacherId),
  })

  if (!pairing) {
    // No allocation to hang it on. The lesson still gets a room; it is simply not
    // reused, because there is no record that says these two people meet regularly.
    return { link: room.joinUrl, provider: room.provider, ref: room.providerRef || null, created: true, pairingId: null }
  }

  // WHERE meeting_link IS NULL makes this a compare-and-set. Two bookings for the same
  // new pair at the same instant both mint a room, but only one is stored and the loser
  // re-reads the winner's — otherwise a pair's "permanent" link would change under them
  // on a busy afternoon.
  const saved = await db.$queryRawUnsafe(
    `UPDATE "teacher_students"
        SET meeting_link = $2, meeting_provider = $3, meeting_provider_ref = $4, room_created_at = now()
      WHERE id = $1::uuid AND meeting_link IS NULL
      RETURNING meeting_link AS link, meeting_provider AS provider, meeting_provider_ref AS ref`,
    pairing.id, room.joinUrl, room.provider, room.providerRef || null)

  if (saved[0]) {
    // The apps read teacher_assignments.room_link, not this table. Mirror it, or the
    // student and teacher dashboards show a lesson with no way to join it.
    await mirrorRoom(teacherId, studentId, saved[0].link)
    return { link: saved[0].link, provider: saved[0].provider, ref: saved[0].ref, created: true, pairingId: pairing.id }
  }

  const again = await findPairing(teacherId, studentId, subject)
  return { link: again.link, provider: again.provider, ref: again.ref, created: false, pairingId: again.id }
}

// Copy a pair's room onto teacher_assignments, which is what /my-classes and
// /teaching/dashboard actually read. Scoped to the pair rather than the subject
// because that table has one row per subject and they share the pair's room.
async function mirrorRoom(teacherId, studentId, link) {
  if (!link) return
  try {
    await db.$executeRawUnsafe(
      `UPDATE "teacher_assignments" SET room_link = $3, updated_at = now()
        WHERE teacher_id = $1::uuid AND student_id = $2::uuid AND status = 'active'`,
      teacherId, studentId, link)
  } catch (e) {
    // Never fail a booking over the mirror: the lesson and its room are already real.
    console.warn('[pairRoom] could not mirror the room onto teacher_assignments: ' + e.message)
  }
}

// Replace a pair's room. The reason to do this is that the link reached someone outside
// the pair.
//
// Past lessons keep the link they were given: those rows record where a lesson actually
// happened, and rewriting them would make a leak harder to investigate rather than
// easier. UPCOMING lessons are re-pointed, because those have not happened yet and
// leaving them on a leaked link is the whole thing we are fixing.
async function rotate(pairingId) {
  const rows = await db.$queryRawUnsafe(
    `SELECT ts.id::text AS id, ts."teacherId"::text AS "teacherId", ts."studentId"::text AS "studentId",
            ts.subject, ts.meeting_link AS link, t.name AS "teacherName", s.name AS "studentName"
       FROM "teacher_students" ts
       JOIN "users" t ON t.id = ts."teacherId"
       JOIN "users" s ON s.id = ts."studentId"
      WHERE ts.id = $1::uuid LIMIT 1`, pairingId)
  const pair = rows[0]
  if (!pair) throw new AppError('Pairing not found', 404)

  const room = await meeting.createRoom({
    title: `${pair.subject} — ${pair.teacherName} & ${pair.studentName}`,
    guests: await teacherGuest(pair.teacherId),
  })

  await db.$executeRawUnsafe(
    `UPDATE "teacher_students"
        SET meeting_link = $2, meeting_provider = $3, meeting_provider_ref = $4, room_created_at = now()
      WHERE id = $1::uuid`,
    pairingId, room.joinUrl, room.provider, room.providerRef || null)

  await mirrorRoom(pair.teacherId, pair.studentId, room.joinUrl)

  const moved = await db.$executeRawUnsafe(
    `UPDATE "sessions"
        SET meeting_link = $4, meeting_provider = $5, meeting_provider_ref = $6, updated_at = now()
      WHERE teacher_id = $1::uuid AND student_id = $2::uuid
        AND deleted_at IS NULL AND status = 'scheduled' AND starts_at > now()
        AND meeting_link IS NOT DISTINCT FROM $3`,
    pair.teacherId, pair.studentId, pair.link,
    room.joinUrl, room.provider, room.providerRef || null)

  return { pairingId, link: room.joinUrl, previousLink: pair.link || null, upcomingRepointed: moved }
}

module.exports = { getOrCreate, rotate, findPairing, mirrorRoom, teacherGuest }
