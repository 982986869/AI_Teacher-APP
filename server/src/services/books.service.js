'use strict'

// Admin-uploaded books: the PDF goes in, chapters and generated content come out.
//
// The PDF itself is NOT kept. Once text is extracted it serves no purpose but cost —
// a 50 MB textbook is storage we pay for forever to hold something already in the
// database as text. The SHA-256 is kept instead, so the same file uploaded again is
// recognised in one indexed lookup, before a byte is parsed or a rupee of AI spend.
//
// Generated content is filed under four kinds, each its own row and each separately
// publishable: an admin can release a chapter's notes while its quiz is still under
// review. Nothing reaches a student until an admin says so — `books.published` and
// `book_content.status` both default to the closed position.

const crypto = require('crypto')
const db = require('../config/database')

const KINDS = ['notes', 'quiz', 'practice', 'resource']
const MAX_PAGES = 400

// ─── Chapter detection ───────────────────────────────────────────────────────

// Textbooks announce their chapters, but not uniformly. These are the forms that
// actually appear in Indian school PDFs, in the order worth trying.
const HEADINGS = [
  /^\s*chapter\s+(\d{1,2})\b[:.\-\s]*(.{0,80})$/i,
  /^\s*(\d{1,2})\.\s+([A-Z][^.]{3,80})$/,
  /^\s*unit\s+(\d{1,2})\b[:.\-\s]*(.{0,80})$/i,
  /^\s*(?:अध्याय|पाठ)\s+(\d{1,2})\b[:.\-\s]*(.{0,80})$/,
]

// The bare "1. Title" form (HEADINGS[1]) is also how every exercise list is numbered.
// A numbered line that reads like a question or an instruction is not a chapter.
const NUMBERED = HEADINGS[1]
const QUESTION_START = /^(what|why|how|when|where|who|whom|whose|which|do|does|did|is|are|was|were|can|could|will|would|should|have|has|write|read|look|fill|match|answer|name|draw|choose|tick|complete|find|give|say|list|circle|underline|colou?r|paste|cut|make|discuss|describe|explain|define|state|identify|observe|solve|show|prove|calculate|try|let|think|talk|ask|tell|use|put|arrange|frame|rewrite)\b/i

function looksLikeQuestion(title, nextLine) {
  if (/\?\s*$/.test(title)) return true
  if (QUESTION_START.test(title)) return true
  // a question that wraps: "1. What happens when you join hands with your" / "team?"
  return /\?\s*$/.test(String(nextLine || '').trim()) && !/[.:]$/.test(title)
}

function detectChapters(pages, { title: bookTitle } = {}) {
  const marks = []
  pages.forEach((text, i) => {
    // Only the first lines of a page can open a chapter — a mid-page mention of
    // "see Chapter 4" is a reference, not a heading.
    const lines = String(text || '').split('\n').slice(0, 7)
    for (let li = 0; li < Math.min(lines.length, 6); li++) {
      const clean = lines[li].trim()
      if (!clean || clean.length > 90) continue
      for (const re of HEADINGS) {
        const m = clean.match(re)
        if (!m) continue
        const num = parseInt(m[1], 10)
        if (!Number.isFinite(num) || num < 1 || num > 60) continue
        const title = String(m[2] || '').trim().replace(/\s+/g, ' ')
        // "1. What is your name?" at the top of an exercise page is a question, not a
        // chapter: it split a one-chapter English PDF into chapters named after its
        // questions (seen 2026-12-04). "Chapter 3" / "Unit 3" are explicit; only the
        // bare numbered form is checked.
        if (re === NUMBERED && looksLikeQuestion(title, lines[li + 1])) continue
        marks.push({ page: i, num, title: title || `Chapter ${num}` })
        return
      }
    }
  })

  // Numbers must climb. A stray "3." in a table of contents would otherwise split
  // the book at the wrong place and take every later chapter with it.
  const clean = []
  for (const m of marks) {
    if (clean.length && m.num <= clean[clean.length - 1].num) continue
    clean.push(m)
  }

  // Nothing recognisable — a scanned workbook, or a book that numbers nothing.
  // One chapter is honest; pretending to find structure is not. Usually it is a
  // single-chapter PDF (NCERT ships one file per chapter), so the one chapter takes the
  // book's title rather than "Full book"; the admin can still rename it.
  if (clean.length < 2) {
    const t = String(bookTitle || '').trim()
    return [{ position: 1, title: t || 'Full book', pageFrom: 1, pageTo: pages.length, text: pages.join('\n\n') }]
  }

  return clean.map((m, i) => {
    const end = i + 1 < clean.length ? clean[i + 1].page : pages.length
    return {
      position: i + 1,
      title: m.title,
      pageFrom: m.page + 1,
      pageTo: end,
      text: pages.slice(m.page, end).join('\n\n'),
    }
  })
}

