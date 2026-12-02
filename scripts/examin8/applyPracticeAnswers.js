'use strict'

// ───────────────────────────────────────────────────────────────────────────
// Apply a fetched practice answer key to practice.json AND to the database.
//
// WHY THIS UPDATES ROWS INSTEAD OF RE-IMPORTING
// importClass10Questions.js replaces a section's questions wholesale, and
// question_progress + question_bookmarks carry ON DELETE CASCADE into
// questions. Today nothing references class-4 practice rows (verified: 0
// progress rows, 0 bookmarks, in live and local alike), so a re-import is
// currently harmless — but once a child has practised a Class 4 question, a
// re-import would silently delete their progress. A targeted UPDATE never can.
//
// WHY THE ANSWER LETTER IS RECOMPUTED PER ROW
// The key stores the option INDEX in practice.json's option order. The DB row
// holds its own options array, and the two orders are not guaranteed to agree.
// So the chosen option is identified by WHAT IT SAYS and then located in the
// DB row's own array. Anything that cannot be located uniquely is SKIPPED and
// reported, never guessed — this is a children's answer key.
//
// --min-confidence gates what gets applied. Measured accuracy on 250 questions
// with a known answer: 95.2% overall, 99.5% among high-confidence answers.
// So `high` is the safe default and `low` should only be used with review.
//
//   node scripts/examin8/applyPracticeAnswers.js                        # DRY RUN, high only
//   node scripts/examin8/applyPracticeAnswers.js --live
//   node scripts/examin8/applyPracticeAnswers.js --min-confidence medium --live
//   node scripts/examin8/applyPracticeAnswers.js --min-confidence low --live --json-only
// ───────────────────────────────────────────────────────────────────────────

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const ROOT = path.join(__dirname, '..', '..')
require('dotenv').config({ path: path.join(ROOT, 'server', '.env') })
const { Client } = require('pg')

const CLASS_DIR = process.env.CLASS_DIR || 'class4'
const CLASS_LEVEL = parseInt(process.env.CLASS_LEVEL, 10) || 4
const NORM = path.join(ROOT, 'data', 'examin8', CLASS_DIR, 'normalized')
const KEY_FILE = path.join(ROOT, 'data', 'examin8', CLASS_DIR, 'answers', 'practice-answers.json')
const PRACTICE = path.join(NORM, 'practice.json')
const LETTERS = 'ABCDEFGHIJ'.split('')

const LIVE = process.argv.includes('--live')
const JSON_ONLY = process.argv.includes('--json-only')
const DB_ONLY = process.argv.includes('--db-only')
const RANK = { high: 3, medium: 2, low: 1 }
const MIN = (() => {
  const i = process.argv.indexOf('--min-confidence')
  const v = i >= 0 ? String(process.argv[i + 1] || '').toLowerCase() : 'high'
  if (!RANK[v]) { console.error('--min-confidence must be high|medium|low'); process.exit(1) }
  return v
})()

const md5 = (s) => crypto.createHash('md5').update(String(s == null ? '' : s)).digest('hex')

// What an option SAYS, markup aside; image URLs when it has no text, because
// image-only options all strip to "" and would match each other.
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

const loadJSON = (f) => JSON.parse(fs.readFileSync(f, 'utf8'))
const alreadyAnswered = (q) => {
  const o = Array.isArray(q.options) ? q.options : []
  if (o.some((x) => x && x.is_correct === true)) return true
  return q.correct_option != null && q.correct_option !== ''
}

