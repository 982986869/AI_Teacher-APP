'use strict'

// The lobby: who is waiting, and what to tell the other side.
//
// See services/sessionPresence for what this can actually observe — it is who pressed
// Join in an Ailernova app, not who is inside the Jitsi room, and every message it
// produces is phrased to survive that being wrong.

const ApiResponse = require('../utils/ApiResponse')
const presence = require('../services/sessionPresence.service')

// GET /api/sessions/waiting
// Lessons starting soon, and whether the other side is already there. This is what an
// app polls when it is NOT on a lesson screen — it is the only way "your student is
// waiting" reaches a teacher who has not opened the lesson yet.
async function waiting(req, res, next) {
  try {
    return ApiResponse.success(res, { rows: await presence.waitingFor(req.user) })
  } catch (e) { next(e) }
}

// GET /api/sessions/:id/presence — poll while the lesson screen is open.
async function get(req, res, next) {
  try {
    return ApiResponse.success(res, await presence.state(req.params.id, req.user))
  } catch (e) { next(e) }
}

// POST /api/sessions/:id/presence — "I am here", on Join and every 30s after.
async function beat(req, res, next) {
  try {
    return ApiResponse.success(res, await presence.heartbeat(req.params.id, req.user))
  } catch (e) { next(e) }
}

// POST /api/sessions/:id/presence/leave — deliberately leaving, so the other side is
// told now rather than after the 90-second window expires.
async function leave(req, res, next) {
  try {
    return ApiResponse.success(res, await presence.leave(req.params.id, req.user))
  } catch (e) { next(e) }
}

module.exports = { waiting, get, beat, leave }
