'use strict'
// Loads the reviewed, approved figures of a book into textbook_figures (the local
// Docker database, or any database DATABASE_URL points at). Re-runnable.
//
//   node scripts/textbooks/seed-figures.js --book jesc1 [--chapter 6]
//
// Needs prisma/sql/textbook_figures.sql applied and the PNGs from figures.py on disk.
// For AWS, use export-figures.js instead: it writes the same statements to one .sql file.
require('dotenv').config({ path: require('path').join(__dirname, '..', '..', '.env') })
const { PrismaClient } = require('@prisma/client')
const lib = require('./lib')
const { chapterSql } = require('./figuresSql')

const db = new PrismaClient()

;(async () => {
  const args = lib.parseArgs()
  if (!args.book) throw new Error('--book <code> is required')
  const book = lib.loadManifest().find((b) => b.code === args.book)
  if (!book) throw new Error(`unknown book ${args.book}`)
  const total = { approved: 0, unmapped: 0 }
  for (let n = 1; n <= book.chapters; n++) {
    if (args.chapter && Number(args.chapter) !== n) continue
    const r = chapterSql(book, n)
    if (r.skipped) { console.log(`  ch${lib.pad2(n)} skipped (${r.skipped})`); continue }
    await db.$transaction(r.statements.map((s) => db.$executeRawUnsafe(s)))
    total.approved += r.counts.approved
    total.unmapped += r.counts.unmapped
    console.log(`  ch${lib.pad2(n)} ${r.counts.approved} shown, ${r.counts.unmapped} unmapped`)
  }
  console.log(`${book.code}: ${total.approved} figures linked to topics, ${total.unmapped} stored but never shown`)
  await db.$disconnect()
})().catch(async (e) => { console.error('SEED ERROR:', e.message); await db.$disconnect(); process.exit(1) })
