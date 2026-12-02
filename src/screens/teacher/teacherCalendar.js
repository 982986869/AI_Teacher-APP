// src/screens/teacher/teacherCalendar.js
// Pure helpers for the teacher's Calendar tab: a month as the same six-week, Sunday-first
// grid the admin's Schedule Call draws, and the teacher's lessons grouped by IST day.
// India time throughout (teacherTime.js).
import { istKey, addDaysKey } from './teacherTime.js';

const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// 'YYYY-MM' of the IST month `now` falls in.
export const monthOf = (now) => istKey(now).slice(0, 7);

// 'YYYY-MM' n months later (or earlier, n < 0).
export function addMonths(ym, n) {
  const [y, m] = ym.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}

// "December 2026"
export const monthTitle = (ym) => { const [y, m] = ym.split('-').map(Number); return `${MONTHS_LONG[m - 1]} ${y}`; };

// "Thursday, 3 December"
export const dayTitle = (key) => {
  const d = new Date(`${key}T00:00:00Z`);
  return `${DAYS_LONG[d.getUTCDay()]}, ${d.getUTCDate()} ${MONTHS_LONG[d.getUTCMonth()]}`;
};

// 42 days, Sunday first: the month with the end of the one before and the start of the next.
export function monthGrid(ym) {
  const first = `${ym}-01`;
  const start = addDaysKey(first, -new Date(`${first}T00:00:00Z`).getUTCDay());
  return Array.from({ length: 42 }, (_, i) => {
    const key = addDaysKey(start, i);
    return { key, day: Number(key.slice(8)), inMonth: key.slice(0, 7) === ym };
  });
}

// The from..to the server is asked for: the whole visible grid (42 days, inside its 62-day cap).
export const gridRange = (ym) => { const g = monthGrid(ym); return { from: g[0].key, to: g[g.length - 1].key }; };

// { 'YYYY-MM-DD': [lessons by start time] } by the IST day each lesson starts on.
export function lessonsByDay(lessons = []) {
  const out = {};
  for (const l of [...lessons].sort((a, b) => a.startsAt.localeCompare(b.startsAt))) {
    const k = istKey(Date.parse(l.startsAt));
    (out[k] = out[k] || []).push(l);
  }
  return out;
}

// How a lesson reads on the calendar: on | done | cancelled | over (time passed, never marked).
export function lessonTone(l, now) {
  if (l.status === 'cancelled') return 'cancelled';
  if (l.status === 'completed' || l.status === 'archived') return 'done';
  return Date.parse(l.endsAt) <= now ? 'over' : 'on';
}
