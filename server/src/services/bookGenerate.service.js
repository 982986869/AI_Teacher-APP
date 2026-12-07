'use strict'

// Turns a chapter's extracted text into the four kinds of content an admin files
// under sub-sections: notes, quiz, practice questions, and resources.
//
// Everything produced lands as `draft`. A quiz generated from an OCR'd page is
// occasionally wrong, and once it is in front of students it is the platform's
// content, not the model's — so a person approves it first. That is the same
// draft → published flow the activities table already uses.
//
// Generation is per chapter, on demand. A 15-chapter book generated up front is
// 60 model calls for content most students will never open.

const { getAIProvider } = require('../providers')
const books = require('./books.service')
const bookConcepts = require('./bookConcepts.service')
const db = require('../config/database')

// Enough text to teach from, short enough to stay well inside a context window and
// a sane per-call cost. Raised from 14k on 2026-12-04: at 14k a long chapter was mostly
// unread, so its quiz and practice only covered the opening pages.
const MAX_CHARS = 30000

// How many of each a chapter gets. The admin and the student app both say "10 questions",
// so validate() holds the model to these numbers.
const QUIZ_COUNT = 10
const PRACTICE_COUNT = 10

const SHAPES = {
  notes: `{"summary": "2-3 sentence overview",
  "sections": [{"heading": "...", "points": ["...", "..."]}],
  "keyTerms": [{"term": "...", "meaning": "..."}]}`,
  quiz: `{"questions": [{"q": "...", "options": ["A","B","C","D"], "answer": 0, "difficulty": "easy|medium|hard", "explanation": "..."}]}`,
  practice: `{"questions": [{"q": "...", "answer": "...", "marks": 2, "difficulty": "easy|medium|hard"}]}`,
  resource: `{"items": [{"title": "...", "type": "formula|diagram|definition|example", "body": "..."}]}`,
}

// What to make, kind by kind. Counts and mixes are exact, so every chapter's quiz and
// practice feel the same to a student.
const BRIEF = {
  notes: [
    'Write revision notes: a 2-3 sentence summary, then 4-7 sections that follow the order of the chapter.',
    'Each section has 3-6 short points. One idea per point, in full sentences a student can revise from.',
    'Then 5-10 key terms with a one-line meaning each.',
  ],
  quiz: [
    `Write exactly ${QUIZ_COUNT} multiple-choice questions: 4 easy, 4 medium, 2 hard, in that order.`,
    'Easy = recall a fact or term. Medium = understand or apply it. Hard = reason across two ideas of the chapter.',
    'Each question has exactly 4 options and exactly one correct answer ("answer" is its index, 0-3).',
    'Wrong options must be believable — common mistakes, not silly ones. Do not use "all of the above" or "none of the above".',
    'Spread the questions over the whole chapter, not just its first pages. Do not repeat a question.',
    '"explanation" says in one or two sentences why the right answer is right.',
  ],
  practice: [
    `Write exactly ${PRACTICE_COUNT} written questions, like a school exam: 3 short (2 marks, easy), 4 medium (3 marks, medium), 3 long (5 marks, hard), in that order.`,
    '"answer" is a model answer a student could write in the exam: 2 marks = 2-3 sentences, 3 marks = 3-5 sentences or points, 5 marks = a full answer in points.',
    'Mix question types: define, explain why, give differences, give examples, describe a process.',
    'Spread the questions over the whole chapter. Do not repeat a quiz-style one-word question.',
  ],
  resource: [
    'Collect 5-8 things a student keeps for quick revision: definitions, formulas, worked examples, and diagrams written as a short flow or labelled list (e.g. "A → B → C").',
    'Only include a formula if the chapter has one.',
  ],
}

// A chapter printed in Hindi gets Hindi material; everything else is English. Counted on
// the text itself, because a book's title or subject does not say which medium it is.
function isHindi(text) {
  const t = String(text || '').slice(0, 4000)
  const deva = (t.match(/[ऀ-ॿ]/g) || []).length
  const latin = (t.match(/[A-Za-z]/g) || []).length
  return deva > latin
}

