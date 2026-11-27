'use strict'

const db = require('../config/database')
const { AppError } = require('../middleware/errorHandler')

const num = (v) => (typeof v === 'bigint' ? Number(v) : v)
const KINDS = ['online_test', 'practice', 'reading']

// ─── Roster ──────────────────────────────────────────────────────────────────

async function listRoster(teacherId) {
  const rows = await db.$queryRawUnsafe(
    `SELECT u.id, u.name, u.email, u.grade, ts."addedAt",
            (SELECT count(*) FROM "assignment_students" a
              WHERE a."studentId" = u.id AND a."completedAt" IS NULL)::int AS "openCount"
       FROM "teacher_students" ts
       JOIN "users" u ON u.id = ts."studentId"
      WHERE ts."teacherId" = $1::uuid AND u.is_deleted IS NOT TRUE
      ORDER BY u.name`, teacherId)
  return rows.map((r) => ({ ...r, openCount: num(r.openCount) }))
}

// Added by email, because that is the only identifier a teacher reliably has — they
// do not know a student's internal id, and names are not unique.
async function addToRoster(teacherId, email) {
  const clean = String(email || '').trim().toLowerCase()
  if (!clean) throw new AppError('An email address is required', 400)

  const found = await db.$queryRawUnsafe(
    `SELECT id, name, email, account_type FROM "users"
      WHERE lower(email) = $1 AND is_deleted IS NOT TRUE LIMIT 1`, clean)
  const student = found && found[0]
  if (!student) throw new AppError('No student found with that email address', 404)
  if (String(student.id) === String(teacherId)) {
    throw new AppError('You cannot add yourself to your own roster', 400)
  }
  // A parent or another teacher has no homework view, so adding one would create a
  // row whose assignments nobody could ever see. Reject it rather than fail quietly.
  const type = String(student.account_type || '').toLowerCase()
  if (type && type !== 'student') {
    throw new AppError(`That account is a ${type}, not a student`, 400)
  }

  await db.$queryRawUnsafe(
    `INSERT INTO "teacher_students" ("teacherId", "studentId") VALUES ($1::uuid, $2::uuid)
     ON CONFLICT ("teacherId", "studentId") DO NOTHING`, teacherId, student.id)
  return { id: student.id, name: student.name, email: student.email }
}

async function removeFromRoster(teacherId, studentId) {
  // Their assignment history is deliberately left alone — removing a student from a
  // roster is not a reason to erase work they already did.
  await db.$queryRawUnsafe(
    `DELETE FROM "teacher_students" WHERE "teacherId" = $1::uuid AND "studentId" = $2::uuid`,
    teacherId, studentId)
  return { removed: true }
}

// ─── Creating an assignment ──────────────────────────────────────────────────

