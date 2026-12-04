'use strict'
// Books reach only the students they are shared with (book_recipients): the shelf, the
// chapter list and every section. Real DB; skips without DATABASE_URL. Needs
// prisma/sql/book_recipients.sql. Fixed ids, cleaned before and after.

try { require('dotenv').config() } catch (_) { /* optional */ }
const test = require('node:test')
const assert = require('node:assert/strict')

const hasDb = !!process.env.DATABASE_URL
const db = hasDb ? require('../src/config/database') : null
const books = hasDb ? require('../src/services/books.service') : null

const id = (n) => `00000000-0000-4000-8000-0000000eb${String(n).padStart(3, '0')}`
const S1 = id(1); const S2 = id(2); const T1 = id(3)
const B = id(11); const C = id(21)

async function cleanup() {
  await db.$executeRawUnsafe(`DELETE FROM books WHERE id = $1::uuid`, B)
  await db.$executeRawUnsafe(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [S1, S2, T1])
}

test.before(async () => {
  if (!hasDb) return
  await cleanup()
  const user = (uid, name, type) => db.$executeRawUnsafe(
    `INSERT INTO users (id, name, email, grade, account_type, "updatedAt") VALUES ($1::uuid, $2, $3, 'Class 10', $4, now())`,
    uid, name, `${uid}@test.invalid`, type)
  await user(S1, 'Share Student One', 'student')
  await user(S2, 'Share Student Two', 'student')
  await user(T1, 'Share Teacher', 'teacher')
  await db.$executeRawUnsafe(`INSERT INTO books (id, title, class_level, status, published) VALUES ($1::uuid, 'Shared Test Book', 10, 'ready', true)`, B)
  await db.$executeRawUnsafe(`INSERT INTO book_chapters (id, book_id, position, title, visible, text) VALUES ($1::uuid, $2::uuid, 1, 'Ch 1', true, 'x')`, C, B)
  await db.$executeRawUnsafe(`INSERT INTO book_content (chapter_id, kind, payload, status) VALUES ($1::uuid, 'quiz', '{"questions":[]}'::jsonb, 'published')`, C)
})
test.after(async () => { if (!hasDb) return; await cleanup(); await db.$disconnect() })

const shelf = async (uid) => (await books.visibleBooksFor(10, uid)).map((b) => b.id)

test('a published book reaches nobody until it is shared', { skip: !hasDb }, async () => {
  assert.ok(!(await shelf(S1)).includes(B))
  assert.deepEqual(await books.visibleChapters(B, S1), [])
  assert.equal(await books.visibleContent(C, 'quiz', S1), null)
  assert.equal(await books.visibleContent(C, 'quiz', null), null)     // no user, nothing
})

test('shared with one student: only that student gets shelf, chapters and content', { skip: !hasDb }, async () => {
  const added = await books.addRecipients(B, [S1, T1, 'not-a-uuid'], null)
  assert.equal(added, 1)                                              // the teacher and junk are dropped
  assert.ok((await shelf(S1)).includes(B))
  assert.ok(!(await shelf(S2)).includes(B))
  assert.equal((await books.visibleChapters(B, S1)).length, 1)
  assert.deepEqual(await books.visibleChapters(B, S2), [])
  assert.ok(await books.visibleContent(C, 'quiz', S1))
  assert.equal(await books.visibleContent(C, 'quiz', S2), null)
  assert.deepEqual((await books.recipients(B)).map((r) => r.id), [S1])
  assert.equal(await books.addRecipients(B, [S1]), 0)                // already shared
})

test('the other gates still hold, and removing a student closes it again', { skip: !hasDb }, async () => {
  await books.setBookPublished(B, false)
  assert.ok(!(await shelf(S1)).includes(B))
  assert.deepEqual(await books.visibleChapters(B, S1), [])
  assert.equal(await books.visibleContent(C, 'quiz', S1), null)
  await books.setBookPublished(B, true)
  assert.equal(await books.removeRecipient(B, S1), 1)
  assert.ok(!(await shelf(S1)).includes(B))
  assert.equal(await books.visibleContent(C, 'quiz', S1), null)
})