function prompt(kind, { subject, classLevel, chapterTitle, text }) {
  const who = `Class ${classLevel || '?'}${subject ? ' ' + subject : ''} student in India (CBSE)`
  const hindi = isHindi(text)
  return [
    `You are an experienced teacher preparing study material for a ${who}.`,
    `Chapter: "${chapterTitle}"`,
    '',
    'Use ONLY the chapter text below. Do not add facts it does not contain —',
    'if something is not in the text, leave it out rather than filling the gap.',
    'Ignore page headers, page numbers, and the exercise questions printed at the end of the chapter as content to copy.',
    `Use simple, clear words ${classLevel ? `a Class ${classLevel}` : 'a school'} student understands. Short sentences.`,
    hindi
      ? 'The chapter is in Hindi, so write everything in Hindi (Devanagari script).'
      : 'Write everything in English.',
    '',
    ...BRIEF[kind],
    '',
    'Reply with JSON only, no prose and no code fence, in exactly this shape:',
    SHAPES[kind],
    '',
    '--- CHAPTER TEXT ---',
    String(text || '').slice(0, MAX_CHARS),
  ].join('\n')
}

// A model asked for JSON usually returns JSON, and occasionally returns JSON wearing
// a code fence or a sentence of introduction. Recover rather than fail the job.
function parseJson(raw) {
  let s = String(raw || '').trim()
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  const start = s.search(/[[{]/)
  if (start > 0) s = s.slice(start)
  const end = Math.max(s.lastIndexOf('}'), s.lastIndexOf(']'))
  if (end > 0 && end < s.length - 1) s = s.slice(0, end + 1)
  return JSON.parse(s)
}

// Reject a shape the app cannot render, before it reaches a review queue and looks
// like something a human should judge.
function validate(kind, data) {
  const bad = (m) => { throw new Error(`Generated ${kind} was unusable: ${m}`) }
  if (!data || typeof data !== 'object') bad('not an object')
  if (kind === 'notes') {
    if (!Array.isArray(data.sections) || !data.sections.length) bad('no sections')
    if (data.sections.some((s) => !s.heading || !Array.isArray(s.points))) bad('a section is missing a heading or points')
  }
  if (kind === 'quiz') {
    if (!Array.isArray(data.questions) || !data.questions.length) bad('no questions')
    data.questions.forEach((q, i) => {
      if (!q.q) bad(`question ${i + 1} has no text`)
      if (!Array.isArray(q.options) || q.options.length < 2) bad(`question ${i + 1} has too few options`)
      if (!Number.isInteger(q.answer) || q.answer < 0 || q.answer >= q.options.length) bad(`question ${i + 1} has an answer index outside its options`)
    })
  }
  if (kind === 'practice') {
    if (!Array.isArray(data.questions) || !data.questions.length) bad('no questions')
    if (data.questions.some((q) => !q.q)) bad('a question has no text')
  }
  if (kind === 'resource') {
    if (!Array.isArray(data.items) || !data.items.length) bad('no items')
    if (data.items.some((i) => !i.title || !i.body)) bad('an item is missing a title or body')
  }
  return true
}

// Generated quiz and practice must come to 10. A short chapter can leave the model a
// question or two short; fewer than 8 means it did not follow the brief, and failing (so
// "Generate missing" retries it) beats a thin quiz. Extra questions are cut. Only for what
// the model wrote — validate() alone checks a teacher's hand edit, which may keep fewer.
function fitCount(kind, data) {
  const want = kind === 'quiz' ? QUIZ_COUNT : kind === 'practice' ? PRACTICE_COUNT : 0
  if (!want) return data
  if (data.questions.length < want - 2) throw new Error(`Generated ${kind} was unusable: only ${data.questions.length} questions (expected ${want})`)
  data.questions = data.questions.slice(0, want)
  return data
}

async function generate(chapterId, kind) {
  if (!books.KINDS.includes(kind)) throw new Error(`Unknown kind: ${kind}`)
  const ch = await books.chapterText(chapterId)
  if (!ch) throw new Error('Chapter not found')
  if (!ch.text || ch.text.trim().length < 200) throw new Error('This chapter has too little text to generate from.')

  const provider = getAIProvider()
  const raw = await provider.complete({
    prompt: prompt(kind, { subject: ch.subject, classLevel: ch.class_level, chapterTitle: ch.title, text: ch.text }),
    maxTokens: 8000,   // 10 practice questions with 5-mark model answers, in Hindi, run long
  })

  const data = parseJson(typeof raw === 'string' ? raw : (raw && (raw.text || raw.answer)) || '')
  validate(kind, data)
  fitCount(kind, data)

  const id = await books.saveContent(chapterId, kind, {
    title: ch.title,
    payload: data,
    source: 'ai',
    model: (raw && raw.model) || null,
  })

  // Work out which catalog concepts this chapter teaches, so a student's shelf
  // can lead with the chapters covering what they are weakest on. Idempotent and
  // deliberately not awaited: it costs one embedding call, it never throws, and
  // generation must not get slower or fail because the mapping did.
  bookConcepts.linkChapter(chapterId).catch(() => {})

  return { id, kind, chapterId }
}

// Every kind for every chapter of a book, one model call at a time. A kind that already has
// content is skipped, so running it again never redoes or overwrites work. A chapter that
// fails is logged and the rest carry on. Everything lands as draft: the admin reads it in
// Books and publishes it there, so nothing here reaches a student.
async function generateBook(bookId) {
  const chapters = await db.$queryRawUnsafe(
    `SELECT c.id::text AS id, c.title FROM "book_chapters" c WHERE c.book_id = $1::uuid ORDER BY c.position`, bookId)
  const made = []
  let lastError = null
  for (const ch of chapters) {
    const have = await db.$queryRawUnsafe(
      `SELECT kind FROM "book_content" WHERE chapter_id = $1::uuid`, ch.id)
    const done = new Set(have.map((r) => r.kind))
    for (const kind of books.KINDS) {
      if (done.has(kind)) continue
      try {
        await generate(ch.id, kind)
        made.push(kind)
      } catch (e) {
        lastError = String(e.message || e)
        console.error(`[book-generate] ${bookId} "${ch.title}" ${kind}: ${lastError}`)
      }
    }
  }
  // Keep the reason a run left parts missing (e.g. the AI account out of credits) on the
  // book, so the admin's AI box can say why instead of a bare "Nothing generated". A run
  // with no failures clears it. books.error is otherwise only set when reading the PDF
  // failed (status 'failed'), and this never touches status.
  await db.$executeRawUnsafe(`UPDATE "books" SET error = $2 WHERE id = $1::uuid AND status = 'ready'`,
    bookId, lastError ? lastError.slice(0, 500) : null).catch(() => {})
  return { chapters: chapters.length, generated: made.length, error: lastError }
}

// Books whose generation is already running, so a double click or a retry never starts two.
const running = new Set()

// Fire-and-forget: the upload request returns at once and generation continues behind it.
function startBookGeneration(bookId) {
  if (running.has(bookId)) return false
  running.add(bookId)
  generateBook(bookId)
    .catch((e) => console.error(`[book-generate] ${bookId} failed: ${e.message || e}`))
    .finally(() => running.delete(bookId))
  return true
}

// Is this book's generation running right now (in this server process)?
const isGenerating = (bookId) => running.has(bookId)

module.exports = { generate, generateBook, startBookGeneration, isGenerating, parseJson, validate, fitCount, prompt, isHindi, MAX_CHARS, QUIZ_COUNT, PRACTICE_COUNT }