// ─── Upload ──────────────────────────────────────────────────────────────────

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex')

async function findByHash(hash) {
  const rows = await db.$queryRawUnsafe(
    `SELECT id::text AS id, title, status, published FROM "books" WHERE sha256 = $1 LIMIT 1`, hash)
  return rows[0] || null
}

// Extract, split, store. Synchronous on purpose: there is no worker process, and a
// queued job on a host that sleeps is a job that never runs. The page cap is what
// keeps that honest — beyond it the request would outlive any HTTP timeout.
async function ingest(buffer, meta) {
  const hash = sha256(buffer)
  const existing = await findByHash(hash)
  if (existing) return { duplicate: true, book: existing }

  const rows = await db.$queryRawUnsafe(
    `INSERT INTO "books" (title, subject_id, class_level, sha256, original_filename, size_bytes, status, uploaded_by, uploaded_by_name)
     VALUES ($1, $2::bigint, $3::int, $4, $5, $6::bigint, 'extracting', $7::uuid, $8)
     RETURNING id::text AS id`,
    meta.title, meta.subjectId || null, meta.classLevel || null, hash,
    meta.filename || null, buffer.length, meta.userId || null, meta.userName || null)
  const bookId = rows[0].id

  try {
    // pdf-parse v2 exports a PDFParse class (v1's default function is gone) and
    // returns per-page text, which is what chapter detection needs — a concatenated
    // blob has no page boundaries to split on.
    const { PDFParse } = require('pdf-parse')
    const parser = new PDFParse({ data: buffer })
    let pages = []
    try {
      const out = await parser.getText()
      pages = (out.pages || []).map((p) => String(p.text || ''))
    } finally {
      // Releases the worker. Skipping it leaks one per upload.
      await parser.destroy().catch(() => {})
    }
    if (pages.length > MAX_PAGES) pages = pages.slice(0, MAX_PAGES)

    if (!pages.length || pages.join('').trim().length < 200) {
      // A scanned book with no text layer. OCR would be the answer; saying so beats
      // storing an empty book that looks ready.
      throw new Error('No readable text found. This looks like a scanned PDF — it needs OCR before it can be used.')
    }

    const chapters = detectChapters(pages, { title: meta.title })
    for (const c of chapters) {
      await db.$executeRawUnsafe(
        `INSERT INTO "book_chapters" (book_id, position, title, page_from, page_to, text, char_count)
         VALUES ($1::uuid, $2::int, $3, $4::int, $5::int, $6, $7::int)`,
        bookId, c.position, c.title, c.pageFrom, c.pageTo, c.text, c.text.length)
    }

    await db.$executeRawUnsafe(
      `UPDATE "books" SET status = 'ready', page_count = $2::int, updated_at = now() WHERE id = $1::uuid`,
      bookId, pages.length)

    return { duplicate: false, bookId, pages: pages.length, chapters: chapters.length }
  } catch (err) {
    await db.$executeRawUnsafe(
      `UPDATE "books" SET status = 'failed', error = $2, updated_at = now() WHERE id = $1::uuid`,
      bookId, String(err.message || err).slice(0, 500))
    throw err
  }
}

// ─── Reads ───────────────────────────────────────────────────────────────────

/**
 * Subjects an uploaded book can be filed under.
 *
 * `concepts` counts how many catalog concepts that subject has, because the
 * subject is not a label — it is the filter the concept matcher searches within.
 * A book filed under a subject with no concepts gets matched against all 1,400+
 * across every subject, which is how a maths chapter ends up tagged with
 * trigonometry it never mentions. The admin should be able to see which choices
 * actually buy them accurate matching.
 */
