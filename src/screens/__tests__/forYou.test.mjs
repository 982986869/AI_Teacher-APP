// node --test src/screens/__tests__/forYou.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { kindLabel, newCount, subjectsOf, sortItems, visibleItems, filterCounts, whenLabel, tileLine, mergeWithBooks } from '../forYou.js';

const items = [
  { id: 'a', title: 'Fractions worksheet', kind: 'file', fileMime: 'application/pdf', subject: 'Maths', addedAt: '2026-12-01T10:00:00Z', openedAt: '2026-12-01T12:00:00Z' },
  { id: 'b', title: 'Photosynthesis video', kind: 'link', subject: 'Science', addedAt: '2026-12-02T10:00:00Z', openedAt: null },
  { id: 'c', title: 'Revise Q1-5', kind: 'note', subject: '', note: 'Do the fractions questions', addedAt: '2026-11-30T10:00:00Z', openedAt: null },
  { id: 'd', title: 'Leaf diagram', kind: 'file', fileMime: 'image/png', subject: 'Science', addedAt: '2026-12-02T09:00:00Z', openedAt: '2026-12-02T11:00:00Z' },
];

test('kinds as a student says them', () => {
  assert.deepEqual(items.map(kindLabel), ['PDF', 'Video / link', 'Note', 'Image']);
});

test('new first, then newest; counts and subjects', () => {
  assert.deepEqual(sortItems(items).map((x) => x.id), ['b', 'c', 'd', 'a']);
  assert.equal(newCount(items), 2);
  assert.deepEqual(subjectsOf(items), ['Maths', 'Science']);
  assert.deepEqual(filterCounts(items), { all: 4, new: 2, study: 0, file: 2, link: 1, note: 1 });
});

test('chip, subject and search narrow the list together', () => {
  assert.deepEqual(visibleItems(items, { filter: 'new' }).map((x) => x.id), ['b', 'c']);
  assert.deepEqual(visibleItems(items, { filter: 'file' }).map((x) => x.id), ['d', 'a']);
  assert.deepEqual(visibleItems(items, { subject: 'Science' }).map((x) => x.id), ['b', 'd']);
  assert.deepEqual(visibleItems(items, { query: 'FRACTIONS' }).map((x) => x.id), ['c', 'a']);   // title or note
  assert.deepEqual(visibleItems(items, { filter: 'new', subject: 'Maths' }), []);
});

test('when labels and the Home tile line', () => {
  const now = Date.parse('2026-12-03T10:00:00Z');
  assert.equal(whenLabel('2026-12-03T08:00:00Z', now), 'Today');
  assert.equal(whenLabel('2026-12-02T08:00:00Z', now), 'Yesterday');
  assert.equal(whenLabel('2026-11-29T08:00:00Z', now), '4 days ago');
  assert.equal(tileLine({ fresh: 2, total: 4, books: 1 }), '2 new from your teacher · 1 book');
  assert.equal(tileLine({ fresh: 0, total: 1, books: 0 }), '1 item from your teacher');
  assert.equal(tileLine({}), 'Notes, practice and quizzes');
});

test('one list: a book attached to a PDF is not listed twice; a book shared alone is a row', () => {
  const items = [
    { id: 'a', kind: 'file', title: 'Ch 1 PDF', fileMime: 'application/pdf', bookId: 'B1' },
    { id: 'b', kind: 'note', title: 'Read p. 4' },
  ];
  const books = [{ id: 'B1', title: 'Ch 1 PDF', chapters: 1 }, { id: 'B2', title: 'Science', subject: 'Science', chapters: 3 }];
  const all = mergeWithBooks(items, books);
  assert.deepEqual(all.map((x) => x.id), ['a', 'b', 'book:B2']);
  assert.equal(kindLabel(all[2]), 'Study material');
  assert.equal(newCount(all), 2);                        // books are never "new"
  const study = visibleItems(all, { filter: 'study' }).map((x) => x.id).sort();
  assert.deepEqual(study, ['a', 'book:B2']);             // the PDF with a book, and the book
  assert.equal(filterCounts(all).file, 1);
});
