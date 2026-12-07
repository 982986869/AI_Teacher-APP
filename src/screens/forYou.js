// src/screens/forYou.js
// Pure helpers for the student's Study Kit: ONE list of everything the teacher gave —
// files, video links and notes (GET /api/my-content) and, since 2026-12-04, the books
// shared with them (GET /api/books) that are not already attached to one of those items.
// Items: [{ id, title, kind: 'file'|'link'|'note'|'book', subject, chapter, note, fileUrl,
//          fileName, fileMime, linkUrl, addedAt, openedAt, bookId?, book? }]

export const isImage = (it) => it.kind === 'file' && /^image\//.test(it.fileMime || '');

// What kind of thing it is, as a student would say it.
export function kindLabel(it) {
  if (it.kind === 'book') return 'Study material';
  if (it.kind === 'link') return 'Video / link';
  if (it.kind === 'note') return 'Note';
  if (isImage(it)) return 'Image';
  return (it.fileMime || '').includes('pdf') ? 'PDF' : 'File';
}

// The filter chips, in order. `match` decides membership.
export const FILTERS = [
  { key: 'all', label: 'All', match: () => true },
  { key: 'new', label: 'New', match: (it) => !it.openedAt },
  // Anything that opens notes, practice and quiz: a shared book, or a PDF that carries one.
  { key: 'study', label: 'Study material', match: (it) => it.kind === 'book' || !!it.bookId },
  { key: 'file', label: 'Files', match: (it) => it.kind === 'file' },
  { key: 'link', label: 'Videos & links', match: (it) => it.kind === 'link' },
  { key: 'note', label: 'Notes', match: (it) => it.kind === 'note' },
];

export const newCount = (items = []) => items.filter((it) => !it.openedAt).length;

// Subjects present, alphabetically; items with no subject are not a chip of their own.
export const subjectsOf = (items = []) =>
  [...new Set(items.map((it) => (it.subject || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));

// Not-yet-opened first, then newest first.
export function sortItems(items = []) {
  return [...items].sort((a, b) => {
    const na = a.openedAt ? 1 : 0; const nb = b.openedAt ? 1 : 0;
    if (na !== nb) return na - nb;
    return String(b.addedAt || '').localeCompare(String(a.addedAt || ''));
  });
}

/**
 * Teacher items plus the shared books, each thing ONCE. A book that came with a PDF is
 * already reachable from that PDF's item (its "Notes, practice & quiz" button), so it is
 * not listed again; only books shared on their own become rows. Books are never "new"
 * (the server does not track opening them), so they carry openedAt to stay out of New.
 */
export function mergeWithBooks(items = [], books = []) {
  const attached = new Set(items.map((it) => it.bookId).filter(Boolean));
  return [
    ...items,
    ...books.filter((b) => !attached.has(b.id)).map((b) => ({
      id: `book:${b.id}`, kind: 'book', title: b.title, subject: b.subject || null,
      chapters: b.chapters || 0, openedAt: 'n/a', book: b,
    })),
  ];
}

// The list a chip + subject + search produce.
export function visibleItems(items = [], { filter = 'all', subject = null, query = '' } = {}) {
  const f = FILTERS.find((x) => x.key === filter) || FILTERS[0];
  const q = query.trim().toLowerCase();
  return sortItems(items).filter((it) =>
    f.match(it)
    && (!subject || (it.subject || '').trim() === subject)
    && (!q || [it.title, it.subject, it.chapter, it.note, it.fileName].some((s) => String(s || '').toLowerCase().includes(q))));
}

// How many of each chip, for the "(3)" on it.
export const filterCounts = (items = []) => Object.fromEntries(FILTERS.map((f) => [f.key, items.filter(f.match).length]));

// "Today" · "Yesterday" · "3 days ago" · "12 Nov" (local date).
export function whenLabel(iso, now = Date.now()) {
  if (!iso) return '';
  const d = new Date(iso);
  const days = Math.floor((now - d.getTime()) / 86400000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return `${days} days ago`;
  const M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${d.getDate()} ${M[d.getMonth()]}`;
}

// The Home tile's one-line summary of both tabs.
export function tileLine({ fresh = 0, total = 0, books = 0 } = {}) {
  const parts = [];
  if (fresh) parts.push(`${fresh} new from your teacher`);
  else if (total) parts.push(`${total} item${total === 1 ? '' : 's'} from your teacher`);
  if (books) parts.push(`${books} book${books === 1 ? '' : 's'}`);
  return parts.join(' · ') || 'Notes, practice and quizzes';
}