/**
 * Replace a piece of content with a hand-corrected version.
 *
 * Marks the row `manual`, which is what the `source` column was added for: a
 * later "regenerate everything the AI made" must not silently overwrite a
 * sentence a person fixed. Until now nothing ever wrote that value, so the only
 * remedy for a wrong quiz answer was regenerating the whole section and losing
 * every other correction with it.
 */
/**
 * Chapter surgery — what makes bad auto-detection recoverable.
 *
 * Detection finds boundaries from heading patterns and gets them wrong: a book
 * here produced one "chapter" spanning pages 39–150, holding 146k of its 212k
 * characters. Generation reads the first 14k, so roughly 90% of that book was
 * invisible to the model and no amount of regenerating would help. The PDF is
 * deleted after extraction, so re-detecting is not an option either — the text
 * in these rows is the only copy. Editing it is therefore the only repair.
 */
async function renameChapter(id, title) {
  const t = String(title || '').trim()
  if (!t) throw new Error('A chapter needs a title')
  const n = await db.$executeRawUnsafe(
    `UPDATE "book_chapters" SET title = $2 WHERE id = $1::uuid`, id, t.slice(0, 300))
  return n > 0
}

/**
 * Fold a chapter into the one before it: text joined, page range widened, and
 * the absorbed row deleted (its content and concept links cascade away with it).
 * Used when detection split one real chapter across two rows.
 */
async function mergeChapterUp(id) {
  const [me] = await db.$queryRawUnsafe(
    `SELECT id::text AS id, book_id::text AS book_id, position, title, page_from, page_to, text
       FROM "book_chapters" WHERE id = $1::uuid`, id)
  if (!me) throw new Error('Chapter not found')
  const [prev] = await db.$queryRawUnsafe(
    `SELECT id::text AS id, page_from, page_to, text FROM "book_chapters"
      WHERE book_id = $1::uuid AND position < $2 ORDER BY position DESC LIMIT 1`, me.book_id, me.position)
  if (!prev) throw new Error('This is the first chapter — there is nothing above it')

  const joined = `${prev.text || ''}\n\n${me.text || ''}`
  await db.$executeRawUnsafe(
    `UPDATE "book_chapters"
        SET text = $2, char_count = $3::int,
            page_to = GREATEST(COALESCE(page_to, 0), COALESCE($4::int, 0))
      WHERE id = $1::uuid`, prev.id, joined, joined.length, me.page_to)
  await db.$executeRawUnsafe(`DELETE FROM "book_chapters" WHERE id = $1::uuid`, me.id)
  await resequence(me.book_id)
  return { mergedInto: prev.id }
}

/**
 * Cut a chapter in two at a character offset. The offset comes from the admin
 * reading the text, because only a person can see where the real chapter starts.
 *
 * Positions are made room for rather than renumbered blindly, so every later
 * chapter keeps its order and the UNIQUE(book_id, position) constraint holds
 * throughout. The split runs in a transaction: a half-applied split would leave
 * the book with a duplicate position and no way back.
 */
async function splitChapter(id, offset, newTitle) {
  const [me] = await db.$queryRawUnsafe(
    `SELECT id::text AS id, book_id::text AS book_id, position, title, page_from, page_to, text
       FROM "book_chapters" WHERE id = $1::uuid`, id)
  if (!me) throw new Error('Chapter not found')
  const text = String(me.text || '')
  const at = Math.max(200, Math.min(text.length - 200, parseInt(offset, 10) || 0))
  if (text.length < 500) throw new Error('This chapter is too short to split')

  const head = text.slice(0, at)
  const tail = text.slice(at)
  // Page numbers are an estimate once a chapter is cut mid-page; splitting the
  // range proportionally is closer to the truth than leaving both halves
  // claiming the whole span.
  const span = (me.page_to || 0) - (me.page_from || 0)
  const mid = me.page_from != null && span > 0
    ? Math.round((me.page_from || 0) + span * (at / text.length))
    : me.page_to

  await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(
      `UPDATE "book_chapters" SET position = position + 1000 WHERE book_id = $1::uuid AND position > $2`,
      me.book_id, me.position)
    await tx.$executeRawUnsafe(
      `UPDATE "book_chapters" SET text = $2, char_count = $3::int, page_to = $4::int WHERE id = $1::uuid`,
      me.id, head, head.length, mid)
    await tx.$executeRawUnsafe(
      `INSERT INTO "book_chapters" (book_id, position, title, page_from, page_to, text, char_count)
       VALUES ($1::uuid, $2::int, $3, $4::int, $5::int, $6, $7::int)`,
      me.book_id, me.position + 1, String(newTitle || `${me.title} (part 2)`).slice(0, 300),
      mid, me.page_to, tail, tail.length)
    await tx.$executeRawUnsafe(
      `UPDATE "book_chapters" SET position = position - 999 WHERE book_id = $1::uuid AND position > 1000`,
      me.book_id)
  })
  return { ok: true }
}

