// npm run test:diagram-board
// (needs the loader in that script: the Teaching Director imports its siblings without
// a ".js" ending, which Metro allows and plain Node does not.)
// A drawn diagram in parts builds on the board beat by beat, through the real
// buildScenes → Teaching Director path.
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeFigure } from '../teachingScenes.js';

const KEY = '0123456789abcdef0123456789abcdef';
const slide = (n, extra = {}) => ({
  slideNumber: n, slideTitle: `Slide ${n}`, explanation: 'e', narrationText: 'She explains this part.',
  visualType: 'NONE', visualData: { keyPoints: ['one point', 'two point'] }, ...extra,
});
const fig = { id: 61, number: '6.1', caption: 'Figure 6.1 Neuron', width: 741, height: 393 };
import { directLesson } from '../teachingDirector.js';

test('a diagram with parts: each beat shows the frame for the part she names', () => {
  const dg = {
    diagram: KEY, kind: 'cycle', caption: 'The water cycle', width: 1600, height: 1455, build: true,
    parts: [{ label: 'Evaporation', keys: ['evaporation'] }, { label: 'Condensation', keys: ['condensation'] }, { label: 'Precipitation', keys: ['precipitation'] }],
  };
  const narrationText = 'First the water evaporates in the heat. High up the vapour condenses into clouds. Then precipitation brings it back down.';
  const scenes = directLesson({ lessonTitle: 'Water', slides: [slide(1), slide(2, { narrationText, visualData: { keyPoints: ['k'], figure: dg } }), slide(3), slide(4)] });
  const sc = scenes.find((s) => s.boardType === 'figure');
  assert.ok(sc);
  assert.deepEqual(sc.figure.parts.map((p) => p.label), ['Evaporation', 'Condensation', 'Precipitation']);
  assert.equal(sc.figure.build, true);
  const steps = sc.beats.map((b) => b.boardStep);
  // builds 1 → 2 → 3 in order, never goes back, and ends with every part drawn
  assert.deepEqual([...steps].sort((a, b) => a - b), steps);
  assert.equal(steps[0], 1);
  assert.equal(steps[steps.length - 1], 3);
});

test('a diagram without parts and a book figure keep their old behaviour', () => {
  const scenes = directLesson({ lessonTitle: 'x', slides: [slide(1), slide(2, { visualData: { keyPoints: ['k'], figure: { diagram: KEY, kind: 'graph', caption: 'G' } } }), slide(3, { visualData: { keyPoints: ['k'], figure: fig } }), slide(4)] });
  for (const sc of scenes.filter((s) => s.boardType === 'figure')) {
    assert.ok(sc.beats.every((b) => b.boardStep === null), JSON.stringify(sc.beats.map((b) => b.boardStep)));
  }
  // bad parts are cleaned or dropped
  assert.equal(normalizeFigure({ diagram: KEY, parts: 'x' }).parts, undefined);
  const f = normalizeFigure({ diagram: KEY, parts: [{ label: 'A', keys: ['a', 7, ''] }, null, {}], build: false });
  assert.deepEqual(f.parts, [{ label: 'A', keys: ['a'] }]);
  assert.equal(f.build, false);
});
