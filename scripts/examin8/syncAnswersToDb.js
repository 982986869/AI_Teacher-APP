'use strict'

// ───────────────────────────────────────────────────────────────────────────
// Push the answers held in a normalized examin8 file into a database.
//
// The normalized file is the source of truth for answers, whatever their
// provenance (recovered from sibling banks, computed, hand-entered). This
// carries them into ANY database — local, a restored dump, production — without
// touching question rows, which is what makes it safe to run against a database
// children are using.
//
// WHY NOT JUST RE-IMPORT
// importClass10Questions.js replaces a section's rows. question_progress and
// question_bookmarks carry ON DELETE CASCADE into questions, so a re-import
// silently deletes a child's practice history. This only ever UPDATEs.
//
// WHY THE LETTER IS RECOMPUTED PER ROW
// The file's option order and the database row's option order are not
// guaranteed to agree. The correct option is identified by WHAT IT SAYS, then
// located in the target row's own options array, and the letter recomputed from
// that position. Anything that cannot be located uniquely is skipped and
// reported — never guessed.
//
//   TARGET_DATABASE_URL=postgres://... node scripts/examin8/syncAnswersToDb.js
//   TARGET_DATABASE_URL=postgres://... node scripts/examin8/syncAnswersToDb.js --live
//   CLASS_DIR=class6 CLASS_LEVEL=6 SECTION=practice ... --live
// ───────────────────────────────────────────────────────────────────────────

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { Client } = require('pg')

const ROOT = path.join(__dirname, '..', '..')
require('dotenv').config({ path: path.join(ROOT, 'server', '.env') })

const CLASS_DIR = process.env.CLASS_DIR || 'class4'
const CLASS_LEVEL = parseInt(process.env.CLASS_LEVEL, 10) || 4
const SECTION = process.env.SECTION || 'practice'
const FILE = process.env.SOURCE_FILE || SECTION + '.json'
const SRC = path.join(ROOT, 'data', 'examin8', CLASS_DIR, 'normalized', FILE)
const LIVE = process.argv.includes('--live')
const LETTERS = 'ABCDEFGHIJ'.split('')

// TARGET_DATABASE_URL wins so a run can be aimed at a restored dump or at
// production without editing .env — the commonest way to update the wrong
// database by accident.
const URL_ = process.env.TARGET_DATABASE_URL || process.env.DATABASE_URL

const md5 = (s) => crypto.createHash('md5').update(String(s == null ? '' : s)).digest('hex')

function fingerprint(html) {
  const raw = String(html == null ? '' : html)
  const text = raw
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>').replace(/&quot;/gi, '"')
    .replace(/\s+/g, ' ').trim().toLowerCase()
  if (text) return 't:' + text
  const imgs = [...raw.matchAll(/<img[^>]+src\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1].trim())
  return imgs.length ? 'i:' + imgs.join(',') : ''
}

// The answer a file question carries, as the HTML of its correct option.
function answerOf(q) {
  const opts = Array.isArray(q.options) ? q.options : []
  const flagged = opts.findIndex((o) => o && o.is_correct === true)
  if (flagged >= 0) return { html: opts[flagged].html, idx: flagged }
  if (q.correct_option != null && q.correct_option !== '') {
    const i = LETTERS.indexOf(String(q.correct_option).trim().toUpperCase())
    if (i >= 0 && opts[i]) return { html: opts[i].html, idx: i }
  }
  return null
}