/** Close gaps left by a delete or merge so positions stay 1..n. */
async function resequence(bookId) {
  await db.$executeRawUnsafe(
    `WITH ordered AS (
       SELECT id, row_number() OVER (ORDER BY position) AS rn
         FROM "book_chapters" WHERE book_id = $1::uuid)
     UPDATE "book_chapters" c SET position = o.rn + 1000
       FROM ordered o WHERE c.id = o.id`, bookId)
  await db.$executeRawUnsafe(
    `UPDATE "book_chapters" SET position = position - 1000 WHERE book_id = $1::uuid AND position > 1000`, bookId)
}

async function updateContentPayload(id, payload) {
  const n = await db.$executeRawUnsafe(
    `UPDATE "book_content"
        SET payload = $2::jsonb, source = 'manual', updated_at = now()
      WHERE id = $1::uuid`, id, JSON.stringify(payload))
  return n > 0
}

const subjectOptions = () => db.$queryRawUnsafe(
  `SELECT s.id::text AS id, s.name,
          (SELECT count(*) FROM "concepts" c WHERE c.subject = s.name)::int AS concepts
     FROM "subjects" s
    ORDER BY (SELECT count(*) FROM "concepts" c2 WHERE c2.subject = s.name) DESC, s.name`)

async function list({ search, status, id } = {}) {
  const conds = []
  const params = []
  const bind = (v) => { params.push(v); return `$${params.length}` }
  if (id) conds.push(`b.id = ${bind(id)}::uuid`)
  if (search) conds.push(`b.title ILIKE ${bind(`%${search}%`)}`)
  if (status) conds.push(`b.status = ${bind(status)}`)
  const where = conds.length ? 'WHERE ' + conds.join(' AND ') : ''
  return db.$queryRawUnsafe(
    `SELECT b.id::text AS id, b.title, b.class_level, b.status, b.error, b.published,
            b.page_count, b.size_bytes::text AS size_bytes, b.original_filename,
            b.uploaded_by_name, b.created_at, s.name AS subject,
            (SELECT count(*) FROM "book_chapters" c WHERE c.book_id = b.id)::int AS chapters,
            (SELECT count(*) FROM "book_content" bc JOIN "book_chapters" c2 ON c2.id = bc.chapter_id
              WHERE c2.book_id = b.id)::int AS content_total,
            (SELECT count(*) FROM "book_content" bc JOIN "book_chapters" c3 ON c3.id = bc.chapter_id
              WHERE c3.book_id = b.id AND bc.status = 'published')::int AS content_published,
            (SELECT count(*) FROM "book_content" bc JOIN "book_chapters" c4 ON c4.id = bc.chapter_id
              WHERE c4.book_id = b.id AND bc.status = 'draft')::int AS content_draft,
            -- a section (notes / quiz / practice / resource) a chapter does not have yet
            ((SELECT count(*) FROM "book_chapters" c5 WHERE c5.book_id = b.id) * ${KINDS.length}
              - (SELECT count(DISTINCT (bc.chapter_id, bc.kind)) FROM "book_content" bc JOIN "book_chapters" c6 ON c6.id = bc.chapter_id
                  WHERE c6.book_id = b.id))::int AS content_missing,
            (SELECT count(*) FROM "book_recipients" r WHERE r.book_id = b.id)::int AS recipients
       FROM "books" b LEFT JOIN "subjects" s ON s.id = b.subject_id
       ${where} ORDER BY b.created_at DESC LIMIT 100`, ...params)
}

