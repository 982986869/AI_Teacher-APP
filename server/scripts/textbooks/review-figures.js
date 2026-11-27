'use strict'
// Applies a review to a chapter's figures.json: every entry approved, except the ones
// listed as rejected; a trim [left, top, right, bottom] (fractions of the auto crop)
// becomes a handClip. Then re-run figures.py for the chapter to render the hand clips,
// look at the sheet again, and the file is marked reviewed.
//
//   node scripts/textbooks/review-figures.js review.json
//   review.json: { "book": "jesc1", "done": true, "chapters": { "1": { "reject": ["1.5@7"], "trim": { "1.2@1": [0, 0.22, 0.12, 0] } } } }
//   An entry is named number@page, or number@page(panel) when a page has panels.
//   "skip": [...] marks a good crop that is NOT important (activity set-ups, decorative
//   photos): owner's rule 2026-11-26 — only figures that explain a concept are shown.
const fs = require('fs')
const lib = require('./lib')
const { figuresJsonPath } = require('./figuresSql')

const review = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
const book = lib.loadManifest().find((b) => b.code === review.book)
for (let n = 1; n <= book.chapters; n++) {
  const file = figuresJsonPath(book.code, n, book.classLevel)
  if (!fs.existsSync(file)) continue
  const r = (review.chapters || {})[String(n)] || {}
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'))
  const name = (f) => `${f.number}@${f.page}${f.panel ? f.panel : ''}`
  const used = new Set()
  for (const f of doc.figures) {
    const k = name(f)
    // A bare number@page also covers that page's real panels "(a)", "(b)"; a "#2"
    // duplicate (two captions, same number, no panel) must be named exactly.
    const plain = f.panel && f.panel.startsWith('#') ? null : `${f.number}@${f.page}`
    const trim = (r.trim || {})[k] || (r.trim || {})[plain]
    const rejected = (r.reject || []).includes(k) || (r.reject || []).includes(plain)
    if (rejected) { f.status = 'rejected'; used.add(k); continue }
    const skipped = (r.skip || []).includes(k) || (r.skip || []).includes(plain)
    if (skipped) { f.status = 'skipped'; used.add(k); continue }
    if (trim) {
      const [l, t, rt, b] = trim
      const base = f.clip
      const w = base[2] - base[0]
      const h = base[3] - base[1]
      f.handClip = [base[0] + l * w, base[1] + t * h, base[2] - rt * w, base[3] - b * h].map((v) => Math.round(v * 10) / 10)
      used.add(k)
    }
    f.status = f.captionOnly && !f.handClip ? 'rejected' : 'approved'
  }
  for (const k of [...(r.reject || []), ...(r.skip || []), ...Object.keys(r.trim || {})]) {
    if (![...used].some((u) => u === k || u.startsWith(k))) console.warn(`ch${lib.pad2(n)}: no figure ${k}`)
  }
  doc.reviewed = !!(r.done || review.done) || doc.reviewed
  fs.writeFileSync(file, JSON.stringify(doc, null, 1) + '\n')
  const c = doc.figures.reduce((a, f) => ((a[f.status] = (a[f.status] || 0) + 1), a), {})
  console.log(`ch${lib.pad2(n)}`, JSON.stringify(c), doc.figures.filter((f) => f.handClip).length ? `handClips=${doc.figures.filter((f) => f.handClip).length}` : '')
}
