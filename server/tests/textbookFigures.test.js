'use strict'
// Book figures in textbook lessons: which figures a lesson is offered (loadSource), how
// the prompt lists them, and how the validator keeps or drops a slide's figureId.
const test = require('node:test')
const assert = require('node:assert/strict')

const { createBooksService } = require('../src/services/textbooks.service')
const { buildSourceBlock, buildFiguresBlock } = require('../src/prompts/lessonGeneration.prompt')
const { parseAndValidateLesson } = require('../src/providers/ai/AnthropicProvider')

function fakeDb({ withFigures = true, figuresThrow = false } = {}) {
  const book = { id: 2n, code: 'jesc1', class_level: 10, subject: 'Science', subject_slug: 'science', title: 'Science' }
  const chapter = { id: 20n, book_id: 2n, number: 6, title: 'Control and Coordination', book }
  const topics = [
    { id: 200n, chapter_id: 20n, number: '6.1', title: 'Animals — Nervous System', position: 1, text: 'neurons [Fig. 6.1 (a)] … reflex arc (Fig. 6.2)' },
    { id: 201n, chapter_id: 20n, number: '6.2', title: 'Coordination in Plants', position: 2, text: 'the sensitive plant (Fig. 6.4); recall the reflex arc in Fig. 6.2' },
    { id: 202n, chapter_id: 20n, number: '6.3', title: 'Hormones in Animals', position: 3, text: 'glands (Fig. 6.7)' },
  ]
  const figures = [
    { id: 1n, chapter_id: 20n, topic_id: 200n, number: '6.1', panel: '', caption: 'Figure 6.1 (a) Structure of neuron', width: 741, height: 393, page: 1, status: 'approved' },
    { id: 2n, chapter_id: 20n, topic_id: 200n, number: '6.2', panel: '', caption: 'Figure 6.2 Reflex arc', width: 900, height: 600, page: 3, status: 'approved' },
    { id: 3n, chapter_id: 20n, topic_id: 201n, number: '6.4', panel: '', caption: 'Figure 6.4 The sensitive plant', width: 600, height: 400, page: 6, status: 'approved' },
    { id: 4n, chapter_id: 20n, topic_id: 202n, number: '6.7', panel: '', caption: 'Figure 6.7 Endocrine glands', width: 1400, height: 800, page: 10, status: 'approved' },
    { id: 5n, chapter_id: 20n, topic_id: null, number: '6.9', panel: '', caption: 'Figure 6.9 exercise', width: 300, height: 300, page: 12, status: 'unmapped' },
  ]
  const db = {
    textbook_chapters: { async findFirst({ where }) { return where.id === chapter.id ? chapter : null } },
    textbook_topics: {
      async findMany({ where }) {
        return topics.filter((t) => t.chapter_id === where.chapter_id && (!where.id || where.id.in.includes(t.id))).sort((a, b) => a.position - b.position)
      },
    },
  }
  if (withFigures) {
    db.textbook_figures = {
      async findMany({ where, select }) {
        if (figuresThrow) { const e = new Error('relation "textbook_figures" does not exist'); e.code = 'P2021'; throw e }
        assert.equal(select.png, undefined, 'list queries must not read the image bytes')
        return figures.filter((f) => f.chapter_id === where.chapter_id && f.status === where.status).sort((a, b) => a.page - b.page)
      },
    }
  }
  return db
}

test('a topics lesson gets its own figures plus earlier figures its text mentions', async () => {
  const svc = createBooksService(fakeDb())
  const src = await svc.loadSource({ chapterId: 20, kind: 'topics', topicIds: [201] })
  // 6.4 lives in 6.2; 6.2 lives in 6.1 but topic 6.2 mentions it.
  assert.deepEqual(src.figures.map((f) => f.number), ['6.2', '6.4'])
  assert.deepEqual(Object.keys(src.figures[0]).sort(), ['caption', 'height', 'id', 'number', 'panel', 'width'])
  assert.equal(typeof src.figures[0].id, 'number')
})

