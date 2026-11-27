'use strict'
// Writes a book's reviewed, approved figures as ONE .sql file for the deployer:
//
//   node scripts/textbooks/export-figures.js --book jesc1
//   → data/textbooks/figures/jesc1-figures.sql   (not committed; hand it over)
//
// On the server, after prisma/sql/textbook_figures.sql:   psql "$DATABASE_URL" -f jesc1-figures.sql
// Rows find their chapter/topic by book code + numbers, so ids may differ between
// databases. Idempotent, one transaction. Never hand over a pg_dump of the table instead:
// its ids are local.
const fs = require('fs')
const path = require('path')
const lib = require('./lib')
const { chapterSql, FIG_DIR } = require('./figuresSql')

const args = lib.parseArgs()
if (!args.book) { console.error('--book <code> is required'); process.exit(1) }
const book = lib.loadManifest().find((b) => b.code === args.book)
if (!book) { console.error(`unknown book ${args.book}`); process.exit(1) }

const out = path.join(FIG_DIR, `${book.code}-figures.sql`)
const fd = fs.openSync(out, 'w')
fs.writeSync(fd, `-- NCERT figures for ${book.code} (Class ${book.classLevel} ${book.subject}). Generated ${new Date().toISOString()}.\n-- Run AFTER prisma/sql/textbook_figures.sql and after the textbooks themselves are seeded.\n\\set ON_ERROR_STOP on\nBEGIN;\n`)
let shown = 0
let unmapped = 0
for (let n = 1; n <= book.chapters; n++) {
  const r = chapterSql(book, n)
  if (r.skipped) { console.log(`  ch${lib.pad2(n)} skipped (${r.skipped})`); continue }
  fs.writeSync(fd, `-- ch${lib.pad2(n)}\n${r.statements.join('\n')}\n`)
  shown += r.counts.approved
  unmapped += r.counts.unmapped
}
fs.writeSync(fd, 'COMMIT;\n')
fs.closeSync(fd)
console.log(`${out}: ${shown} figures linked to topics, ${unmapped} unmapped (${(fs.statSync(out).size / 1e6).toFixed(1)} MB)`)
