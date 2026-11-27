// node --test src/components/teacher/__tests__/figureScene.test.mjs
// A slide carrying a textbook figure becomes a 'figure' board that remembers the board
// it would otherwise have had (shown if the image cannot load).
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildScenes, normalizeFigure } from '../teachingScenes.js';
import { hasSideVisual } from '../classroom/pageLines.js';

const slide = (n, extra = {}) => ({
  slideNumber: n, slideTitle: `Slide ${n}`, explanation: 'e', narrationText: 'She explains this part.',
  visualType: 'NONE', visualData: { keyPoints: ['one point', 'two point'] }, ...extra,
});
const fig = { id: 61, number: '6.1', caption: 'Figure 6.1 (a) Structure of neuron, (b) Neuromuscular junction', width: 741, height: 393 };

test('a slide with a figure gets the figure board and keeps its old board as the fallback', () => {
  const lesson = { lessonTitle: 'Nervous system', slides: [slide(1), slide(2, { visualData: { keyPoints: ['dendrite in, axon out'], figure: fig } }), slide(3), slide(4)] };
  const scenes = buildScenes(lesson);
  const sc = scenes.find((s) => s.slideIndex === 1 && s.boardType === 'figure');
  assert.ok(sc, 'figure scene exists');
  assert.equal(sc.fallbackBoardType, 'concept');
  assert.deepEqual(sc.figure, { id: 61, number: '6.1', label: 'Figure 6.1', text: '(a) Structure of neuron, (b) Neuromuscular junction', width: 741, height: 393 });
  assert.match(sc.kicker, /FROM YOUR BOOK/);
  // The fallback board still has what it needs to draw.
  assert.deepEqual(sc.diagram.points, ['dendrite in, axon out']);
  // It is drawn beside / under the notes like any other drawing.
  assert.equal(hasSideVisual(sc), true);
});

test('slides without a figure are untouched', () => {
  const scenes = buildScenes({ lessonTitle: 'x', slides: [slide(1), slide(2), slide(3), slide(4)] });
  assert.equal(scenes.some((s) => s.boardType === 'figure' || s.figure), false);
});

test('a bad figure value is ignored', () => {
  for (const bad of [null, 'x', {}, { id: 0 }, { id: -3 }, { id: 'abc' }, { id: 1.5 }]) assert.equal(normalizeFigure(bad), null);
  const f = normalizeFigure({ id: '7', caption: 'Fig. 10.1  The  human eye', number: '10.1' });
  assert.equal(f.id, 7);
  assert.equal(f.text, 'The human eye');
  assert.equal(f.width, 0);
});

test('a caption that is only the number leaves no caption text', () => {
  assert.equal(normalizeFigure({ id: 3, number: '9.3', caption: 'Figure 9.3' }).text, '');
});
