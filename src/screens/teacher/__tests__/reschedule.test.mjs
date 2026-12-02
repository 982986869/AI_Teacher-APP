// node --test src/screens/teacher/__tests__/reschedule.test.mjs
// The Reschedule sheet's days and time slots, in India time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { istISO, slotLabel, knownLessons, movableLessons, dayTiles, daySlots, relDay, rescheduleSteps, canContinue } from '../reschedule.js';

// 2026-11-28 15:30 IST (a Saturday)
const NOW = Date.parse('2026-11-28T10:00:00Z');
const L = (id, startUtc, min = 60, who = 'Aarav') => ({
  id, assignmentId: 'a1', studentName: who, startsAt: startUtc,
  endsAt: new Date(Date.parse(startUtc) + min * 60000).toISOString(),
});

test('IST wall time → UTC, and slot labels', () => {
  assert.equal(istISO('2026-11-29', 17 * 60), '2026-11-29T11:30:00.000Z');
  assert.equal(istISO('2026-11-29', 0), '2026-11-28T18:30:00.000Z');
  assert.equal(slotLabel(7 * 60), '7:00 AM');
  assert.equal(slotLabel(12 * 60 + 30), '12:30 PM');
  assert.equal(slotLabel(21 * 60), '9:00 PM');
});

test('known lessons are deduped across week + next; anything not over yet can move', () => {
  const a = L('1', '2026-11-28T09:30:00Z');      // running now
  const b = L('2', '2026-11-29T11:30:00Z');
  const c = L('3', '2026-12-10T11:30:00Z');      // after this week: only as `next`
  const all = knownLessons({ week: [{ lessons: [a] }, { lessons: [b] }], next: c });
  assert.deepEqual(all.map((l) => l.id), ['1', '2', '3']);
  assert.deepEqual(knownLessons({ week: [{ lessons: [b] }], next: b }).map((l) => l.id), ['2']);
  // No cut-off: the one running now can still be moved.
  assert.deepEqual(movableLessons(all, NOW).map((l) => l.id), ['1', '2', '3']);
  assert.deepEqual(knownLessons(null), []);
});

test('movable: not cancelled or done; an over (missed) lesson only when opened on purpose', () => {
  const missed = L('x', '2026-11-28T05:00:00Z');                                   // this morning, over
  const cancelled = { ...L('c', '2026-11-29T11:30:00Z'), status: 'cancelled', canReschedule: false };
  const done = { ...L('d', '2026-11-29T13:30:00Z'), status: 'completed', canReschedule: false };
  const on = { ...L('s', '2026-11-30T11:30:00Z'), status: 'scheduled', canReschedule: true };
  assert.deepEqual(movableLessons([missed, cancelled, done, on], NOW).map((l) => l.id), ['s']);
  assert.deepEqual(movableLessons([missed, cancelled, done, on], NOW, 'x').map((l) => l.id), ['x', 's']);
  assert.deepEqual(movableLessons([cancelled], NOW, 'c'), []);
});

test('a cancelled lesson frees its slot and is not counted on its day', () => {
  const moving = L('m', '2026-11-29T11:30:00Z');
  const gone = { ...L('g', '2026-11-29T13:30:00Z', 60, 'Riya'), status: 'cancelled' };
  const slot = (label) => daySlots({ dateKey: '2026-11-29', lesson: moving, lessons: [moving, gone], now: NOW })
    .flatMap((g) => g.slots).find((s) => s.label === label);
  assert.equal(slot('7:00 PM').state, 'free');
  assert.deepEqual(dayTiles(NOW, [moving, gone], 2).map((t) => t.busy), [0, 1]);
});

test('day tiles start today and count lessons per IST day', () => {
  const tiles = dayTiles(NOW, [L('1', '2026-11-29T11:30:00Z'), L('2', '2026-11-29T18:00:00Z')], 3);
  assert.deepEqual(tiles.map((t) => t.key), ['2026-11-28', '2026-11-29', '2026-11-30']);
  assert.deepEqual(tiles.map((t) => t.top), ['Today', 'Tmrw', 'Mon']);
  // 18:00Z on the 29th is 11:30 PM IST — still the 29th
  assert.deepEqual(tiles.map((t) => t.busy), [0, 2, 0]);
  assert.equal(tiles[2].day, 30);
  assert.equal(tiles[2].month, 'Nov');
});

test('slots: past ones dropped, overlaps busy, the class\'s own time marked current', () => {
  const moving = L('m', '2026-11-29T11:30:00Z');                 // Sun 5:00 PM
  const other = L('o', '2026-11-29T13:30:00Z', 60, 'Riya');     // Sun 7:00 PM
  const groups = daySlots({ dateKey: '2026-11-29', lesson: moving, lessons: [moving, other], now: NOW });
  assert.deepEqual(groups.map((g) => g.title), ['Morning', 'Afternoon', 'Evening']);
  const slot = (label) => groups.flatMap((g) => g.slots).find((s) => s.label === label);
  assert.equal(slot('5:00 PM').state, 'current');
  assert.equal(slot('6:00 PM').state, 'free');        // ends 7:00, touches but no overlap
  assert.equal(slot('6:30 PM').state, 'busy');        // 6:30–7:30 overlaps Riya
  assert.equal(slot('6:30 PM').busyWith, 'Riya');
  assert.equal(slot('7:30 PM').state, 'busy');
  assert.equal(slot('8:00 PM').state, 'free');
  assert.equal(slot('7:00 AM').startsAt, '2026-11-29T01:30:00.000Z');

  // Today at 3:30 PM: nothing before 4:00 PM is offered, so no Morning group.
  const today = daySlots({ dateKey: '2026-11-28', lesson: moving, lessons: [moving], now: NOW });
  assert.deepEqual(today.map((g) => g.title), ['Afternoon', 'Evening']);
  assert.equal(today[0].slots[0].label, '4:00 PM');
});

test('relDay: minutes, today, tomorrow, days — by IST calendar day', () => {
  assert.equal(relDay('2026-11-28T10:24:00Z', NOW), 'in 24 min');
  assert.equal(relDay('2026-11-28T16:00:00Z', NOW), 'today');       // 9:30 PM IST
  assert.equal(relDay('2026-11-28T18:45:00Z', NOW), 'tomorrow');    // 12:15 AM IST on the 29th
  assert.equal(relDay('2026-11-30T11:30:00Z', NOW), 'in 2 days');
});

test('steps: a pinned class skips "which class"; Next needs each step\'s choice', () => {
  assert.deepEqual(rescheduleSteps(true), ['day', 'time', 'confirm']);
  assert.deepEqual(rescheduleSteps(false), ['class', 'day', 'time', 'confirm']);
  const lesson = L('m', '2026-11-29T11:30:00Z');
  assert.equal(canContinue('class', {}), false);
  assert.equal(canContinue('class', { lesson }), true);
  assert.equal(canContinue('day', { lesson }), false);
  assert.equal(canContinue('day', { lesson, dateKey: '2026-11-30' }), true);
  assert.equal(canContinue('time', { lesson, dateKey: '2026-11-30' }), false);
  assert.equal(canContinue('time', { lesson, startsAt: '2026-11-30T05:30:00.000Z' }), true);
  assert.equal(canContinue('confirm', { lesson, startsAt: '2026-11-30T05:30:00.000Z', reason: '   ' }), false);
  assert.equal(canContinue('confirm', { lesson, startsAt: '2026-11-30T05:30:00.000Z', reason: 'Holiday' }), true);
});
