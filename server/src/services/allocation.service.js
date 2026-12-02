'use strict'

// Who teaches whom, for which subject.
//
// 1:1 tuition means the pairing is the product: Swati teaches Aarav Physics, Neha
// teaches the same Aarav Maths. Storing it once, rather than re-picking a teacher on
// every booking, is what lets the scheduler fill the teacher in automatically and what
// stops a weekly class quietly drifting to a different person.
//
// The rows live in teacher_students, which already existed as a flat roster;
// session_one_to_one.sql added `subject` to its key so the same pair can appear once
// per subject.
//
// Identity is by user id, but a person may be named by EMAIL at every edge — an admin
// typing a pairing in, a CSV import, an ops script. Email is what people actually have
// to hand, so resolve() accepts either and always stores the id.

const db = require('../config/database')
const { AppError } = require('../middleware/errorHandler')

const norm = (s) => String(s || '').trim()
const normSubject = (s) => norm(s)
const normEmail = (s) => norm(s).toLowerCase()

// users.grade is free text — "Class 8", "8", "11", sometimes blank — while
// sessions.class_level is an integer. parseInt('Class 8') is NaN, which Postgres
// rejects outright, so pull the digits out rather than trusting the string's shape.
// Anything with no number in it is honestly unknown, and null says so.
const gradeNum = (g) => {
  const m = String(g == null ? '' : g).match(/\d+/)
  if (!m) return null
  const n = parseInt(m[0], 10)
  return Number.isInteger(n) && n >= 1 && n <= 12 ? n : null
}

// Find one person by id or email, and insist they are the kind of person expected.
//
// The account_type check is not ceremony: pairing a student as the teacher produces a
// session that mails the wrong person the wrong message, and the mistake is invisible
// until someone reads the mail. Better to refuse at the point of entry.
async function resolveUser({ id, email }, expectType) {
  const byId = norm(id)
  const byEmail = normEmail(email)
  if (!byId && !byEmail) throw new AppError(`A ${expectType} id or email is required`, 422)

  const rows = byId
    ? await db.$queryRawUnsafe(
        `SELECT id::text AS id, name, email, account_type, grade AS class_level
           FROM "users" WHERE id = $1::uuid AND deleted_at IS NULL LIMIT 1`, byId)
    : await db.$queryRawUnsafe(
        `SELECT id::text AS id, name, email, account_type, grade AS class_level
           FROM "users" WHERE lower(email) = $1 AND deleted_at IS NULL LIMIT 1`, byEmail)

  const u = rows[0]
  if (!u) throw new AppError(`No ${expectType} found for ${byId || byEmail}`, 404)
  if (expectType && u.account_type !== expectType) {
    throw new AppError(`${u.email} is a ${u.account_type || 'user'}, not a ${expectType}`, 422)
  }
  // Normalised here, once, so every caller gets a number or null and none of them has
  // to know that the column underneath is prose.
  u.class_level = gradeNum(u.class_level)
  return u
}

// The lookup every booking makes: given this student and this subject, who teaches it?
//
// Returns null rather than throwing when there is no pairing, because "not allocated
// yet" is an ordinary state the admin screen should explain, not an error.
async function teacherFor(studentId, subject) {
  const rows = await db.$queryRawUnsafe(
    `SELECT u.id::text AS id, u.name, u.email, ts.subject
       FROM "teacher_students" ts
       JOIN "users" u ON u.id = ts."teacherId"
      WHERE ts."studentId" = $1::uuid
        AND lower(ts.subject) = lower($2)
        AND u.deleted_at IS NULL
      LIMIT 1`, studentId, normSubject(subject))
  return rows[0] || null
}

