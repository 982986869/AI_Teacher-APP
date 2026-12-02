// src/screens/teacher/reschedule.js
// Pure helpers for the teacher's "Reschedule a class" sheet: which lessons can still be
// moved, the next two weeks of days, and the time slots of one day. Each slot is free,
// busy (another of the teacher's lessons overlaps it), or the class's current time.
// Slots already past are not offered. India time throughout (fixed +05:30, as in teacherTime.js).
import { istKey, addDaysKey } from './teacherTime.js';

const IST_MS = 330 * 60 * 1000;
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const SLOT_STEP_MIN = 30;
export const DAY_FIRST_MIN = 7 * 60;  // first start: 7:00 AM
export const DAY_LAST_MIN = 21 * 60;  // last start: 9:00 PM
export const DAYS_AHEAD = 14;

const GROUPS = [['Morning', 0, 12 * 60], ['Afternoon', 12 * 60, 17 * 60], ['Evening', 17 * 60, 24 * 60]];

// An IST wall-clock time on an IST calendar day ('YYYY-MM-DD', minutes after midnight) → UTC ISO.
export const istISO = (key, mins) => new Date(Date.parse(`${key}T00:00:00Z`) - IST_MS + mins * 60000).toISOString();

// "7:00 AM" for 420 minutes after midnight.
export const slotLabel = (mins) => {
  const h = Math.floor(mins / 60);
  return `${((h + 11) % 12) + 1}:${String(mins % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};

export const lessonMinutes = (l) => Math.round((Date.parse(l.endsAt) - Date.parse(l.startsAt)) / 60000) || 60;

// Every lesson the dashboard knows (this week + the next one, which may be later), once each.
export function knownLessons(dashboard) {
  if (!dashboard) return [];
  const byId = new Map();
  for (const d of dashboard.week || []) for (const l of d.lessons || []) byId.set(l.id, l);
  if (dashboard.next) byId.set(dashboard.next.id, dashboard.next);
  return [...byId.values()].sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}

// A short "when" for the class list, which already shows the date:
// "in 24 min" · "today" · "tomorrow" · "in 3 days".
export function relDay(startIso, now) {
  const start = Date.parse(startIso);
  const mins = Math.round((start - now) / 60000);
  const days = Math.round((Date.parse(`${istKey(start)}T00:00:00Z`) - Date.parse(`${istKey(now)}T00:00:00Z`)) / 86400000);
  if (days === 0) return mins < 60 ? `in ${Math.max(mins, 0)} min` : 'today';
  if (days === 1) return 'tomorrow';
  return `in ${days} days`;
}

// Still on the books (not cancelled / done). Lessons from the dashboard carry no status:
// those are all scheduled or done-and-over.
const isOn = (l) => (l.status || 'scheduled') === 'scheduled';

// The lessons a teacher can move. There is no cut-off: anything still on and not yet over,
// including one running right now. `keepId` also keeps one that is over — a missed lesson
// the teacher opened from the calendar to move.
export const movableLessons = (lessons, now, keepId = null) => lessons.filter((l) =>
  isOn(l) && l.canReschedule !== false && (Date.parse(l.endsAt) > now || l.id === keepId));

// The steps of the full-screen flow. Opened on one class, that class is fixed, so there
// is no "pick the class" step.
export const rescheduleSteps = (pinned) => (pinned ? ['day', 'time', 'confirm'] : ['class', 'day', 'time', 'confirm']);
export const STEP_TITLES = { class: 'Which class', day: 'New day', time: 'New time', confirm: 'Reason & confirm' };

// Whether Next may be pressed on a step (the last step's button is Reschedule instead).
export function canContinue(step, { lesson, dateKey, startsAt, reason } = {}) {
  if (step === 'class') return !!lesson;
  if (step === 'day') return !!lesson && !!dateKey;
  if (step === 'time') return !!lesson && !!startsAt;
  if (step === 'confirm') return !!lesson && !!startsAt && !!String(reason || '').trim();
  return false;
}

// The next `n` IST days as picker tiles, with how many lessons each already has.
export function dayTiles(now, lessons = [], n = DAYS_AHEAD) {
  const today = istKey(now);
  return Array.from({ length: n }, (_, i) => {
    const key = addDaysKey(today, i);
    const d = new Date(`${key}T00:00:00Z`);
    return {
      key,
      top: i === 0 ? 'Today' : i === 1 ? 'Tmrw' : DAYS[d.getUTCDay()],
      day: d.getUTCDate(),
      month: MONTHS[d.getUTCMonth()],
      busy: lessons.filter((l) => isOn(l) && istKey(Date.parse(l.startsAt)) === key).length,
    };
  });
}

// The start times offered on one day for moving `lesson`, grouped Morning / Afternoon /
// Evening (empty groups left out). state: free | busy | current.
export function daySlots({ dateKey, lesson, lessons = [], now }) {
  const len = lessonMinutes(lesson) * 60000;
  const current = Date.parse(lesson.startsAt);
  // A cancelled lesson frees its time, so it never blocks a slot.
  const others = lessons
    .filter((l) => l.id !== lesson.id && isOn(l))
    .map((l) => ({ s: Date.parse(l.startsAt), e: Date.parse(l.endsAt), who: l.studentName || l.title }));
  const groups = GROUPS.map(([title]) => ({ title, slots: [] }));
  for (let m = DAY_FIRST_MIN; m <= DAY_LAST_MIN; m += SLOT_STEP_MIN) {
    const startsAt = istISO(dateKey, m);
    const s = Date.parse(startsAt);
    if (s <= now) continue;
    const clash = others.find((o) => s < o.e && o.s < s + len);
    const state = s === current ? 'current' : clash ? 'busy' : 'free';
    const g = GROUPS.findIndex(([, a, b]) => m >= a && m < b);
    groups[g].slots.push({ mins: m, label: slotLabel(m), startsAt, state, busyWith: clash ? clash.who : null });
  }
  return groups.filter((g) => g.slots.length);
}