test('a summary gets every approved figure of the chapter, never an unmapped one', async () => {
  const svc = createBooksService(fakeDb())
  const src = await svc.loadSource({ chapterId: 20, kind: 'summary' })
  assert.deepEqual(src.figures.map((f) => f.number), ['6.1', '6.2', '6.4', '6.7'])
})

test('no figures table (SQL not applied) or a failing query → lesson loads with no figures', async () => {
  for (const opts of [{ withFigures: false }, { figuresThrow: true }]) {
    const svc = createBooksService(fakeDb(opts))
    const src = await svc.loadSource({ chapterId: 20, kind: 'topics', topicIds: [200] })
    assert.deepEqual(src.figures, [])
    assert.equal(src.topics.length, 1)
  }
})

const source = {
  book: { title: 'Science' }, chapter: { number: 6, title: 'Control and Coordination' }, kind: 'topics', classLevel: 10,
  topics: [{ number: '6.1', title: 'Nervous System', text: 'neurons' }], topicLabel: '6.1',
}

test('no figures → the source block is exactly what it was before figures existed', () => {
  assert.equal(buildFiguresBlock([]), '')
  assert.equal(buildFiguresBlock(undefined), '')
  assert.ok(buildSourceBlock({ ...source, figures: [] }).endsWith('>>>'))
})

test('figures are listed by id with their caption, with the rules', () => {
  const b = buildSourceBlock({ ...source, figures: [{ id: 412, caption: 'Figure 6.1 (a) Structure of\n neuron' }, { id: 413, caption: 'Figure 6.2 Reflex arc' }] })
  assert.match(b, />>>\n\nFIGURES FROM THE TEXTBOOK/)
  assert.ok(b.includes('[id 412] Figure 6.1 (a) Structure of neuron'))
  assert.ok(b.includes('[id 413] Figure 6.2 Reflex arc'))
  assert.match(b, /"figureId": <id>/)
  assert.match(b, /never invent one/)
})

const slide = (n, extra = {}) => ({ slideTitle: `S${n}`, explanation: 'e', narrationText: 'n', visualType: 'NONE', visualData: { keyPoints: ['a'] }, ...extra })
const lessonJson = (slides) => JSON.stringify({ lessonTitle: 'L', estimatedDuration: '5 min', summary: 's', keyTerms: ['a', 'b', 'c'], slides })
const figs = [{ id: 412, number: '6.1', caption: 'Figure 6.1 Neuron', width: 741, height: 393 }, { id: 413, number: '6.2', caption: 'Figure 6.2 Reflex arc', width: 900, height: 600 }]

test('a valid figureId is stored on the slide as visualData.figure', () => {
  const out = parseAndValidateLesson(lessonJson([slide(1), slide(2, { figureId: 413 })]), { figures: figs })
  assert.equal(out.slides[0].visualData.figure, undefined)
  assert.deepEqual(out.slides[1].visualData.figure, { id: 413, number: '6.2', caption: 'Figure 6.2 Reflex arc', width: 900, height: 600 })
  assert.deepEqual(out.slides[1].visualData.keyPoints, ['a'])
})

test('an invented id, a repeat, or a non-number is dropped silently; the slide survives', () => {
  const out = parseAndValidateLesson(lessonJson([
    slide(1, { figureId: 999 }), slide(2, { figureId: 412 }), slide(3, { figureId: 412 }), slide(4, { figureId: 'abc' }),
    slide(5, { visualData: { keyPoints: ['k'], figureId: 413 } }),
  ]), { figures: figs })
  assert.equal(out.slides[0].visualData.figure, undefined)
  assert.equal(out.slides[1].visualData.figure.id, 412)
  assert.equal(out.slides[2].visualData.figure, undefined)
  assert.equal(out.slides[3].visualData.figure, undefined)
  // figureId placed inside visualData is accepted too, and never left behind there.
  assert.equal(out.slides[4].visualData.figure.id, 413)
  assert.equal(out.slides[4].visualData.figureId, undefined)
  assert.equal(out.slides.length, 5)
})

test('a lesson without offered figures never carries one', () => {
  const out = parseAndValidateLesson(lessonJson([slide(1, { figureId: 412 })]))
  assert.equal(out.slides[0].visualData.figure, undefined)
})
