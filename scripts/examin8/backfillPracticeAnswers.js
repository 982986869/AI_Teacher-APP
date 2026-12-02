'use strict'

// ───────────────────────────────────────────────────────────────────────────
// Backfill a class's PRACTICE answer key FOR FREE from the other normalized
// examin8 datasets that already carry answers (Important Questions, PYQ).
// They share the same examin8 ext_id space, so any practice question whose
// ext_id also appears in those sets gets its answer with zero network calls.
//
// Run this BEFORE any network answer fetch, so the fetch only covers the rest.
//
// WHY THIS MATCHES ON OPTION CONTENT, NOT ON THE ANSWER LETTER
// The same question is stored with its options in a DIFFERENT ORDER in each
// file. Measured on class4: 74% of the overlapping questions have their correct
// option at a different index in practice.json than in important_questions.json.
// Copying `correct_option` across would therefore have been wrong three times in
// four — silently, and in a children's answer key. So the correct option is
// identified by WHAT IT SAYS, then located in the practice file's own option
// list, and the letter is recomputed from that position.
//
// Options are fingerprinted by their text, falling back to their image URLs:
// image-only options strip to an empty string and would otherwise match each
// other (39 such questions in class4 — all four options an <img>).
//
// Idempotent and merge-safe: a question that already has an answer is left
// alone, and re-running adds nothing. Writes a .bak beside the file it edits.
//
//   node scripts/examin8/backfillPracticeAnswers.js                  # DRY RUN
//   node scripts/examin8/backfillPracticeAnswers.js --live           # write
//   CLASS_DIR=class6 node scripts/examin8/backfillPracticeAnswers.js --live
// ───────────────────────────────────────────────────────────────────────────

const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..', '..')
const CLASS_DIR = process.env.CLASS_DIR || 'class4'
const NORM = path.join(ROOT, 'data', 'examin8', CLASS_DIR, 'normalized')
const TARGET = process.env.TARGET || 'practice.json'
const SOURCES = (process.env.SOURCES || 'important_questions.json,pyq.json').split(',')
const LIVE = process.argv.includes('--live')
const LETTERS = 'ABCDEFGHIJ'.split('')

const loadJSON = (f) => JSON.parse(fs.readFileSync(f, 'utf8'))

// Every question in a normalized file, with the subject it sits under so a
// report can name where the answers landed.
function walk(data) {
  const out = []
  for (const s of data || []) {
    for (const c of s.chapters || []) {
      for (const q of c.questions || []) out.push({ q, subject: s.subject, chapter: c.chapter })
    }
  }
  return out
}

// What an option SAYS, independent of how it is marked up. Text when it has
// text; otherwise the image URLs it shows, because stripping tags from an
// image-only option leaves "" and every such option would match every other.
function fingerprint(html) {
  const raw = String(html == null ? '' : html)
  const text = raw
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, String.fromCharCode(39))
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
  if (text) return 't:' + text
  const imgs = [...raw.matchAll(/<img[^>]+src\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1].trim())
  return imgs.length ? 'i:' + imgs.join(',') : ''
}

// Does this question already have an answer? Either representation counts.
const answered = (q) => {
  const opts = Array.isArray(q.options) ? q.options : []
  if (opts.some((o) => o && o.is_correct === true)) return true
  return q.correct_option != null && q.correct_option !== ''
}

// The HTML of the correct option in a question that HAS an answer.
function correctHtml(q) {
  const opts = Array.isArray(q.options) ? q.options : []
  const flagged = opts.find((o) => o && o.is_correct === true)
  if (flagged) return flagged.html
  if (q.correct_option != null && q.correct_option !== '') {
    const i = LETTERS.indexOf(String(q.correct_option).trim().toUpperCase())
    if (i >= 0 && opts[i]) return opts[i].html
  }
  return null
}

function main() {
  const targetPath = path.join(NORM, TARGET)
  if (!fs.existsSync(targetPath)) {
    console.error('No ' + TARGET + ' in ' + NORM)
    process.exit(1)
  }

  // 1. Collect every answer the sibling datasets know, keyed by ext_id.
  console.log('Reading answer sources — ' + CLASS_DIR)
  const known = new Map()
  for (const name of SOURCES) {
    const p = path.join(NORM, name.trim())
    if (!fs.existsSync(p)) {
      console.log('  (no ' + name.trim() + ' — skipped)')
      continue
    }
    let n = 0
    for (const { q } of walk(loadJSON(p))) {
      const html = correctHtml(q)
      if (html == null) continue
      const fp = fingerprint(html)
      if (!fp) continue
      if (!known.has(String(q.ext_id))) {
        known.set(String(q.ext_id), fp)
        n++
      }
    }
    console.log('  ' + name.trim() + ': ' + n + ' answers')
  }
  console.log('  -> ' + known.size + ' distinct answered ext_ids\n')

  // 2. Walk practice and fill what can be filled.
  const data = loadJSON(targetPath)
  const all = walk(data)
  const stats = { total: 0, already: 0, filled: 0, noSource: 0, ambiguous: 0, notFound: 0 }
  const bySubject = {}

  for (const { q, subject } of all) {
    stats.total++
    bySubject[subject] = bySubject[subject] || { total: 0, filled: 0 }
    bySubject[subject].total++

    if (answered(q)) {
      stats.already++
      continue
    }
    const target = known.get(String(q.ext_id))
    if (!target) {
      stats.noSource++
      continue
    }

    const opts = Array.isArray(q.options) ? q.options : []
    const hits = opts.reduce((a, o, i) => (fingerprint(o.html) === target ? a.concat(i) : a), [])
    if (hits.length > 1) {
      stats.ambiguous++
      continue
    }
    if (hits.length === 0) {
      stats.notFound++
      continue
    }

    // Write BOTH representations, because the importer and the app each read a
    // different one: options[].is_correct and the correct_option letter.
    const i = hits[0]
    opts.forEach((o, j) => {
      o.is_correct = j === i
    })
    q.correct_option =
      opts[i].idx != null && opts[i].idx !== '' ? String(opts[i].idx) : LETTERS[i]
    q.answer_source = 'backfill:' + SOURCES.map((s) => s.trim().replace('.json', '')).join('+')

    stats.filled++
    bySubject[subject].filled++
  }

  console.log(TARGET + ' — ' + CLASS_DIR)
  console.log('| Subject | Questions | Answers filled |')
  console.log('|---|---|---|')
  const keys = Object.keys(bySubject).sort((a, b) => bySubject[b].filled - bySubject[a].filled)
  for (const k of keys) {
    console.log('| ' + k + ' | ' + bySubject[k].total + ' | ' + bySubject[k].filled + ' |')
  }
  console.log('')
  console.log('  total questions      : ' + stats.total)
  console.log('  already had answers  : ' + stats.already)
  console.log('  FILLED from siblings : ' + stats.filled)
  console.log('  no sibling answer    : ' + stats.noSource)
  console.log('  ambiguous match      : ' + stats.ambiguous)
  console.log('  option not found     : ' + stats.notFound)
  console.log('  still unanswered     : ' + (stats.total - stats.already - stats.filled))

  if (!LIVE) {
    console.log('\nDRY RUN — nothing written. Re-run with --live to apply.')
    return
  }
  if (!stats.filled) {
    console.log('\nNothing to write.')
    return
  }
  fs.copyFileSync(targetPath, targetPath + '.bak')
  fs.writeFileSync(targetPath, JSON.stringify(data, null, 2))
  console.log('\n[ok] wrote ' + stats.filled + ' answers into ' + targetPath)
  console.log('     backup: ' + targetPath + '.bak')
}

main()
