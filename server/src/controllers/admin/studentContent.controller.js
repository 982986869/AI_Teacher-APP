'use strict'

// Personal content — an admin gives a file, a video link or a note to chosen students
// (prisma/sql/student_content.sql). Nothing is class-wide: the class only picks which
// students are listed. A newly registered student shows up in that list with nothing
// given yet, and the admin adds content for them by hand. Audited.

const db = require('../../config/database')
const ApiResponse = require('../../utils/ApiResponse')
const { AppError } = require('../../middleware/errorHandler')
const audit = require('../../services/admin/audit.service')
const { uploadFile } = require('../../services/storage')
const books = require('../../services/books.service')

const KINDS = ['file', 'link', 'note']
const FILE_MIMES = new Set([
  'application/pdf',
  'image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
])
const MAX_RECIPIENTS = 1000

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const isUuid = (v) => UUID.test(String(v || ''))
const int = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? null : parseInt(v, 10))
const text = (v, max = 500) => {
  const s = v == null ? '' : String(v).trim()
  return s ? s.slice(0, max) : null
}
// A student's class lives in users.grade as free text ("11", "Class 11", "11 PCM").
// Same canonical rule as the People list (users.controller.js).
const CLASS_SQL = `substring(u.grade from '\\d{1,2}')::int`
// Only real students: no admins, teachers, parents or staff (services/admin/studentFilter.js).
const { IS_STUDENT } = require('../../services/admin/studentFilter')

const ITEM_COLS = `c.id::text AS id, c.title, c.kind, c.subject, c.chapter, c.note,
  c.file_url AS "fileUrl", c.file_name AS "fileName", c.file_size::int AS "fileSize", c.file_mime AS "fileMime",
  c.link_url AS "linkUrl", c.class_level AS "classLevel", c.created_by_name AS "createdByName",
  c.created_at AS "createdAt", c.updated_at AS "updatedAt", c.deleted_at AS "deletedAt", c.book_id::text AS "bookId"`

// studentIds arrives as a JSON string from a multipart form, or as an array from JSON.
function parseIds(raw) {
  let v = raw
  if (typeof v === 'string') {
    try { v = JSON.parse(v) } catch { v = v.split(',') }
  }
  if (!Array.isArray(v)) return []
  return [...new Set(v.map((x) => String(x).trim()).filter(isUuid))]
}

// Keep only ids that are live student accounts; anything else is dropped, not trusted.
async function realStudents(ids) {
  if (!ids.length) return []
  if (ids.length > MAX_RECIPIENTS) throw new AppError(`At most ${MAX_RECIPIENTS} students at a time.`, 400)
  const rows = await db.$queryRawUnsafe(
    `SELECT u.id::text AS id FROM "users" u WHERE u.id = ANY($1::uuid[]) AND ${IS_STUDENT}`, ids)
  return rows.map((r) => r.id)
}

async function saveFile(file) {
  const mime = String(file.mimetype || '').toLowerCase()
  if (!FILE_MIMES.has(mime)) throw new AppError('Only PDF, image (JPG, PNG, WebP, GIF) or Word files are allowed.', 415)
  const url = await uploadFile(file.buffer, { originalName: file.originalname, contentType: mime, folder: 'student-content' })
  return { url, name: text(file.originalname, 255) || 'file', size: file.size || file.buffer.length, mime }
}

