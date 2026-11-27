'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { figureRefs, homeTopics } = require('../src/utils/figureRefs')

test('finds Fig. / Figure / Figs. mentions in order, once each', () => {
  const t = 'the dendritic tip [Fig. 6.1 (a)], then (Fig. 6.2). Figure 6.1 again. Figs. 6.3 and 6.4 show it.'
  assert.deepEqual(figureRefs(t), ['6.1', '6.2', '6.3', '6.4'])
})

test('Fig. 1.1 is not Fig. 1.10, and a comma list is read whole', () => {
  assert.deepEqual(figureRefs('see Fig. 1.10'), ['1.10'])
  assert.deepEqual(figureRefs('Fig.1.1, 1.2 & 1.3'), ['1.1', '1.2', '1.3'])
})

test('no figures, bad input', () => {
  assert.deepEqual(figureRefs('Table 6.1 lists hormones; equation 6.2'), [])
  assert.deepEqual(figureRefs(null), [])
})

test('a figure belongs to the first topic that mentions it', () => {
  const home = homeTopics([
    { number: '10.1', text: 'In Fig. 10.1 a tangent…' },
    { number: '10.2', text: 'Look again at Fig. 10.1 and at Fig. 10.2.' },
    { number: '10.3', text: 'no figures' },
  ])
  assert.equal(home.get('10.1'), '10.1')
  assert.equal(home.get('10.2'), '10.2')
  assert.equal(home.size, 2)
})

const { describeFigure } = require('../src/utils/figureRefs')

test('a number-only caption is described by the sentence that points at it', () => {
  const texts = ['Intro. The image is formed at infinity. This is illustrated in Fig. 9.3 (a) and (b). Next idea.']
  // A short pointing sentence brings the sentence before it along.
  assert.equal(describeFigure('Figure 9.3', '9.3', texts), 'Figure 9.3 (the book says: "The image is formed at infinity. This is illustrated in Fig. 9.3 (a) and (b).")')
  // Caption debris repeated in the PDF text is skipped.
  assert.match(describeFigure('Figure 9.5', '9.5', ['Figure 9.4 Figure 9.4 (b) (a) Figure 9.5 Figure 9.5 A ray through the centre returns along itself, see Fig. 9.5.']), /"A ray through the centre returns along itself, see Fig\. 9\.5\."/)
  assert.equal(describeFigure('Fig. 10.1', '10.1', ['nothing here']), 'Fig. 10.1')
})

test('a caption with its own words is kept as it is', () => {
  assert.equal(describeFigure('Figure 6.2 Reflex arc', '6.2', ['see Fig. 6.2']), 'Figure 6.2 Reflex arc')
})
