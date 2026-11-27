'use strict'

// Teacher ⇄ student homework. The teacher half (roster, setting work, seeing who has
// done it) is gated to teachers and admins by requireRole in the router; the student
// half answers for whoever is signed in and never takes a studentId from the client.

const ApiResponse = require('../utils/ApiResponse')
const svc = require('../services/classroom.service')

// ─── Teacher ─────────────────────────────────────────────────────────────────

async function getRoster(req, res, next) {
  try { return ApiResponse.success(res, { students: await svc.listRoster(req.user.id) }) }
  catch (err) { next(err) }
}

async function addStudent(req, res, next) {
  try {
    const student = await svc.addToRoster(req.user.id, req.body && req.body.email)
    return ApiResponse.success(res, { student }, 'Student added to your class')
  } catch (err) { next(err) }
}

async function removeStudent(req, res, next) {
  try { return ApiResponse.success(res, await svc.removeFromRoster(req.user.id, req.params.studentId)) }
  catch (err) { next(err) }
}

async function createAssignment(req, res, next) {
  try {
    const out = await svc.createAssignment(req.user.id, req.body || {})
    return ApiResponse.success(res, out, 'Homework assigned')
  } catch (err) { next(err) }
}

async function listAssignments(req, res, next) {
  try { return ApiResponse.success(res, { assignments: await svc.listAssignments(req.user.id) }) }
  catch (err) { next(err) }
}

async function getAssignment(req, res, next) {
  try { return ApiResponse.success(res, await svc.getAssignment(req.user.id, req.params.id)) }
  catch (err) { next(err) }
}

async function archiveAssignment(req, res, next) {
  try { return ApiResponse.success(res, await svc.archiveAssignment(req.user.id, req.params.id)) }
  catch (err) { next(err) }
}

// ─── Student ─────────────────────────────────────────────────────────────────

async function myHomework(req, res, next) {
  try { return ApiResponse.success(res, { homework: await svc.listHomework(req.user.id) }) }
  catch (err) { next(err) }
}

async function markDone(req, res, next) {
  try { return ApiResponse.success(res, await svc.markDone(req.user.id, req.params.id), 'Marked as done') }
  catch (err) { next(err) }
}

module.exports = {
  getRoster, addStudent, removeStudent,
  createAssignment, listAssignments, getAssignment, archiveAssignment,
  myHomework, markDone,
}
