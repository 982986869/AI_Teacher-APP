// node --test src/components/teacher/__tests__/diagramSync.test.mjs
// A drawn diagram builds on the board as she names its parts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { diagramFrames, partsNamed, frameIndex, diagramFrameList } from '../diagramSync.js';

const cycle = {
  build: true,
  parts: [
    { label: 'Evaporation', keys: ['evaporation'] },
    { label: 'Condensation', keys: ['condensation'] },
    { label: 'Precipitation', keys: ['precipitation'] },
    { label: 'Collection', keys: ['collection'] },
  ],
};

test('a line names parts by label, by word form, and in spoken order', () => {
  assert.deepEqual(partsNamed('First, the water evaporates in the heat.', cycle.parts), [0]);
  assert.deepEqual(partsNamed('Vapour condenses into clouds, then precipitation falls.', cycle.parts), [1, 2]);
  assert.deepEqual(partsNamed('Rivers collect it again.', cycle.parts), [3]);
  assert.deepEqual(partsNamed('The Sun drives everything.', cycle.parts), []);
});

test('the board builds as she names each step, and ends on the whole diagram', () => {
  const says = [
    'Look at the water cycle.',            // nothing named: the first step is already up
    'First the water evaporates.',         // 1
    'High up, the vapour condenses.',      // 2
    'Then precipitation brings it down.',  // 3
    'Rivers collect it again.',            // 4 (whole diagram, last lit)
    'And evaporation starts it all over.', // point back at step 1
    'That is the cycle.',                  // the end: the whole diagram
  ];
  // P = 4 → build frames 1..4, "whole with part j lit" = 5..8 (8 == 4)
  assert.deepEqual(diagramFrames(says, cycle), [1, 1, 2, 3, 4, 5, 5]);
});

test('naming a later step draws the skipped ones too', () => {
  assert.deepEqual(diagramFrames(['Evaporation first.', 'Now look at precipitation.', 'Collection.'], cycle), [1, 3, 4]);
});

test('when her lines hardly name the parts, the parts are drawn evenly and it ends whole', () => {
  const says = ['One.', 'Two.', 'Three.', 'Four.', 'Five.', 'Six.', 'Seven.', 'Eight.'];
  const f = diagramFrames(says, cycle);
  assert.deepEqual(f, [1, 1, 2, 2, 3, 3, 4, 4]);
  // fewer lines than parts: still reaches the end
  assert.deepEqual(diagramFrames(['A.', 'B.'], cycle), [1, 4]);
  // a named part still counts in this mode: line 2 names the 4th part
  assert.deepEqual(diagramFrames(['One.', 'Rivers collect it.', 'Three.', 'Four.', 'Five.', 'Six.', 'Seven.', 'Eight.'], cycle), [1, 4, 4, 4, 4, 4, 4, 4]);
});

test('a single molecule is whole from the start; a named group lights and stays lit', () => {
  const acid = { build: false, parts: [{ label: '–COOH group', keys: ['carboxyl', '-cooh', 'cooh'] }, { label: '–OH group', keys: ['hydroxyl', 'oh group'] }] };
  const f = diagramFrames(['This is ethanoic acid.', 'See the carboxyl group here.', 'It gives the acid its name.', 'Compare the OH group of ethanol.'], acid);
  // P = 2, not build → lit j = frame 3 + j
  assert.deepEqual(f, [0, 3, 3, 4]);
});

test('no parts → the finished picture on every beat', () => {
  assert.deepEqual(diagramFrames(['a', 'b'], { parts: [] }), [0, 0]);
  assert.deepEqual(diagramFrames(['a'], null), [0]);
});

test('frame numbers match the server and every frame is listed once for prefetch', () => {
  assert.equal(frameIndex(4, 2, 1), 2);
  assert.equal(frameIndex(4, 4, 3), 4);
  assert.equal(frameIndex(4, 4, 0), 5);
  assert.equal(frameIndex(4, 4, -1), 0);
  assert.deepEqual(diagramFrameList(cycle), [1, 2, 3, 4, 0, 5, 6, 7]);
  assert.deepEqual(diagramFrameList({ build: false, parts: [{}, {}] }), [0, 3, 4]);
  assert.deepEqual(diagramFrameList({}), [0]);
});

test('one line naming two parts draws the nearer one; the later waits for its own line', () => {
  const flow = { build: true, parts: [{ label: 'Ocean', keys: ['ocean'] }, { label: 'Lakes and rivers', keys: ['lakes and rivers', 'lakes', 'rivers'] }, { label: 'Soil and plants', keys: ['soil and plants', 'soil', 'plants'] }, { label: 'Water vapour rises', keys: ['water vapour rises', 'vapour', 'rises'] }] };
  const f = diagramFrames(['The Sun heats the ocean, and water rises as vapour.', 'Rivers and lakes evaporate too.', 'Even soil and plants release water.', 'All of it rises as vapour.'], flow);
  assert.deepEqual(f, [1, 2, 3, 4]);
});

test('a word two parts share in any form ("ocean" / "oceans") names neither', () => {
  const parts = [{ label: 'Evaporation from ocean', keys: ['evaporation from ocean', 'evaporation', 'ocean'] }, { label: 'Collection in oceans', keys: ['collection in oceans', 'collection', 'oceans'] }];
  assert.deepEqual(partsNamed('Water from the ocean evaporates.', parts), [0]); // by "evaporates", not "ocean"
  assert.deepEqual(partsNamed('It collects in the oceans.', parts), [1]);
  assert.deepEqual(partsNamed('The ocean is big.', parts), []);
});
