'use strict'
// The SQL that puts a reviewed chapter's figures into textbook_figures. One builder,
// two users: seed-figures.js runs it against a database it can reach (local Docker),
// export-figures.js writes it to a .sql file for whoever deploys (AWS). Rows look the
// chapter and topic up by natural key (book code, chapter number, topic number), never
// by local id, so the same statements are right on every database.
//
// Only "approved" entries of a file marked "reviewed": true are written. A figure whose
// crop changed gets a NEW row (new id): the image route is cached as immutable, so a
// changed picture under an old id would never reach a phone that has seen it.
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const lib = require('./lib')
const { homeTopics } = require('../../src/utils/figureRefs')

const FIG_DIR = path.join(__dirname, '..', '..', 'data', 'textbooks', 'figures')
const figuresJsonPath = (code, n, classLevel) => path.join(lib.bookJsonDir(code, classLevel), `ch${lib.pad2(n)}.figures.json`)

const q = (s) => `'${String(s).replace(/'/g, "''")}'`

// → { statements: string[], counts } or { skipped: reason }
function chapterSql(book, n) {
  const file = figuresJsonPath(book.code, n, book.classLevel)
  if (!fs.existsSync(file)) return { skipped: 'no figures.json' }
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (!doc.reviewed) return { skipped: 'not reviewed' }
  const ch = JSON.parse(fs.readFileSync(lib.chapterJsonPath(book.code, n, book.classLevel), 'utf8'))
  const home = homeTopics(ch.topics)
  const chapterNo = doc.chapterNumber || ch.chapterNumber || n
  const chapterRef = `(SELECT c.id FROM textbook_chapters c JOIN textbooks b ON b.id = c.book_id WHERE b.code = ${q(book.code)} AND c.number = ${chapterNo})`

  const keep = []
  const statements = []
  const counts = { approved: 0, unmapped: 0 }
  for (const f of doc.figures) {
    if (f.status !== 'approved') continue
    const png = path.join(FIG_DIR, f.file)
    if (!fs.existsSync(png)) throw new Error(`${book.code} ch${lib.pad2(n)} Fig ${f.number}: approved but ${f.file} is missing — re-run figures.py`)
    const bytes = fs.readFileSync(png)
    const md5 = crypto.createHash('md5').update(bytes).digest('hex')
    const panel = f.panel || ''
    const topicNo = home.get(f.number) || null
    const status = topicNo ? 'approved' : 'unmapped'
    counts[status]++
    const key = `chapter_id = ${chapterRef} AND number = ${q(f.number)} AND panel = ${q(panel)} AND page = ${Number(f.page)}`
    keep.push(`(${q(f.number)}, ${q(panel)}, ${Number(f.page)})`)
    statements.push(`DELETE FROM textbook_figures WHERE ${key} AND md5(png) <> ${q(md5)};`)
    const topicRef = topicNo ? `(SELECT t.id FROM textbook_topics t WHERE t.chapter_id = ${chapterRef} AND t.number = ${q(topicNo)})` : 'NULL'
    statements.push(
      `INSERT INTO textbook_figures (chapter_id, topic_id, number, panel, caption, page, width, height, bytes, png, status) VALUES (` +
      `${chapterRef}, ${topicRef}, ${q(f.number)}, ${q(panel)}, ${q(f.caption)}, ${Number(f.page)}, ${Number(f.width)}, ${Number(f.height)}, ${bytes.length}, ` +
      `decode('${bytes.toString('hex')}', 'hex'), ${q(status)}) ` +
      `ON CONFLICT (chapter_id, number, panel, page) DO UPDATE SET topic_id = EXCLUDED.topic_id, caption = EXCLUDED.caption, ` +
      `width = EXCLUDED.width, height = EXCLUDED.height, status = EXCLUDED.status;`,
    )
  }
  // A figure rejected since the last seed leaves the database.
  statements.push(keep.length
    ? `DELETE FROM textbook_figures WHERE chapter_id = ${chapterRef} AND (number, panel, page) NOT IN (${keep.join(', ')});`
    : `DELETE FROM textbook_figures WHERE chapter_id = ${chapterRef};`)
  return { statements, counts }
}

module.exports = { chapterSql, figuresJsonPath, FIG_DIR }
