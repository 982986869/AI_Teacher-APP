'use strict'

// Student read of live sessions — only active rows (scheduled/completed). Two kinds:
//   • class sessions: for the student's class (or class-agnostic) — what an admin
//     publishes in the Sessions manager. They have no student on the row;
//   • the student's OWN 1:1 lessons (sessions.student_id = the student) — what Schedule
//     Call books, and what a teacher moves. These carry the pair's room link and the
//     teacher's name, and are returned only to that student, never to the rest of the
//     class. A row meant for one student (audience 'one_to_one') is never treated as a
//     class session, even if its student was later removed.
// Cancelled / archived / soft-deleted never surface.

const db = require('../config/database')
const ApiResponse = require('../utils/ApiResponse')

// A 1:1 lesson is titled from the STUDENT's side ("Science with Ms. Rao"); the stored
// title is the teacher's or admin's view ("Science with Aarav").
const COLS = `s.id::text AS id,
  CASE WHEN s.student_id IS NOT NULL THEN COALESCE(NULLIF(s.subject, ''), 'Class') || ' with ' || COALESCE(t.name, NULLIF(s.teacher_name, ''), 'your teacher')
       ELSE s.title END AS title,
  s.subject, s.chapter, s.class_level AS "classLevel", s.board,
  COALESCE(t.name, s.teacher_name) AS "teacherName",
  s.starts_at AS "startsAt", s.duration_min AS "durationMin", s.mode,
  s.meeting_link AS "meetingLink", s.recording_url AS "recordingUrl",
  s.location, s.capacity, s.description, s.status,
  (s.student_id IS NOT NULL) AS "private"`

async function forStudent(req, res, next) {
  try {
    const cls = req.scope && req.scope.classNum ? req.scope.classNum : null
    const p = []; const bind = (v) => { p.push(v); return `$${p.length}` }
    const clsCond = cls != null ? `(s.class_level IS NULL OR s.class_level = ${bind(cls)})` : 's.class_level IS NULL'
    const me = bind(req.user && req.user.id)
    const rows = await db.$queryRawUnsafe(
      `SELECT ${COLS}
         FROM "sessions" s
         LEFT JOIN users t ON t.id = s.teacher_id
        WHERE s.deleted_at IS NULL AND s.status IN ('scheduled', 'completed')
          -- STU-026: hide demo seed lectures from students (rows kept; NULL creator still passes)
          AND lower(COALESCE(s.created_by_name, '')) <> 'demo'
          AND s.title NOT ILIKE '%(demo)%' AND s.title NOT ILIKE '[demo]%'
          AND (
                (s.student_id IS NULL AND s.assignment_id IS NULL
                 AND COALESCE(s.audience, 'class') <> 'one_to_one' AND ${clsCond})   -- the class's sessions
             OR s.student_id = ${me}::uuid                                           -- my own lessons
          )
        ORDER BY s.starts_at ASC`,
      ...p,
    )
    return ApiResponse.success(res, { sessions: rows })
  } catch (e) { next(e) }
}

module.exports = { forStudent }
