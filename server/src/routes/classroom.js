'use strict'

const { Router } = require('express')
const { authenticate } = require('../middleware/auth')
const { requireRole } = require('../middleware/roles')
const c = require('../controllers/classroom.controller')

const router = Router()

// Everything here needs a signed-in user. Mounted at /api/classroom — /api/teacher is
// already the AI teacher's identity routes and has nothing to do with this.
router.use(authenticate)

// ─── Teacher side ────────────────────────────────────────────────────────────
// requireRole reads both users.role and scope.role, which matters here: teachers
// carry role = 'STUDENT' in the auth enum and are identified by account_type.
const teacherOnly = requireRole('TEACHER', 'ADMIN')

router.get('/roster', teacherOnly, c.getRoster)
router.post('/roster', teacherOnly, c.addStudent)
router.delete('/roster/:studentId', teacherOnly, c.removeStudent)

router.get('/assignments', teacherOnly, c.listAssignments)
router.post('/assignments', teacherOnly, c.createAssignment)
router.get('/assignments/:id', teacherOnly, c.getAssignment)
router.delete('/assignments/:id', teacherOnly, c.archiveAssignment)

// ─── Student side ────────────────────────────────────────────────────────────
// No role gate: a student reads their OWN homework, and the student id comes from
// the token rather than the request, so there is nothing to authorise beyond login.
router.get('/homework', c.myHomework)
router.post('/homework/:id/done', c.markDone)

module.exports = router