// Each section carries its own size, because "Notes · Live" tells an admin nothing
// about whether the model wrote four usable paragraphs or forty. The counts come
// straight out of the payload in SQL rather than from a stored column, so they can
// never drift from the content they describe.
//
//   notes     → number of sections
//   quiz      → number of questions
//   practice  → number of questions
//   resource  → number of items
const CONTENT_UNITS = `
  CASE bc.kind
    WHEN 'notes'    THEN jsonb_array_length(COALESCE(bc.payload->'sections',  '[]'::jsonb))
    WHEN 'quiz'     THEN jsonb_array_length(COALESCE(bc.payload->'questions', '[]'::jsonb))
    WHEN 'practice' THEN jsonb_array_length(COALESCE(bc.payload->'questions', '[]'::jsonb))
    WHEN 'resource' THEN jsonb_array_length(COALESCE(bc.payload->'items',     '[]'::jsonb))
    ELSE 0
  END`

async function chapters(bookId) {
  return db.$queryRawUnsafe(
    `SELECT c.id::text AS id, c.position, c.title, c.page_from, c.page_to, c.char_count,
            c.visible,
            COALESCE(json_agg(json_build_object(
              'id', bc.id::text, 'kind', bc.kind, 'title', bc.title,
              'status', bc.status, 'source', bc.source, 'model', bc.model,
              'units', ${CONTENT_UNITS},
              'chars', length(bc.payload::text),
              'updated_at', bc.updated_at
            ) ORDER BY bc.kind) FILTER (WHERE bc.id IS NOT NULL), '[]') AS content
       FROM "book_chapters" c
       LEFT JOIN "book_content" bc ON bc.chapter_id = c.id
      WHERE c.book_id = $1::uuid
      GROUP BY c.id ORDER BY c.position`, bookId)
}

// Releasing a chapter is one decision, so it is one write. It does NOT touch the
// section switches: an admin who published notes and held the quiz back keeps that
// arrangement when the chapter goes live.
async function setChapterVisible(chapterId, visible) {
  const n = await db.$executeRawUnsafe(
    `UPDATE "book_chapters" SET visible = $2::boolean WHERE id = $1::uuid`,
    chapterId, !!visible)
  return n > 0
}

const chapterText = async (chapterId) => {
  const r = await db.$queryRawUnsafe(
    `SELECT c.id::text AS id, c.title, c.text, c.book_id::text AS book_id,
            b.class_level, s.name AS subject
       FROM "book_chapters" c JOIN "books" b ON b.id = c.book_id
       LEFT JOIN "subjects" s ON s.id = b.subject_id
      WHERE c.id = $1::uuid`, chapterId)
  return r[0] || null
}

const getContent = async (id) => {
  const r = await db.$queryRawUnsafe(
    `SELECT id::text AS id, chapter_id::text AS chapter_id, kind, title, payload, status, source, model, updated_at
       FROM "book_content" WHERE id = $1::uuid`, id)
  return r[0] || null
}

// ─── Writes ──────────────────────────────────────────────────────────────────

async function saveContent(chapterId, kind, { title, payload, source = 'ai', model = null }) {
  if (!KINDS.includes(kind)) throw new Error(`Unknown content kind: ${kind}`)
  const rows = await db.$queryRawUnsafe(
    `INSERT INTO "book_content" (chapter_id, kind, title, payload, source, model)
     VALUES ($1::uuid, $2, $3, $4::jsonb, $5, $6)
     ON CONFLICT (chapter_id, kind) DO UPDATE
       SET title = EXCLUDED.title, payload = EXCLUDED.payload,
           source = EXCLUDED.source, model = EXCLUDED.model,
           -- A regenerated piece returns to draft. Publishing is a decision about
           -- specific content, and this is no longer that content.
           status = 'draft', updated_at = now()
     RETURNING id::text AS id`,
    chapterId, kind, title || null, JSON.stringify(payload), source, model)
  return rows[0].id
}

const setContentStatus = (id, status) => db.$executeRawUnsafe(
  `UPDATE "book_content" SET status = $2, updated_at = now() WHERE id = $1::uuid`, id, status)

const setBookPublished = (id, published) => db.$executeRawUnsafe(
  `UPDATE "books" SET published = $2, updated_at = now() WHERE id = $1::uuid`, id, !!published)

const updateBook = (id, { title, subjectId, classLevel }) => db.$executeRawUnsafe(
  `UPDATE "books" SET title = COALESCE($2, title), subject_id = COALESCE($3::bigint, subject_id),
          class_level = COALESCE($4::int, class_level), updated_at = now()
    WHERE id = $1::uuid`, id, title || null, subjectId || null, classLevel || null)