async function createAssignment(teacherId, body) {
  const title = String((body && body.title) || '').trim()
  const kind = String((body && body.kind) || '').trim()
  if (!title) throw new AppError('A title is required', 400)
  if (!KINDS.includes(kind)) throw new AppError(`kind must be one of: ${KINDS.join(', ')}`, 400)

  const studentIds = Array.isArray(body.studentIds) ? [...new Set(body.studentIds.map(String))] : []
  if (!studentIds.length) throw new AppError('Choose at least one student', 400)

  // Only students actually on this teacher's roster. Without this check a teacher
  // could set work for any user id they could guess.
  const mine = await db.$queryRawUnsafe(
    `SELECT "studentId"::text AS id FROM "teacher_students"
      WHERE "teacherId" = $1::uuid AND "studentId" = ANY($2::uuid[])`, teacherId, studentIds)
  const allowed = mine.map((r) => r.id)
  if (!allowed.length) throw new AppError('None of those students are on your roster', 400)

  // Validate the target exists, so an assignment can never point at a test or chapter
  // that was removed between the teacher picking it and pressing save.
  let otTestId = null, chapterId = null, sectionType = null
  if (kind === 'online_test') {
    otTestId = Number(body.otTestId)
    if (!Number.isFinite(otTestId)) throw new AppError('Choose a test', 400)
    const t = await db.$queryRawUnsafe('SELECT id FROM "ot_tests" WHERE id = $1 LIMIT 1', otTestId)
    if (!t.length) throw new AppError('That test no longer exists', 404)
  } else if (kind === 'practice') {
    chapterId = Number(body.chapterId)
    sectionType = String(body.sectionType || '').trim()
    if (!Number.isFinite(chapterId) || !sectionType) throw new AppError('Choose a chapter and a section', 400)
    const s = await db.$queryRawUnsafe(
      `SELECT 1 FROM "sections" WHERE chapter_id = $1 AND type_key = $2 LIMIT 1`, chapterId, sectionType)
    if (!s.length) throw new AppError('That chapter has nothing in that section', 404)
  }

  const created = await db.$queryRawUnsafe(
    `INSERT INTO "assignments"
       ("teacherId", "title", "instructions", "kind", "otTestId", "chapterId", "sectionType", "dueAt")
     VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id::text AS id`,
    teacherId, title, (body.instructions || '').trim() || null, kind,
    otTestId, chapterId, sectionType, body.dueAt ? new Date(body.dueAt) : null)
  const assignmentId = created[0].id

  await db.$queryRawUnsafe(
    `INSERT INTO "assignment_students" ("assignmentId", "studentId")
     SELECT $1::uuid, x FROM unnest($2::uuid[]) AS x
     ON CONFLICT ("assignmentId", "studentId") DO NOTHING`, assignmentId, allowed)

  return { id: assignmentId, assigned: allowed.length, skipped: studentIds.length - allowed.length }
}

// ─── Reading assignments back ────────────────────────────────────────────────

// One shared SELECT for the target's human name, so the teacher list, the teacher
// detail and the student's homework all describe an assignment the same way.
const TARGET_SQL = `
  CASE a."kind"
    WHEN 'online_test' THEN (SELECT t.name FROM "ot_tests" t WHERE t.id = a."otTestId")
    WHEN 'practice'    THEN (SELECT c.name FROM "chapters" c WHERE c.id = a."chapterId")
    ELSE NULL
  END AS "targetName"`

async function listAssignments(teacherId) {
  const rows = await db.$queryRawUnsafe(
    `SELECT a.id::text AS id, a.title, a.instructions, a.kind, a."dueAt", a."createdAt",
            a."otTestId", a."chapterId", a."sectionType", ${TARGET_SQL},
            count(s.id)::int AS "assignedCount",
            count(s."completedAt")::int AS "doneCount"
       FROM "assignments" a
       LEFT JOIN "assignment_students" s ON s."assignmentId" = a.id
      WHERE a."teacherId" = $1::uuid AND a."archivedAt" IS NULL
      GROUP BY a.id
      ORDER BY a."createdAt" DESC`, teacherId)
  return rows.map((r) => ({
    ...r, otTestId: num(r.otTestId), chapterId: num(r.chapterId),
    assignedCount: num(r.assignedCount), doneCount: num(r.doneCount),
  }))
}

async function getAssignment(teacherId, assignmentId) {
  const head = await db.$queryRawUnsafe(
    `SELECT a.id::text AS id, a.title, a.instructions, a.kind, a."dueAt", a."createdAt",
            a."otTestId", a."chapterId", a."sectionType", ${TARGET_SQL}
       FROM "assignments" a
      WHERE a.id = $1::uuid AND a."teacherId" = $2::uuid LIMIT 1`, assignmentId, teacherId)
  if (!head.length) throw new AppError('Assignment not found', 404)

  const students = await db.$queryRawUnsafe(
    `SELECT u.id::text AS id, u.name, u.email, s."completedAt", s."score", s."total"
       FROM "assignment_students" s
       JOIN "users" u ON u.id = s."studentId"
      WHERE s."assignmentId" = $1::uuid
      ORDER BY (s."completedAt" IS NULL) DESC, u.name`, assignmentId)

  const a = head[0]
  return {
    ...a, otTestId: num(a.otTestId), chapterId: num(a.chapterId),
    students: students.map((s) => ({ ...s, score: num(s.score), total: num(s.total) })),
  }
}