function readFields(body) {
  const linkUrl = text(body.linkUrl, 2000)
  if (linkUrl && !/^https?:\/\//i.test(linkUrl)) throw new AppError('The link must start with http:// or https://', 400)
  return {
    title: text(body.title, 200),
    subject: text(body.subject, 120),
    chapter: text(body.chapter, 200),
    note: text(body.note, 5000),
    linkUrl,
  }
}

async function loadOr404(id, { includeDeleted = false } = {}) {
  if (!isUuid(id)) throw new AppError('Content not found', 404)
  const r = await db.$queryRawUnsafe(
    `SELECT ${ITEM_COLS} FROM "student_content" c WHERE c.id = $1::uuid ${includeDeleted ? '' : 'AND c.deleted_at IS NULL'} LIMIT 1`, id)
  if (!r[0]) throw new AppError('Content not found', 404)
  if (r[0].bookId) {
    r[0].ai = await books.aiStatus(r[0].bookId)
    if (r[0].ai) r[0].ai.generating = require('../../services/bookGenerate.service').isGenerating(r[0].bookId)
  }
  return r[0]
}

// The PDF also becomes AI study material: Books pipeline (text → chapters), shared with
// the same students. Generation and publishing stay with the admin (review first).
// A scanned PDF has no text: the file is still shared, and the reply says why no AI.
async function makeAiMaterial(file, { title, classLevel, subjectId, studentIds, admin }) {
  try {
    const out = await books.ingest(file.buffer, {
      // subjectId: the same subject list as Books. It filters the concept matcher — without
      // it a chapter is matched against every concept in every subject (much worse).
      title, classLevel, subjectId: /^\d+$/.test(String(subjectId || '')) ? String(subjectId) : null, filename: file.originalname, userId: admin.id || null, userName: admin.name || null,
    })
    const bookId = out.duplicate ? out.book.id : out.bookId
    await books.addRecipients(bookId, studentIds, admin.id || null)
    // Step 1 only — the chapters. The admin checks them in the book card (same as Books),
    // then presses Generate; nothing is generated from a split nobody has looked at.
    return { bookId, duplicate: !!out.duplicate, chapters: out.chapters, error: null }
  } catch (e) {
    return { bookId: null, error: String(e.message || e) }
  }
}

async function recipientsOf(id) {
  return db.$queryRawUnsafe(
    `SELECT u.id::text AS id, u.name, u.email, u.grade, u.school,
            r.added_at AS "addedAt", r.opened_at AS "openedAt"
       FROM "student_content_recipients" r JOIN "users" u ON u.id = r.student_id
      WHERE r.content_id = $1::uuid
      ORDER BY u.name NULLS LAST`, id)
}

// GET /api/admin/student-content/students?class=&search=&empty=1&page=&pageSize=
// Students of one class, newest first, each with how much they've been given.
async function students(req, res, next) {
  try {
    const cls = int(req.query.class)
    // No class = every class, newest first, so a just-registered student is on top
    // whatever class they picked, and a search by email finds them anywhere.
    if (cls != null && (cls < 1 || cls > 12)) throw new AppError('Class must be 1–12.', 400)
    const page = Math.max(int(req.query.page) || 1, 1)
    const pageSize = Math.min(Math.max(int(req.query.pageSize) || 50, 1), 200)

    const p = []; const bind = (v) => { p.push(v); return `$${p.length}` }
    const conds = [IS_STUDENT]
    if (cls != null) conds.push(`${CLASS_SQL} = ${bind(cls)}`)
    const search = text(req.query.search, 100)
    if (search) {
      const s = bind(`%${search}%`)
      conds.push(`(u.name ILIKE ${s} OR u.email ILIKE ${s} OR u.phone ILIKE ${s} OR u.school ILIKE ${s})`)
    }
    const given = `(SELECT count(*) FROM "student_content_recipients" r JOIN "student_content" c ON c.id = r.content_id
                     WHERE r.student_id = u.id AND c.deleted_at IS NULL)`
    if (req.query.empty === '1' || req.query.empty === 'true') conds.push(`${given} = 0`)
    const where = conds.join(' AND ')

    const totalRow = await db.$queryRawUnsafe(`SELECT count(*)::int AS n FROM "users" u WHERE ${where}`, ...p)
    // Over the whole class (not the search), so the header count stays put while typing.
    const emptyRow = await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM "users" u WHERE ${IS_STUDENT} ${cls != null ? `AND ${CLASS_SQL} = $1` : ''} AND ${given} = 0`,
      ...(cls != null ? [cls] : []))
    const rows = await db.$queryRawUnsafe(
      `SELECT u.id::text AS id, u.name, u.email, u.phone, u.grade, u.school, u.board,
              u."createdAt", u.is_active AS "isActive",
              ${given}::int AS "itemCount",
              (SELECT max(r.added_at) FROM "student_content_recipients" r JOIN "student_content" c ON c.id = r.content_id
                WHERE r.student_id = u.id AND c.deleted_at IS NULL) AS "lastGivenAt"
         FROM "users" u
        WHERE ${where}
        ORDER BY u."createdAt" DESC NULLS LAST, u.name
        LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`, ...p)

    const total = totalRow[0] ? totalRow[0].n : 0
    return ApiResponse.success(res, {
      rows, total, page, pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
      emptyCount: emptyRow[0] ? emptyRow[0].n : 0,
    })
  } catch (e) { next(e) }
}

// GET /api/admin/student-content/students/:id — one student and everything they've been given.
async function studentItems(req, res, next) {
  try {
    if (!isUuid(req.params.id)) throw new AppError('Student not found', 404)
    const s = await db.$queryRawUnsafe(
      `SELECT u.id::text AS id, u.name, u.email, u.phone, u.grade, u.school, u."createdAt"
         FROM "users" u WHERE u.id = $1::uuid AND ${IS_STUDENT} LIMIT 1`, req.params.id)
    if (!s[0]) throw new AppError('Student not found', 404)
    const items = await db.$queryRawUnsafe(
      `SELECT ${ITEM_COLS}, r.added_at AS "addedAt", r.opened_at AS "openedAt",
              (SELECT count(*) FROM "student_content_recipients" x WHERE x.content_id = c.id)::int AS "recipientCount"
         FROM "student_content_recipients" r JOIN "student_content" c ON c.id = r.content_id
        WHERE r.student_id = $1::uuid AND c.deleted_at IS NULL
        ORDER BY r.added_at DESC`, req.params.id)
    return ApiResponse.success(res, { student: s[0], items })
  } catch (e) { next(e) }
}

// GET /api/admin/student-content?class=&search=&deleted=1 — "Sent items".
async function list(req, res, next) {
  try {
    const p = []; const bind = (v) => { p.push(v); return `$${p.length}` }
    const deleted = req.query.deleted === '1' || req.query.deleted === 'true'
    const conds = [deleted ? 'c.deleted_at IS NOT NULL' : 'c.deleted_at IS NULL']
    const cls = int(req.query.class)
    if (cls != null) conds.push(`c.class_level = ${bind(cls)}`)
    const search = text(req.query.search, 100)
    if (search) {
      const s = bind(`%${search}%`)
      conds.push(`(c.title ILIKE ${s} OR c.subject ILIKE ${s} OR c.chapter ILIKE ${s})`)
    }
    const rows = await db.$queryRawUnsafe(
      `SELECT ${ITEM_COLS},
              (SELECT count(*) FROM "student_content_recipients" r WHERE r.content_id = c.id)::int AS "recipientCount",
              (SELECT count(*) FROM "student_content_recipients" r WHERE r.content_id = c.id AND r.opened_at IS NOT NULL)::int AS "openedCount"
         FROM "student_content" c
        WHERE ${conds.join(' AND ')}
        ORDER BY ${deleted ? 'c.deleted_at' : 'c.created_at'} DESC
        LIMIT 500`, ...p)
    return ApiResponse.success(res, { rows })
  } catch (e) { next(e) }
}

// GET /api/admin/student-content/:id — one item and who has it.
async function get(req, res, next) {
  try {
    const item = await loadOr404(req.params.id, { includeDeleted: true })
    return ApiResponse.success(res, { item, recipients: await recipientsOf(item.id) })
  } catch (e) { next(e) }
}

// POST /api/admin/student-content (multipart: file? + title, kind, subject, chapter,
// note, linkUrl, classLevel, studentIds) — create and send in one go.
async function create(req, res, next) {
  try {
    const kind = String(req.body.kind || '')
    if (!KINDS.includes(kind)) throw new AppError('Choose a type: file, link or note.', 400)
    const f = readFields(req.body)
    if (!f.title) throw new AppError('Give it a title.', 400)
    if (kind === 'file' && !req.file) throw new AppError('Attach a file.', 400)
    if (kind === 'link' && !f.linkUrl) throw new AppError('Paste the link.', 400)
    if (kind === 'note' && !f.note) throw new AppError('Write the note.', 400)
    let cls = int(req.body.classLevel)
    if (cls != null && (cls < 1 || cls > 12)) throw new AppError('Class must be 1–12.', 400)

    const ids = await realStudents(parseIds(req.body.studentIds))
    if (!ids.length) throw new AppError('Pick at least one student.', 400)
    // Sent from "All classes": if every student picked is in one class, file it under
    // that class so the Sent items class filter still finds it.
    if (cls == null) {
      const cs = await db.$queryRawUnsafe(
        `SELECT DISTINCT ${CLASS_SQL} AS c FROM "users" u WHERE u.id = ANY($1::uuid[])`, ids)
      if (cs.length === 1 && cs[0].c >= 1 && cs[0].c <= 12) cls = cs[0].c
    }

    const wantAi = req.body.ai === true || req.body.ai === 'true' || req.body.ai === '1'
    if (wantAi && (kind !== 'file' || !/pdf/i.test(String(req.file && req.file.mimetype)))) {
      throw new AppError('AI study material can only be made from a PDF.', 400)
    }
    const file = kind === 'file' ? await saveFile(req.file) : null
    const admin = req.admin || {}
    const rows = await db.$transaction(async (tx) => {
      const ins = await tx.$queryRawUnsafe(
        `INSERT INTO "student_content"
           (title, kind, subject, chapter, note, file_url, file_name, file_size, file_mime, link_url,
            class_level, created_by, created_by_name)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::uuid,$13)
         RETURNING id::text AS id`,
        f.title, kind, f.subject, f.chapter, f.note,
        file && file.url, file && file.name, file && file.size, file && file.mime,
        kind === 'link' ? f.linkUrl : null, cls, admin.id || null, admin.name || null)
      await tx.$executeRawUnsafe(
        `INSERT INTO "student_content_recipients" (content_id, student_id, added_by)
         SELECT $1::uuid, unnest($2::uuid[]), $3::uuid ON CONFLICT DO NOTHING`,
        ins[0].id, ids, admin.id || null)
      return ins
    })
    let ai = null
    if (wantAi) {
      ai = await makeAiMaterial(req.file, { title: f.title, classLevel: cls, subjectId: req.body.subjectId, studentIds: ids, admin })
      if (ai.bookId) await db.$executeRawUnsafe(`UPDATE "student_content" SET book_id = $2::uuid WHERE id = $1::uuid`, rows[0].id, ai.bookId)
    }
    const item = await loadOr404(rows[0].id)
    await audit.record(req, { module: 'student-content', action: 'create', targetType: 'student_content', targetId: item.id, targetLabel: item.title, after: { ...item, recipients: ids.length, ai } })
    const msg = !wantAi ? 'Content sent'
      : ai.bookId ? `Content sent. AI material: ${ai.chapters != null ? ai.chapters + ' chapter(s) found — ' : ''}check the chapters, then press Generate.`
        : `Content sent, but no AI material: ${ai.error}`
    return ApiResponse.success(res, { item, recipientCount: ids.length, ai }, msg, 201)
  } catch (e) { next(e) }
}

// PATCH /api/admin/student-content/:id (multipart: optional new file + any field).
async function update(req, res, next) {
  try {
    const cur = await loadOr404(req.params.id)
    const f = readFields(req.body)
    const has = (k) => Object.prototype.hasOwnProperty.call(req.body, k)
    if (has('title') && !f.title) throw new AppError('The title cannot be empty.', 400)
    if (cur.kind === 'link' && has('linkUrl') && !f.linkUrl) throw new AppError('The link cannot be empty.', 400)
    if (cur.kind === 'note' && has('note') && !f.note) throw new AppError('The note cannot be empty.', 400)
    if (req.file && cur.kind !== 'file') throw new AppError('Only a file item can have its file replaced.', 400)

    const sets = []; const p = []; const bind = (v) => { p.push(v); return `$${p.length}` }
    for (const [k, col] of [['title', 'title'], ['subject', 'subject'], ['chapter', 'chapter'], ['note', 'note']]) {
      if (has(k)) sets.push(`${col} = ${bind(f[k])}`)
    }
    if (cur.kind === 'link' && has('linkUrl')) sets.push(`link_url = ${bind(f.linkUrl)}`)
    if (req.file) {
      const file = await saveFile(req.file)
      sets.push(`file_url = ${bind(file.url)}`, `file_name = ${bind(file.name)}`, `file_size = ${bind(file.size)}`, `file_mime = ${bind(file.mime)}`)
    }
    if (!sets.length) return ApiResponse.success(res, { item: cur })
    sets.push('updated_at = now()')
    await db.$executeRawUnsafe(`UPDATE "student_content" SET ${sets.join(', ')} WHERE id = ${bind(cur.id)}::uuid`, ...p)
    const item = await loadOr404(cur.id)
    await audit.record(req, { module: 'student-content', action: req.file ? 'update.file' : 'update', targetType: 'student_content', targetId: cur.id, targetLabel: item.title, before: cur, after: item })
    return ApiResponse.success(res, { item }, 'Content updated')
  } catch (e) { next(e) }
}

// POST /api/admin/student-content/:id/recipients { studentIds } — give it to more students.
async function addRecipients(req, res, next) {
  try {
    const cur = await loadOr404(req.params.id)
    const ids = await realStudents(parseIds(req.body.studentIds))
    if (!ids.length) throw new AppError('Pick at least one student.', 400)
    const added = await db.$executeRawUnsafe(
      `INSERT INTO "student_content_recipients" (content_id, student_id, added_by)
       SELECT $1::uuid, unnest($2::uuid[]), $3::uuid ON CONFLICT DO NOTHING`,
      cur.id, ids, (req.admin && req.admin.id) || null)
    if (cur.bookId) await books.addRecipients(cur.bookId, ids, (req.admin && req.admin.id) || null)
    await audit.record(req, { module: 'student-content', action: 'recipients.add', targetType: 'student_content', targetId: cur.id, targetLabel: cur.title, after: { studentIds: ids } })
    return ApiResponse.success(res, { added: Number(added) || 0, recipients: await recipientsOf(cur.id) }, 'Students added')
  } catch (e) { next(e) }
}

// DELETE /api/admin/student-content/:id/recipients/:studentId — take it away from one student.
async function removeRecipient(req, res, next) {
  try {
    const cur = await loadOr404(req.params.id)
    if (!isUuid(req.params.studentId)) throw new AppError('That student does not have this item.', 404)
    const n = await db.$executeRawUnsafe(
      `DELETE FROM "student_content_recipients" WHERE content_id = $1::uuid AND student_id = $2::uuid`,
      cur.id, req.params.studentId)
    if (!Number(n)) throw new AppError('That student does not have this item.', 404)
    if (cur.bookId) await books.removeRecipient(cur.bookId, req.params.studentId)
    await audit.record(req, { module: 'student-content', action: 'recipients.remove', targetType: 'student_content', targetId: cur.id, targetLabel: cur.title, before: { studentId: req.params.studentId } })
    return ApiResponse.success(res, { recipients: await recipientsOf(cur.id) }, 'Removed for this student')
  } catch (e) { next(e) }
}

// DELETE /api/admin/student-content/:id — "Delete everywhere". Soft: restore undoes it.
async function remove(req, res, next) {
  try {
    const cur = await loadOr404(req.params.id)
    await db.$executeRawUnsafe(`UPDATE "student_content" SET deleted_at = now(), updated_at = now() WHERE id = $1::uuid`, cur.id)
    await audit.record(req, { module: 'student-content', action: 'remove', targetType: 'student_content', targetId: cur.id, targetLabel: cur.title })
    return ApiResponse.success(res, { id: cur.id }, 'Deleted for everyone')
  } catch (e) { next(e) }
}

// POST /api/admin/student-content/:id/restore
async function restore(req, res, next) {
  try {
    const cur = await loadOr404(req.params.id, { includeDeleted: true })
    if (!cur.deletedAt) return ApiResponse.success(res, { item: cur })
    await db.$executeRawUnsafe(`UPDATE "student_content" SET deleted_at = NULL, updated_at = now() WHERE id = $1::uuid`, cur.id)
    await audit.record(req, { module: 'student-content', action: 'restore', targetType: 'student_content', targetId: cur.id, targetLabel: cur.title })
    return ApiResponse.success(res, { item: await loadOr404(cur.id) }, 'Restored')
  } catch (e) { next(e) }
}

module.exports = { students, studentItems, list, get, create, update, addRecipients, removeRecipient, remove, restore }