const remove = (id) => db.$executeRawUnsafe(`DELETE FROM "books" WHERE id = $1::uuid`, id)

// ─── Who a book is shared with ───────────────────────────────────────────────
// Students only (not deleted, account_type student); anything else in a request is
// dropped rather than failing the whole share.
const recipients = (bookId) => db.$queryRawUnsafe(
  `SELECT u.id::text AS id, u.name, u.email, u.grade, r.added_at AS "addedAt"
     FROM "book_recipients" r JOIN "users" u ON u.id = r.student_id
    WHERE r.book_id = $1::uuid AND u.deleted_at IS NULL
    ORDER BY lower(u.name)`, bookId)

async function addRecipients(bookId, studentIds, addedBy = null) {
  const ids = [...new Set((Array.isArray(studentIds) ? studentIds : []).map(String))]
    .filter((x) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x)).slice(0, 500)
  if (!ids.length) return 0
  return db.$executeRawUnsafe(
    `INSERT INTO "book_recipients" (book_id, student_id, added_by)
     SELECT $1::uuid, u.id, $3::uuid FROM "users" u
      WHERE u.id = ANY($2::uuid[]) AND u.deleted_at IS NULL AND COALESCE(u.account_type, 'student') = 'student'
     ON CONFLICT DO NOTHING`, bookId, ids, addedBy)
}