async function archiveAssignment(teacherId, assignmentId) {
  const r = await db.$queryRawUnsafe(
    `UPDATE "assignments" SET "archivedAt" = now()
      WHERE id = $1::uuid AND "teacherId" = $2::uuid AND "archivedAt" IS NULL
      RETURNING id`, assignmentId, teacherId)
  if (!r.length) throw new AppError('Assignment not found', 404)
  return { archived: true }
}

// ─── The student's side ──────────────────────────────────────────────────────

// Completion is recorded, not inferred on every read — but an online test the
// student has already sat should not still read "to do" just because they never
// came back to the homework screen. So before listing, close out any online-test
// assignment that has a matching attempt, and carry the score across.
async function syncCompletions(studentId) {
  // The match is computed in a subquery rather than a LATERAL joined straight onto
  // the UPDATE: Postgres does not let the row being updated be referenced from the
  // FROM clause, so `s` has to be re-selected inside as `s2`.
  //
  // The FIRST attempt on or after the assignment was set, not the best or latest —
  // homework asks what they did when they were told to, and a later retake should
  // not quietly rewrite the mark the teacher saw.
  await db.$queryRawUnsafe(
    `UPDATE "assignment_students" s
        SET "completedAt" = m."created_at", "score" = m."score", "total" = m."total"
       FROM (
         SELECT s2.id AS sid, att."created_at", att."score", att."total"
           FROM "assignment_students" s2
           JOIN "assignments" a ON a.id = s2."assignmentId"
           CROSS JOIN LATERAL (
             SELECT o."created_at", o."score", o."total"
               FROM "ot_attempts" o
              WHERE o."user_id" = s2."studentId"
                AND o."ot_test_id" = a."otTestId"
                AND o."created_at" >= s2."assignedAt"
              ORDER BY o."created_at" ASC LIMIT 1
           ) att
          WHERE s2."studentId" = $1::uuid
            AND s2."completedAt" IS NULL
            AND a."kind" = 'online_test'
       ) m
      WHERE s.id = m.sid`, studentId)
}

async function listHomework(studentId) {
  await syncCompletions(studentId)
  const rows = await db.$queryRawUnsafe(
    `SELECT s.id::text AS id, a.id::text AS "assignmentId", a.title, a.instructions, a.kind,
            a."dueAt", a."otTestId", a."chapterId", a."sectionType", ${TARGET_SQL},
            s."assignedAt", s."completedAt", s."score", s."total",
            t.name AS "teacherName",
            (SELECT sub.slug FROM "chapters" c JOIN "subjects" sub ON sub.id = c.subject_id
              WHERE c.id = a."chapterId") AS "subjectSlug",
            (SELECT c.slug FROM "chapters" c WHERE c.id = a."chapterId") AS "chapterSlug",
            (SELECT c.class_level FROM "chapters" c WHERE c.id = a."chapterId") AS "classLevel"
       FROM "assignment_students" s
       JOIN "assignments" a ON a.id = s."assignmentId"
       JOIN "users" t ON t.id = a."teacherId"
      WHERE s."studentId" = $1::uuid AND a."archivedAt" IS NULL
      ORDER BY (s."completedAt" IS NULL) DESC, a."dueAt" NULLS LAST, a."createdAt" DESC`,
    studentId)
  return rows.map((r) => ({
    ...r, otTestId: num(r.otTestId), chapterId: num(r.chapterId),
    score: num(r.score), total: num(r.total), classLevel: num(r.classLevel),
  }))
}

// For reading and practice there is nothing to grade, so the student says when it is
// done. Guarded on studentId: nobody can complete someone else's homework.
async function markDone(studentId, assignmentId) {
  const r = await db.$queryRawUnsafe(
    `UPDATE "assignment_students" SET "completedAt" = now()
      WHERE "assignmentId" = $1::uuid AND "studentId" = $2::uuid AND "completedAt" IS NULL
      RETURNING id`, assignmentId, studentId)
  if (!r.length) throw new AppError('Assignment not found, or already done', 404)
  return { done: true }
}

module.exports = {
  listRoster, addToRoster, removeFromRoster,
  createAssignment, listAssignments, getAssignment, archiveAssignment,
  listHomework, markDone, syncCompletions,
}
