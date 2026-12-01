'use strict'

// The lobby — who is waiting in a lesson.
//
// NOT behind requireFullAccess, unlike the rest of /api/sessions.
//
// The paywall asks "has this person bought the content library". That is the wrong
// question here: a child whose parent paid for one 1:1 lesson, and nothing else, must
// still be able to walk into that lesson. Having a booked lesson IS the entitlement.
//
// What gates it instead is tighter than the paywall ever was: sessionPresence.roleIn
// admits only the teacher or the student named on that specific row. Everyone else —
// including a fully paid-up stranger — gets a 403, because a lesson's lobby is two
// people's business and watching who is waiting is a privacy leak, not a feature.

const { Router } = require('express')
const { authenticate } = require('../middleware/auth')
const ctrl = require('../controllers/presence.controller')

const router = Router()

// BEFORE /:id/... so ':id' cannot swallow the literal word "waiting".
router.get('/waiting', authenticate, ctrl.waiting)
router.get('/:id/presence', authenticate, ctrl.get)
router.post('/:id/presence', authenticate, ctrl.beat)
router.post('/:id/presence/leave', authenticate, ctrl.leave)

module.exports = router