async function main() {
  if (!fs.existsSync(KEY_FILE)) { console.error('No key file at ' + KEY_FILE); process.exit(1) }
  const key = loadJSON(KEY_FILE)

  // Which key entries pass the confidence gate?
  const usable = {}
  const counts = { total: 0, errors: 0, belowGate: 0, usable: 0 }
  const byConf = {}
  for (const [extId, v] of Object.entries(key)) {
    counts.total++
    if (v.error) { counts.errors++; continue }
    byConf[v.confidence] = (byConf[v.confidence] || 0) + 1
    if ((RANK[v.confidence] || 0) < RANK[MIN]) { counts.belowGate++; continue }
    usable[extId] = v
    counts.usable++
  }

  console.log('Apply practice answers — ' + CLASS_DIR)
  console.log('  key file        : ' + KEY_FILE)
  console.log('  key entries     : ' + counts.total + '  ' + JSON.stringify(byConf))
  console.log('  fetch errors    : ' + counts.errors)
  console.log('  gate            : confidence >= ' + MIN)
  console.log('  below gate      : ' + counts.belowGate)
  console.log('  USABLE          : ' + counts.usable)
  console.log('')

  // The practice file is the bridge: it maps ext_id -> question text and the
  // option order the key's index refers to.
  const data = loadJSON(PRACTICE)
  const fileQ = new Map()
  for (const s of data) {
    for (const c of s.chapters || []) {
      for (const q of c.questions || []) fileQ.set(String(q.ext_id), { q, subject: s.subject })
    }
  }

  // ── 1. practice.json ────────────────────────────────────────────────────
  const js = { applied: 0, already: 0, missing: 0, badIdx: 0 }
  if (!DB_ONLY) {
    for (const [extId, v] of Object.entries(usable)) {
      const hit = fileQ.get(extId)
      if (!hit) { js.missing++; continue }
      const q = hit.q
      if (alreadyAnswered(q)) { js.already++; continue }
      const opts = Array.isArray(q.options) ? q.options : []
      const i = v.answerIdx
      if (!(i >= 0 && i < opts.length)) { js.badIdx++; continue }
      opts.forEach((o, j) => { o.is_correct = j === i })
      q.correct_option = opts[i].idx != null && opts[i].idx !== '' ? String(opts[i].idx) : LETTERS[i]
      q.answer_source = 'claude:' + (v.model || 'unknown') + ':' + (v.confidence || 'unknown')
      q.answer_checked_at = v.at || new Date().toISOString()
      js.applied++
    }
    console.log('practice.json')
    console.log('  would set       : ' + js.applied)
    console.log('  already answered: ' + js.already)
    console.log('  ext_id not in file: ' + js.missing)
    console.log('  bad answer index: ' + js.badIdx)
  }

  // ── 2. database ─────────────────────────────────────────────────────────
  const db = { matched: 0, updated: 0, noRow: 0, optAmbiguous: 0, optMissing: 0, already: 0, multiRow: 0 }
  const unresolved = []
  let client = null
  if (!JSON_ONLY) {
    client = new Client({ connectionString: process.env.DATABASE_URL })
    await client.connect()

    const rows = (await client.query(
      `SELECT q.id::text AS id, q.question_html, q.options, q.correct_option
         FROM questions q
         JOIN sections s  ON s.id = q.section_id
         JOIN chapters ch ON ch.id = s.chapter_id
        WHERE s.type_key = 'practice' AND ch.class_level = $1`, [CLASS_LEVEL])).rows

    const byHtml = new Map()
    for (const r of rows) {
      const k = md5(r.question_html)
      if (!byHtml.has(k)) byHtml.set(k, [])
      byHtml.get(k).push(r)
    }
    console.log('')
    console.log('database (' + rows.length + ' class-' + CLASS_LEVEL + ' practice rows)')

    const updates = []
    for (const [extId, v] of Object.entries(usable)) {
      const hit = fileQ.get(extId)
      if (!hit) continue
      const fq = hit.q
      const fileOpts = Array.isArray(fq.options) ? fq.options : []
      const i = v.answerIdx
      if (!(i >= 0 && i < fileOpts.length)) continue

      const target = fingerprint(fileOpts[i].html)
      if (!target) { db.optMissing++; unresolved.push({ extId, why: 'chosen option has no fingerprint' }); continue }

      const cands = byHtml.get(md5(fq.question_html)) || []
      if (!cands.length) { db.noRow++; unresolved.push({ extId, why: 'no DB row with that question text' }); continue }
      if (cands.length > 1) db.multiRow++

      for (const r of cands) {
        const dbOpts = Array.isArray(r.options) ? r.options : []
        const idxs = dbOpts.reduce((a, o, j) => (fingerprint(o.html) === target ? a.concat(j) : a), [])
        if (idxs.length > 1) { db.optAmbiguous++; unresolved.push({ extId, why: 'option ambiguous in DB row ' + r.id }); continue }
        if (idxs.length === 0) { db.optMissing++; unresolved.push({ extId, why: 'option not present in DB row ' + r.id }); continue }
        if (r.correct_option != null && r.correct_option !== '') { db.already++; continue }

        const j = idxs[0]
        const next = dbOpts.map((o, k) => ({ ...o, is_correct: k === j }))
        const letter = next[j].idx != null && next[j].idx !== '' ? String(next[j].idx) : LETTERS[j]
        // Confidence rides along in answer_source because the table has no
        // column for it. Without this, a reviewer cannot tell a 99.5%-accurate
        // high-confidence answer from a low-confidence guess, and the whole
        // batch has to be trusted or redone as one lump.
        updates.push({
          id: r.id,
          options: JSON.stringify(next),
          letter,
          source: 'claude:' + (v.model || 'unknown') + ':' + (v.confidence || 'unknown'),
          at: v.at,
        })
        db.matched++
      }
    }

    console.log('  resolvable      : ' + db.matched)
    console.log('  already answered: ' + db.already)
    console.log('  duplicate text  : ' + db.multiRow + ' questions matched >1 row (each updated on its own options)')
    console.log('  no DB row       : ' + db.noRow)
    console.log('  option ambiguous: ' + db.optAmbiguous)
    console.log('  option missing  : ' + db.optMissing)

    if (LIVE && updates.length) {
      await client.query('BEGIN')
      try {
        for (const u of updates) {
          await client.query(
            `UPDATE questions
                SET options = $2::jsonb,
                    correct_option = $3,
                    answer_source = $4,
                    answer_checked_at = $5::timestamptz
              WHERE id = $1::bigint`,
            [u.id, u.options, u.letter, u.source, u.at || new Date().toISOString()])
          db.updated++
        }
        await client.query('COMMIT')
      } catch (e) {
        await client.query('ROLLBACK')
        console.error('\nDB update rolled back: ' + e.message)
        await client.end()
        process.exit(1)
      }
    }
  }

  if (unresolved.length) {
    const p = path.join(path.dirname(KEY_FILE), 'unresolved.json')
    fs.writeFileSync(p, JSON.stringify(unresolved, null, 2))
    console.log('\n  ' + unresolved.length + ' unresolved, listed in ' + p)
  }

  if (!LIVE) {
    console.log('\nDRY RUN — nothing written. Re-run with --live to apply.')
    if (client) await client.end()
    return
  }

  if (!DB_ONLY && js.applied) {
    fs.copyFileSync(PRACTICE, PRACTICE + '.bak')
    fs.writeFileSync(PRACTICE, JSON.stringify(data, null, 2))
    console.log('\n[ok] practice.json: ' + js.applied + ' answers written (backup at practice.json.bak)')
  }
  if (!JSON_ONLY) console.log('[ok] database: ' + db.updated + ' rows updated')
  if (client) await client.end()
}

main().catch((e) => { console.error('FAILED:', e && e.message ? e.message : e); process.exit(1) })