// Everything allocated, newest first, with both sides resolved. This is the admin
// screen's list, so it carries names and emails rather than bare ids — an operator
// cannot check a pairing they can only see as two UUIDs.
async function list({ studentId, teacherId, subject } = {}) {
  const conds = ['t.deleted_at IS NULL', 's.deleted_at IS NULL']
  const p = []; const bind = (v) => { p.push(v); return `$${p.length}` }
  if (studentId) conds.push(`ts."studentId" = ${bind(studentId)}::uuid`)
  if (teacherId) conds.push(`ts."teacherId" = ${bind(teacherId)}::uuid`)
  if (subject) conds.push(`lower(ts.subject) = lower(${bind(normSubject(subject))})`)

  return db.$queryRawUnsafe(
    `SELECT ts.id::text          AS id,
            ts.subject,
            ts."addedAt"         AS "addedAt",
            ts.meeting_link      AS "meetingLink",
            ts.meeting_provider  AS "meetingProvider",
            t.id::text           AS "teacherId",
            t.name               AS "teacherName",
            t.email              AS "teacherEmail",
            s.id::text           AS "studentId",
            s.name               AS "studentName",
            s.email              AS "studentEmail",
            s.grade              AS "studentClass"
       FROM "teacher_students" ts
       JOIN "users" t ON t.id = ts."teacherId"
       JOIN "users" s ON s.id = ts."studentId"
      WHERE ${conds.join(' AND ')}
      ORDER BY ts."addedAt" DESC`, ...p)
}

// Create or confirm one pairing. Idempotent: allocating the same trio twice is a
// no-op rather than an error, because the honest answer to "allocate Swati to Aarav
// for Physics" when that is already true is "yes, it is".
async function allocate({ teacher, student, subject }) {
  const subj = normSubject(subject)
  if (!subj) throw new AppError('A subject is required — a pairing without one cannot be looked up at booking time', 422)

  const t = await resolveUser(teacher, 'teacher')
  const s = await resolveUser(student, 'student')

  const rows = await db.$queryRawUnsafe(
    `INSERT INTO "teacher_students" (id, "teacherId", "studentId", subject, "addedAt")
     VALUES (gen_random_uuid(), $1::uuid, $2::uuid, $3, now())
     ON CONFLICT ("teacherId", "studentId", subject) DO UPDATE SET subject = EXCLUDED.subject
     RETURNING id::text AS id`, t.id, s.id, subj)

  // KEEP teacher_assignments IN STEP.
  //
  // Two tables describe the same fact, from two branches that landed together:
  // teacher_students (written here, by Schedule Call) and teacher_assignments (read by
  // the student and teacher apps). Nothing in the codebase ever wrote the second one —
  // only a demo-seed script — so the dashboards read an empty table and showed nothing,
  // however many pairings an admin made.
  //
  // Writing both is not the end state; one of them should be retired deliberately. But
  // it is the honest fix today, because the alternative is rewriting someone else's
  // shipped app screens to chase a rename.
  //
  // class_level is NOT NULL there, and users.grade is prose ("Class 8"), so a student
  // with no parsable grade cannot have a row — skipped rather than guessed, because a
  // wrong class puts a child in the wrong lesson.
  if (s.class_level != null) {
    await db.$executeRawUnsafe(
      `INSERT INTO "teacher_assignments" (student_id, teacher_id, class_level, subject, status)
       VALUES ($1::uuid, $2::uuid, $3, $4, 'active')
       ON CONFLICT DO NOTHING`,
      s.id, t.id, s.class_level, subj)
  }

  return {
    id: rows[0].id,
    subject: subj,
    teacher: { id: t.id, name: t.name, email: t.email },
    student: { id: s.id, name: s.name, email: s.email, classLevel: s.class_level },
  }
}

// Removing a pairing deliberately leaves past and future sessions alone. The classes
// already booked were real commitments; unallocating is a statement about what happens
// NEXT, and silently cancelling someone's Thursday class would be a surprise.
async function deallocate(id) {
  const n = await db.$executeRawUnsafe(`DELETE FROM "teacher_students" WHERE id = $1::uuid`, id)
  if (!n) throw new AppError('Allocation not found', 404)
  return { id, removed: true }
}

module.exports = { resolveUser, teacherFor, list, allocate, deallocate, gradeNum }
