// STU-032: the first slides of a lesson reach the student while the rest are written.
const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')

const progress = require('../src/services/lessonBuildProgress')
const AnthropicProvider = require('../src/providers/ai/AnthropicProvider')
const { watchLessonStream } = AnthropicProvider

const slide = (n, tag = '') => ({
  slideNumber: n, slideTitle: `Slide ${n}${tag}`, explanation: 'Braces } ] and a \\" quote: "{[" ',
  narrationText: 'Say it.', visualType: 'NONE', visualData: { keyPoints: ['a', 'b'], nested: { list: [{ x: 1 }] } }, boardNotes: [],
})
const lessonJson = (tag) => JSON.stringify({
  lessonTitle: 'T', estimatedDuration: '5 min', summary: 'S', keyTerms: ['k'], slides: [1, 2, 3].map((n) => slide(n, tag)),
})

// Emits `text` a few characters at a time, then resolves finalMessage().
function fakeStream(text, size = 7) {
  const s = new EventEmitter()
  s.finalMessage = async () => {
    for (let i = 0; i < text.length; i += size) s.emit('text', text.slice(i, i + size))
    return { stop_reason: 'end_turn', content: [{ type: 'text', text }] }
  }
  return s
}

test('each finished slide yields the lesson so far, whatever the chunk size', async () => {
  for (const size of [1, 7, 5000]) {
    const seen = []
    const s = fakeStream('```json\n' + lessonJson() + '\n```', size)
    watchLessonStream(s, null, (json) => seen.push(JSON.parse(json).slides.map((x) => x.slideTitle)))
    await s.finalMessage()
    assert.deepEqual(seen, [['Slide 1'], ['Slide 1', 'Slide 2'], ['Slide 1', 'Slide 2', 'Slide 3']])
  }
})

test('a retry never mixes its slides with the ones already shown', async () => {
  const p = new AnthropicProvider()
  p.lessonThinking = false
  const broken = lessonJson(' old').slice(0, -40) // two whole slides, then cut off
  const streams = [fakeStream(broken), fakeStream(lessonJson(' new'))]
  p._getClient = () => ({ messages: { stream: () => streams.shift() } })
  const partials = []
  const lesson = await p.generateLesson('Topic', 'Science', '8', {}, null, {
    onProgress: (event, data) => { if (event === 'partial') partials.push(data.slides.map((x) => x.slideTitle)) },
  })
  assert.deepEqual(partials, [['Slide 1 old'], ['Slide 1 old', 'Slide 2 old']])
  assert.equal(lesson.slides[0].slideTitle, 'Slide 1 new')
})

test('slides are sent only when asked for and only when there are more', () => {
  const report = progress.start('u9', 'preview-build-01')
  report('partial', { id: 'lesson-1', slides: [slide(1), slide(2)] })
  assert.equal(progress.get('u9', 'preview-build-01').lesson, undefined) // older app
  assert.equal(progress.get('u9', 'preview-build-01', 0).lesson.slides.length, 2)
  assert.equal(progress.get('u9', 'preview-build-01', 2).lesson, undefined)
  assert.equal(progress.slidesFor('u9', 'lesson-1').length, 2)
  assert.equal(progress.slidesFor('someone-else', 'lesson-1'), null)
  report('done')
  report('partial', { id: 'lesson-1', slides: [slide(1), slide(2), slide(3)] }) // late
  assert.equal(progress.get('u9', 'preview-build-01', 0).lesson, undefined)
})