async function main() {
  if (!URL_) { console.error('No TARGET_DATABASE_URL or DATABASE_URL'); process.exit(1) }
  if (!fs.existsSync(SRC)) { console.error('No source file ' + SRC); process.exit(1) }

  const dbName = (() => { try { return new URL(URL_).pathname.slice(1) } catch (_) { return '?' } })()
  const data = JSON.parse(fs.readFileSync(SRC, 'utf8'))

  const answers = []
  let fileTotal = 0
  for (const s of data) {
    for (const c of s.chapters || []) {
      for (const q of c.questions || []) {
        fileTotal++
        const a = answerOf(q)
        if (a) answers.push({ q, a, subject: s.subject })
      }
    }
  }

  console.log('Sync answers -> database')
  console.log('  source     : ' + SRC)
  console.log('  target DB  : ' + dbName)
  console.log('  section    : ' + SECTION + '  class_level ' + CLASS_LEVEL)
  console.log('  file holds : ' + fileTotal + ' questions, ' + answers.length + ' with an answer')
  console.log('')

  const client = new Client({ connectionString: URL_ })
  await client.connect()

  const rows = (await client.query(
    `SELECT q.id::text AS id, q.question_html, q.options, q.correct_option, q.answer_source
       FROM questions q
       JOIN sections s  ON s.id = q.section_id
       JOIN chapters ch ON ch.id = s.chapter_id
      WHERE s.type_key = $1 AND ch.class_level = $2`, [SECTION, CLASS_LEVEL])).rows

  const byHtml = new Map()
  for (const r of rows) {
    const k = md5(r.question_html)
    if (!byHtml.has(k)) byHtml.set(k, [])
    byHtml.get(k).push(r)
  }
  console.log('  target has : ' + rows.length + ' rows in that section')

  const st = { planned: 0, already: 0, noRow: 0, ambiguous: 0, notFound: 0, multi: 0, updated: 0 }
  const unresolved = []
  const updates = []

  for (const { q, a, subject } of answers) {
    const target = fingerprint(a.html)
    if (!target) { st.notFound++; unresolved.push({ ext_id: q.ext_id, why: 'answer option has no fingerprint' }); continue }

    const cands = byHtml.get(md5(q.question_html)) || []
    if (!cands.length) { st.noRow++; unresolved.push({ ext_id: q.ext_id, subject, why: 'no row with that question text' }); continue }
    if (cands.length > 1) st.multi++

    for (const r of cands) {
      if (r.correct_option != null && r.correct_option !== '') { st.already++; continue }
      const dbOpts = Array.isArray(r.options) ? r.options : []
      const hits = dbOpts.reduce((acc, o, j) => (fingerprint(o.html) === target ? acc.concat(j) : acc), [])
      if (hits.length > 1) { st.ambiguous++; unresolved.push({ ext_id: q.ext_id, subject, why: 'ambiguous in row ' + r.id }); continue }
      if (hits.length === 0) { st.notFound++; unresolved.push({ ext_id: q.ext_id, subject, why: 'option absent from row ' + r.id }); continue }

      const j = hits[0]
      const next = dbOpts.map((o, k) => ({ ...o, is_correct: k === j }))
      const letter = next[j].idx != null && next[j].idx !== '' ? String(next[j].idx) : LETTERS[j]
      updates.push({
        id: r.id,
        options: JSON.stringify(next),
        letter,
        source: q.answer_source || 'unknown',
        at: q.answer_checked_at || new Date().toISOString(),
      })
      st.planned++
    }
  }

  console.log('')
  console.log('  to update  : ' + st.planned)
  console.log('  already set: ' + st.already)
  console.log('  dup text   : ' + st.multi + ' questions matched >1 row')
  console.log('  no row     : ' + st.noRow)
  console.log('  ambiguous  : ' + st.ambiguous)
  console.log('  not found  : ' + st.notFound)

  if (!LIVE) {
    console.log('\nDRY RUN — nothing written. Re-run with --live to apply.')
    await client.end()
    return
  }

  await client.query('BEGIN')
  try {
    for (const u of updates) {
      await client.query(
        `UPDATE questions
            SET options = $2::jsonb, correct_option = $3,
                answer_source = $4, answer_checked_at = $5::timestamptz
          WHERE id = $1::bigint`,
        [u.id, u.options, u.letter, u.source, u.at])
      st.updated++
    }
    await client.query('COMMIT')
  } catch (e) {
    await client.query('ROLLBACK')
    console.error('\nRolled back: ' + e.message)
    await client.end()
    process.exit(1)
  }

  const after = (await client.query(
    `SELECT count(*) FILTER (WHERE q.correct_option IS NOT NULL AND q.correct_option <> '')::int AS answered,
            count(*)::int AS total
       FROM questions q JOIN sections s ON s.id=q.section_id JOIN chapters ch ON ch.id=s.chapter_id
      WHERE s.type_key=$1 AND ch.class_level=$2`, [SECTION, CLASS_LEVEL])).rows[0]

  console.log('\n[ok] ' + st.updated + ' rows updated in ' + dbName)
  console.log('     ' + SECTION + ' class ' + CLASS_LEVEL + ': ' + after.answered + ' / ' + after.total + ' answered')
  if (unresolved.length) console.log('     ' + unresolved.length + ' unresolved (not written)')
  await client.end()
}

main().catch((e) => { console.error('FAILED:', e && e.message ? e.message : e); process.exit(1) })
