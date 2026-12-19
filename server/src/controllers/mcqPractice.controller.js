'use strict'

const ApiResponse = require('../utils/ApiResponse')
const svc = require('../services/mcqPractice.service')
const { recordEvent } = require('../services/memory.service')
const { assertSubjectAllowed } = require('../services/personalization/enforce')
const { browsingClass } = require('../services/browsingClass')

// A student practises their own class's questions. Reading ?class= here used to
// override the rule in personalization/enforce.js entirely.
const classOf = (req) => browsingClass(req)
const deslug = (s) => String(s || '').replace(/-/g, ' ')
const guardSubject = (req) => assertSubjectAllowed(req, deslug(req.params.subjectSlug))

async function getChaptersWithContent(req, res, next) {
  try {
    const data = await svc.listChaptersWithContent(req.params.subjectSlug, classOf(req))
    if (!data) return ApiResponse.error(res, 'Subject not found', 404)
    return ApiResponse.success(res, data)
  } catch (err) { next(err) }
}

async function getSubtopics(req, res, next) {
  try {
    guardSubject(req)
    const data = await svc.listSubtopics(req.params.subjectSlug, req.params.chapterSlug, classOf(req))
    if (!data) return ApiResponse.error(res, 'Chapter not found', 404)
    return ApiResponse.success(res, data)
  } catch (err) {
    if (err.status) return ApiResponse.error(res, err.message, err.status)
    next(err)
  }
}

async function getTest(req, res, next) {
  try {
    const data = await svc.getSubtopicTest(req.params.subtopicId)
    if (!data) return ApiResponse.error(res, 'Subtopic not found', 404)
    return ApiResponse.success(res, data)
  } catch (err) { next(err) }
}

async function getChapterTest(req, res, next) {
  try {
    const data = await svc.getChapterTest(req.params.subjectSlug, req.params.chapterSlug, classOf(req))
    if (!data) return ApiResponse.error(res, 'Chapter not found', 404)
    return ApiResponse.success(res, data)
  } catch (err) { next(err) }
}

async function submit(req, res, next) {
  try {
    if (req.scope && req.scope.role !== 'student') return ApiResponse.error(res, 'Only students can attempt this.', 403)
    const { subtopicId, answers } = req.body
    // STU-006: Full Chapter Test sends subtopicId null; the service grades by question ids.
    const data = await svc.submitTest(req.user.id, subtopicId || null, answers)
    if (!data) return ApiResponse.error(res, 'Subtopic not found', 404)
    // STU-067: practice had no clock, so it never reached "study time". At most 2 hours a set.
    const secs = Math.min(7200, Math.round(Number(req.body.timeTakenSec)) || 0)
    if (secs > 0) await recordEvent({ userId: req.user.id, type: 'practice_time', detail: { secs } }).catch(() => {})
    return ApiResponse.success(res, data)
  } catch (err) { next(err) }
}

async function getProgress(req, res, next) {
  try {
    const { subjectSlug, chapterSlug } = req.params
    const data = await svc.getProgress(subjectSlug, chapterSlug, req.user.id, classOf(req))
    if (!data) return ApiResponse.error(res, 'Chapter not found', 404)
    return ApiResponse.success(res, data)
  } catch (err) { next(err) }
}

module.exports = { getChaptersWithContent, getSubtopics, getTest, getChapterTest, submit, getProgress }
