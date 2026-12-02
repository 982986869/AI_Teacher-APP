// node --test src/screens/teacher/__tests__/teacherCalendar.test.mjs
// The teacher's month calendar: the admin's six-week Sunday-first grid, lessons by IST day.
import test from 'node:test';
import assert from 'node:assert/strict';
import { monthOf, addMonths, monthTitle, dayTitle, monthGrid, gridRange, lessonsByDay, lessonTone } from '../teacherCalendar.js';

test('months: IST month of now, stepping across years, titles', () => {
  // 2026-11-30 19:00 UTC is already 1 December in India.
  assert.equal(monthOf(Date.parse('2026-11-30T19:00:00Z')), '2026-12');
  assert.equal(addMonths('2026-12', 1), '2027-01');
  assert.equal(addMonths('2026-01', -1), '2025-12');
  assert.equal(monthTitle('2026-12'), 'December 2026');
  assert.equal(dayTitle('2026-12-03'), 'Thursday, 3 December');
});

test('the grid: 42 days from the Sunday on or before the 1st', () => {
  const g = monthGrid('2026-12');               // 1 Dec 2026 is a Tuesday
  assert.equal(g.length, 42);
  assert.equal(g[0].key, '2026-11-29');         // the Sunday before
  assert.equal(g[0].inMonth, false);
  assert.equal(g[2].key, '2026-12-01');
  assert.equal(g[2].inMonth, true);
  assert.equal(g[41].key, '2027-01-09');
  const nov = monthGrid('2026-11');             // 1 Nov 2026 is a Sunday: no lead-in days
  assert.equal(nov[0].key, '2026-11-01');
  assert.deepEqual(gridRange('2026-12'), { from: '2026-11-29', to: '2027-01-09' });
});

test('lessons by IST day, in time order; how each one reads', () => {
  const now = Date.parse('2026-12-02T10:00:00Z');
  const l = (id, start, extra = {}) => ({ id, startsAt: start, endsAt: new Date(Date.parse(start) + 3600000).toISOString(), ...extra });
  const by = lessonsByDay([l('b', '2026-12-03T12:00:00Z'), l('a', '2026-12-03T04:00:00Z'), l('late', '2026-12-03T19:00:00Z')]);
  assert.deepEqual(by['2026-12-03'].map((x) => x.id), ['a', 'b']);
  assert.deepEqual(by['2026-12-04'].map((x) => x.id), ['late']);   // 00:30 IST on the 4th
  assert.equal(lessonTone(l('x', '2026-12-03T04:00:00Z', { status: 'cancelled' }), now), 'cancelled');
  assert.equal(lessonTone(l('x', '2026-12-01T04:00:00Z', { status: 'completed' }), now), 'done');
  assert.equal(lessonTone(l('x', '2026-12-01T04:00:00Z', { status: 'scheduled' }), now), 'over');
  assert.equal(lessonTone(l('x', '2026-12-03T04:00:00Z', { status: 'scheduled' }), now), 'on');
});
