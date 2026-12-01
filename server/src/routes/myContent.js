'use strict'
// /api/my-content — files, links and notes an admin gave this student (admin side:
// controllers/admin/studentContent.controller.js). Only the caller's own items, and
// only items not deleted. Not behind the paywall: it is material the school chose to
// give this student, like homework.

const { Router } = require('express')
const db = require('../config/database')
const ApiResponse = require('../utils/ApiResponse')
const { authenticate } = require('../middleware/auth')

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const router = Router()
router.use(authenticate)

// GET /api/my-content → { items: [...] }, newest first.
router.get('/', async (req, res, next) => {
  try {
    const items = await db.$queryRawUnsafe(
      `SELECT c.id::text AS id, c.title, c.kind, c.subject, c.chapter, c.note,
              c.file_url AS "fileUrl", c.file_name AS "fileName", c.file_size::int AS "fileSize", c.file_mime AS "fileMime",
              c.link_url AS "linkUrl", r.added_at AS "addedAt", r.opened_at AS "openedAt"
         FROM "student_content_recipients" r JOIN "student_content" c ON c.id = r.content_id
        WHERE r.student_id = $1::uuid AND c.deleted_at IS NULL
        ORDER BY r.added_at DESC
        LIMIT 200`, req.user.id)
    return ApiResponse.success(res, { items })
  } catch (e) { next(e) }
})

// POST /api/my-content/:id/opened — first open only; later opens keep the first time.
router.post('/:id/opened', async (req, res, next) => {
  try {
    if (!UUID.test(req.params.id)) return ApiResponse.error(res, 'Not found', 404)
    await db.$executeRawUnsafe(
      `UPDATE "student_content_recipients" SET opened_at = now()
        WHERE content_id = $1::uuid AND student_id = $2::uuid AND opened_at IS NULL`, req.params.id, req.user.id)
    return ApiResponse.success(res, { ok: true })
  } catch (e) { next(e) }
})

module.exports = router