// "Publish all that is ready": after an admin has read the generated sections, one click
// releases every generated (draft) section, opens each chapter that has content, and
// turns the book on. Only what exists is published — nothing is generated here.
async function publishReady(bookId) {
  return db.$transaction(async (tx) => {
    const sections = await tx.$executeRawUnsafe(
      `UPDATE "book_content" bc SET status = 'published', updated_at = now()
         FROM "book_chapters" c WHERE c.id = bc.chapter_id AND c.book_id = $1::uuid AND bc.status = 'draft'`, bookId)
    const chapters = await tx.$executeRawUnsafe(
      `UPDATE "book_chapters" c SET visible = true
        WHERE c.book_id = $1::uuid AND c.visible = false
          AND EXISTS (SELECT 1 FROM "book_content" bc WHERE bc.chapter_id = c.id AND bc.status = 'published')`, bookId)
    const live = await tx.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM "book_content" bc JOIN "book_chapters" c ON c.id = bc.chapter_id
        WHERE c.book_id = $1::uuid AND bc.status = 'published'`, bookId)
    if (live[0].n > 0) {
      await tx.$executeRawUnsafe(`UPDATE "books" SET published = true, updated_at = now() WHERE id = $1::uuid AND status = 'ready'`, bookId)
    }
    return { sections: Number(sections) || 0, chapters: Number(chapters) || 0, live: live[0].n }
  })
}

// Publishing a section means "students should see this", so its chapter and its book come
// on with it (2026-12-04). Before, a teacher published every section and the book still
// reached nobody because its own switch was off. Only turning ON is automatic; hiding a
// chapter or the whole book stays a deliberate switch. Nothing reaches a student the book
// is not shared with (book_recipients) either way.
async function releaseContent(contentId) {
  await db.$executeRawUnsafe(
    `UPDATE "book_chapters" c SET visible = true
       FROM "book_content" bc WHERE bc.id = $1::uuid AND c.id = bc.chapter_id AND c.visible = false`, contentId)
  await db.$executeRawUnsafe(
    `UPDATE "books" b SET published = true, updated_at = now()
       FROM "book_content" bc JOIN "book_chapters" c ON c.id = bc.chapter_id
      WHERE bc.id = $1::uuid AND b.id = c.book_id AND b.published = false AND b.status = 'ready'`, contentId)
}

// Where an item's AI material stands, for the admin: chapters, and how many sections are
// generated / waiting for review (draft) / published.
const aiStatus = async (bookId) => (await db.$queryRawUnsafe(
  `SELECT b.id::text AS id, b.status, b.error, b.published,
          (SELECT count(*) FROM "book_chapters" c WHERE c.book_id = b.id)::int AS chapters,
          (SELECT count(*) FROM "book_content" bc JOIN "book_chapters" c ON c.id = bc.chapter_id WHERE c.book_id = b.id AND bc.status = 'draft')::int AS draft,
          (SELECT count(*) FROM "book_content" bc JOIN "book_chapters" c ON c.id = bc.chapter_id WHERE c.book_id = b.id AND bc.status = 'published')::int AS published_sections,
          -- notes / quiz / practice / resource not made yet for some chapter (a run that failed)
          ((SELECT count(*) FROM "book_chapters" c WHERE c.book_id = b.id) * ${KINDS.length}
            - (SELECT count(DISTINCT (bc.chapter_id, bc.kind)) FROM "book_content" bc JOIN "book_chapters" c ON c.id = bc.chapter_id WHERE c.book_id = b.id))::int AS missing,
          -- published one by one in the review window, but its chapter or the book is still off
          (SELECT count(*) FROM "book_content" bc JOIN "book_chapters" c ON c.id = bc.chapter_id
            WHERE c.book_id = b.id AND bc.status = 'published' AND (c.visible = false OR b.published = false))::int AS hidden_live
     FROM "books" b WHERE b.id = $1::uuid`, bookId))[0] || null

const removeRecipient = (bookId, studentId) => db.$executeRawUnsafe(
  `DELETE FROM "book_recipients" WHERE book_id = $1::uuid AND student_id = $2::uuid`, bookId, studentId)

// ─── Student side ────────────────────────────────────────────────────────────

// Published books shared with this student (book_recipients). A book reaches only the
// students an admin picked — never a whole class. No student, no books.
const visibleBooks = (classLevel, userId = null) => db.$queryRawUnsafe(
  `SELECT b.id::text AS id, b.title, s.name AS subject, b.page_count,
          (SELECT count(*) FROM "book_chapters" c WHERE c.book_id = b.id)::int AS chapters
     FROM "books" b LEFT JOIN "subjects" s ON s.id = b.subject_id
    WHERE b.published = true AND b.status = 'ready'
      AND EXISTS (SELECT 1 FROM "book_recipients" r WHERE r.book_id = b.id AND r.student_id = $2::uuid)
      AND EXISTS (SELECT 1 FROM "book_content" bc JOIN "book_chapters" c2 ON c2.id = bc.chapter_id
                   WHERE c2.book_id = b.id AND c2.visible = true AND bc.status = 'published')
    ORDER BY b.created_at DESC`, classLevel, userId)

// Only chapters an admin has released AND that have something published — a chapter
// whose notes are still in draft is not worth a row a student can tap into an empty
// screen, and one nobody has released is not theirs to see yet.
//
// Ordered by what THIS student is weakest on. `book_chapter_concepts` says what a
// chapter teaches; `student_concepts.weakness` says how they are doing on it. A
// chapter covering a concept they keep getting wrong leads the list, and carries
// the concept's name so the screen can say why rather than silently reordering —
// an unexplained reshuffle reads as a bug, not as help.
//
// Everything is LEFT JOINed: a student with no history, or a book whose chapters
// were never linked, falls back to plain chapter order rather than vanishing.
const visibleChapters = (bookId, userId = null) => db.$queryRawUnsafe(
  `SELECT c.id::text AS id, c.position, c.title,
          array_agg(DISTINCT bc.kind) AS kinds,
          w.weakness, w.concept
     FROM "book_chapters" c
     JOIN "book_content" bc ON bc.chapter_id = c.id
     LEFT JOIN LATERAL (
       SELECT sc.weakness::float AS weakness, con.name AS concept
         FROM "book_chapter_concepts" bcc
         JOIN "concepts" con ON con.id = bcc.concept_id
         JOIN "student_concepts" sc
           ON sc.concept_id = bcc.concept_id AND sc."userId" = $2::uuid
        WHERE bcc.chapter_id = c.id AND sc.weakness IS NOT NULL
        ORDER BY sc.weakness DESC
        LIMIT 1
     ) w ON $2::uuid IS NOT NULL
    WHERE c.book_id = $1::uuid AND c.visible = true AND bc.status = 'published'
      AND EXISTS (SELECT 1 FROM "books" b JOIN "book_recipients" r ON r.book_id = b.id
                   WHERE b.id = c.book_id AND b.published = true AND b.status = 'ready' AND r.student_id = $2::uuid)
    GROUP BY c.id, w.weakness, w.concept
    ORDER BY w.weakness DESC NULLS LAST, c.position`, bookId, userId)

// The shelf, ordered the same way: a book holding the chapter a student is
// weakest on comes first. `weakest_concept` is what the card explains itself
// with. Same LEFT JOIN discipline — no history means plain recency order.
const visibleBooksFor = (classLevel, userId = null) => db.$queryRawUnsafe(
  `SELECT b.id::text AS id, b.title, s.name AS subject, b.page_count,
          (SELECT count(*) FROM "book_chapters" c WHERE c.book_id = b.id)::int AS chapters,
          w.weakness, w.concept AS weakest_concept
     FROM "books" b
     LEFT JOIN "subjects" s ON s.id = b.subject_id
     LEFT JOIN LATERAL (
       SELECT sc.weakness::float AS weakness, con.name AS concept
         FROM "book_chapters" c2
         JOIN "book_chapter_concepts" bcc ON bcc.chapter_id = c2.id
         JOIN "concepts" con ON con.id = bcc.concept_id
         JOIN "student_concepts" sc
           ON sc.concept_id = bcc.concept_id AND sc."userId" = $2::uuid
        WHERE c2.book_id = b.id AND c2.visible = true AND sc.weakness IS NOT NULL
        ORDER BY sc.weakness DESC
        LIMIT 1
     ) w ON $2::uuid IS NOT NULL
    WHERE b.published = true AND b.status = 'ready'
      AND EXISTS (SELECT 1 FROM "book_recipients" r WHERE r.book_id = b.id AND r.student_id = $2::uuid)
      AND EXISTS (SELECT 1 FROM "book_content" bc JOIN "book_chapters" c3 ON c3.id = bc.chapter_id
                   WHERE c3.book_id = b.id AND c3.visible = true AND bc.status = 'published')
    ORDER BY w.weakness DESC NULLS LAST, b.created_at DESC`, classLevel, userId)

// All three gates checked in one query. This is the only route by which a student
// reads generated content, so a gate missing here is a gate that does not exist.
/**
 * Record that a student opened a piece of content.
 *
 * Upsert rather than append: the question is "how many distinct students opened
 * this", and an event row per open would grow without bound to answer it at a
 * resolution nobody needs. Called fire-and-forget from the read path — a failure
 * here must never cost a student their content.
 */
const recordRead = (contentId, userId) => db.$executeRawUnsafe(
  `INSERT INTO "book_reads" (content_id, user_id) VALUES ($1::uuid, $2::uuid)
   ON CONFLICT (content_id, user_id)
   DO UPDATE SET opens = "book_reads".opens + 1, last_at = now()`, contentId, userId)

/** Reader counts per piece, for the admin. */
const readStats = (bookId) => db.$queryRawUnsafe(
  `SELECT bc.id::text AS content_id,
          count(DISTINCT r.user_id)::int AS readers,
          COALESCE(sum(r.opens), 0)::int AS opens,
          max(r.last_at) AS last_at
     FROM "book_content" bc
     JOIN "book_chapters" c ON c.id = bc.chapter_id
     LEFT JOIN "book_reads" r ON r.content_id = bc.id
    WHERE c.book_id = $1::uuid
    GROUP BY bc.id`, bookId)

const visibleContent = async (chapterId, kind, userId = null) => {
  if (!userId) return null
  const r = await db.$queryRawUnsafe(
    `SELECT bc.id::text AS id, bc.kind, bc.title, bc.payload
       FROM "book_content" bc JOIN "book_chapters" c ON c.id = bc.chapter_id
       JOIN "books" b ON b.id = c.book_id
      WHERE bc.chapter_id = $1::uuid AND bc.kind = $2
        AND bc.status = 'published' AND c.visible = true AND b.published = true
        AND EXISTS (SELECT 1 FROM "book_recipients" r WHERE r.book_id = b.id AND r.student_id = $3::uuid)`, chapterId, kind, userId)
  return r[0] || null
}

module.exports = {
  KINDS, MAX_PAGES, sha256, findByHash, ingest, detectChapters,
  recipients, addRecipients, removeRecipient, publishReady, releaseContent, aiStatus,
  list, subjectOptions, chapters, chapterText, getContent,
  saveContent, updateContentPayload, setContentStatus, setBookPublished, setChapterVisible, updateBook, remove,
  renameChapter, mergeChapterUp, splitChapter,
  visibleBooks, visibleBooksFor, visibleChapters, visibleContent, recordRead, readStats,
}
