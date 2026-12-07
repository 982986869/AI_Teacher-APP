'use strict'

// Uploaded books, student side. READ ONLY — there is deliberately no POST, PATCH or
// DELETE here. A student cannot upload or edit a book because no such endpoint
// exists for them, not because the app hides a button; authoring lives entirely
// under /api/admin/books behind content permissions.
//
// Behind `authenticate` but not the paid gate at this level: the service only ever
// returns books an admin has published for the caller's class, and a student who
// has been given a book should be able to read it.

const { Router } = require('express')
const ApiResponse = require('../utils/ApiResponse')
const books = require('../services/books.service')
const { browsingClass } = require('../services/browsingClass')

const router = Router()
const isUuid = (s) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(s || ''))
// A student's own class's books. ?class= was read here directly, so the textbook
// list was reachable for any class regardless of the rule in enforce.js.
const classOf = (req) => browsingClass(req)

// Books shared with this student (book_recipients), ordered by what THEY are weakest on.
// The user id is taken from the verified token, never from a query param — the
// ordering is derived from one student's mastery, so another student's id must
// not be requestable.
router.get('/', async (req, res, next) => {
  try {
    const uid = req.user && req.user.id
    return ApiResponse.success(res, await books.visibleBooksFor(classOf(req), uid || null))
  } catch (e) { next(e) }
})

// Chapters that actually have something published — a chapter whose notes are still
// in draft is not worth a row a student can tap into an empty screen.
router.get('/:id/chapters', async (req, res, next) => {
  try {
    if (!isUuid(req.params.id)) return ApiResponse.error(res, 'Invalid book', 400)
    const uid = req.user && req.user.id
    return ApiResponse.success(res, await books.visibleChapters(req.params.id, uid || null))
  } catch (e) { next(e) }
})

// One piece: notes | quiz | practice | resource. Re-checks published state on both
// the content row and its book, so un-publishing a book closes every deep link.
router.get('/chapter/:chapterId/:kind', async (req, res, next) => {
  try {
    if (!isUuid(req.params.chapterId)) return ApiResponse.error(res, 'Invalid chapter', 400)
    if (!books.KINDS.includes(req.params.kind)) return ApiResponse.error(res, 'Unknown section', 400)
    // Only for a student the book is shared with (book_recipients); anyone else gets 404.
    const row = await books.visibleContent(req.params.chapterId, req.params.kind, (req.user && req.user.id) || null)
    if (!row) return ApiResponse.error(res, 'Not available', 404)
    // Count the open so an admin can tell generated content that gets read from
    // content nobody has ever opened. Fire-and-forget on purpose: a student must
    // never lose their notes because a counter failed to increment.
    if (req.user && req.user.id) books.recordRead(row.id, req.user.id).catch(() => {})
    return ApiResponse.success(res, row)
  } catch (e) { next(e) }
})

module.exports = router
