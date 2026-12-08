'use strict'

// Who counts as a STUDENT on the admin side (Student Content, Student Reports).
// SQL over `users u`. Every check is needed on its own, because accounts drift:
//   - role STUDENT: admins are role ADMIN
//   - account_type student (or unset, from before the column existed): not a parent or
//     a teacher
//   - no admin_role: team members (viewer, support, …) are not students, whatever
//     their account says
//   - not deleted
//   - not the teacher half of a teacher–student pair, and not a support agent: staff
//     who were set up with a plain account must still stay out of student lists
const IS_STUDENT = `u.role = 'STUDENT'
  AND COALESCE(u.account_type, 'student') = 'student'
  AND u.admin_role IS NULL
  AND u.is_deleted = false
  AND NOT EXISTS (SELECT 1 FROM "teacher_students" ts WHERE ts."teacherId" = u.id)
  AND NOT EXISTS (SELECT 1 FROM "support_agents" sa WHERE sa."userId" = u.id)`

module.exports = { IS_STUDENT }
