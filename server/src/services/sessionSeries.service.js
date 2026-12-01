'use strict'

// Recurring 1:1 lessons.
//
// A series is a RULE ("Physics with Swati, Tuesdays and Thursdays at 4pm"); the lessons
// a student sees are rows generated from it. Keeping the two apart is what lets a
// single lesson be moved or cancelled without the rule forgetting it ever existed, and
// what lets the rule change without rewriting lessons already taught.
//
// Generation is bounded by generate_ahead_days rather than running to ends_on, because
// a series with no end date would otherwise generate for ever. Re-running is safe and
// expected: a nightly job extends the horizon by a day.
//
// TIME ZONES
// time_of_day is a wall-clock time in the series' own timezone — "4pm" means 4pm in
// Kolkata whatever the server thinks. Postgres does that conversion correctly through
// AT TIME ZONE; doing it in JavaScript with Date arithmetic is how a lesson lands an
// hour out twice a year in countries that observe DST.

const db = require('../config/database')
const { AppError } = require('../middleware/errorHandler')
const allocation = require('./allocation.service')
const pairRoom = require('./pairRoom.service')
const notify = require('./sessionNotify.service')
const calendarInvite = require('./calendarInvite.service')

const FREQS = ['once', 'daily', 'weekly', 'monthly']

// Postgres dow: 0 = Sunday. Stored as smallint[] so a weekly rule can name several days.
const asWeekdays = (v) => {
  const arr = Array.isArray(v) ? v : (v == null || v === '' ? [] : [v])
  const out = arr.map((n) => parseInt(n, 10)).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6)
  return [...new Set(out)].sort()
}

async function loadSeries(id) {
  const rows = await db.$queryRawUnsafe(
    `SELECT s.*, t.name AS teacher_name_live, st.name AS student_name, st.grade AS student_class
       FROM "session_series" s
       LEFT JOIN "users" t  ON t.id  = s.teacher_id
       LEFT JOIN "users" st ON st.id = s.student_id
      WHERE s.id = $1::uuid AND s.deleted_at IS NULL LIMIT 1`, id)
  if (!rows[0]) throw new AppError('Series not found', 404)
  return rows[0]
}

// Create the rule. The pair is resolved exactly as a single booking resolves it, so a
// recurring lesson and a one-off cannot disagree about who teaches whom.
async function create(b, admin) {
  const freq = FREQS.includes(b.freq) ? b.freq : 'weekly'
  const student = await allocation.resolveUser({ id: b.studentId, email: b.studentEmail }, 'student')
  const subject = String(b.subject || '').trim()
  if (!subject) throw new AppError('A subject is required', 422)

  let teacher
  if (b.teacherId || b.teacherEmail) {
    teacher = await allocation.resolveUser({ id: b.teacherId, email: b.teacherEmail }, 'teacher')
  } else {
    teacher = await allocation.teacherFor(student.id, subject)
    if (!teacher) {
      throw new AppError(
        `No teacher is allocated to ${student.email} for ${subject}. Add the allocation first, or name a teacher.`, 422)
    }
  }

  const weekdays = asWeekdays(b.byWeekday)
  if (freq === 'weekly' && !weekdays.length) {
    throw new AppError('A weekly series needs at least one weekday', 422)
  }
  if (!b.timeOfDay) throw new AppError('A start time is required', 422)
  if (!b.startsOn) throw new AppError('A start date is required', 422)

  const rows = await db.$queryRawUnsafe(
    `INSERT INTO "session_series"
       (title, subject, class_level, teacher_name, teacher_id, student_id, audience,
        freq, by_weekday, time_of_day, timezone, duration_min, starts_on, ends_on,
        generate_ahead_days, description, created_by, created_by_name)
     VALUES ($1,$2,$3,$4,$5::uuid,$6::uuid,'one_to_one',
             $7,$8::smallint[],$9::time,$10,$11,$12::date,$13::date,
             $14,$15,$16::uuid,$17)
     RETURNING id::text AS id`,
    String(b.title || `${subject} with ${teacher.name}`).trim(), subject,
    student.class_level,  // already a number or null — resolveUser normalises users.grade
    teacher.name, teacher.id, student.id,
    freq, weekdays, b.timeOfDay, b.timezone || 'Asia/Kolkata',
    parseInt(b.durationMin, 10) || 60, b.startsOn, b.endsOn || null,
    parseInt(b.generateAheadDays, 10) || 84, b.description || '',
    admin ? admin.id : null, admin ? admin.name : null)

  return { id: rows[0].id, teacher, student, subject, freq, weekdays }
}

// The dates this rule falls on, between two bounds. Computed in Postgres because the
// wall-clock-to-instant conversion belongs where the timezone data lives.
async function occurrenceDates(series, fromDate, toDate) {
  const rows = await db.$queryRawUnsafe(
    `WITH bounds AS (
       SELECT GREATEST($2::date, $4::date) AS lo,
              LEAST($3::date, COALESCE($5::date, $3::date)) AS hi
     )
     SELECT d::date                                        AS on_date,
            (d::date + $6::time) AT TIME ZONE $7           AS starts_at
       FROM bounds, generate_series(bounds.lo, bounds.hi, interval '1 day') AS d
      WHERE bounds.lo <= bounds.hi
        AND CASE $1
              WHEN 'daily'   THEN true
              WHEN 'weekly'  THEN EXTRACT(dow FROM d)::int = ANY($8::int[])
              WHEN 'monthly' THEN EXTRACT(day FROM d)::int = EXTRACT(day FROM $4::date)::int
              WHEN 'once'    THEN d::date = $4::date
              ELSE false
            END
      ORDER BY d`,
    series.freq, fromDate, toDate, series.starts_on, series.ends_on,
    series.time_of_day, series.timezone || 'Asia/Kolkata',
    (series.by_weekday || []).map(Number))
  return rows
}

// Materialise lessons for this series up to the horizon.
//
// Each occurrence is inserted on its own, not as one statement, because a clash on one
// date must not throw away the rest of the term. A date that collides is REPORTED, not
// silently dropped — someone has to decide whether to move the other lesson.
async function generate(seriesId, { until, queueMail = true } = {}) {
  const s = await loadSeries(seriesId)
  if (s.status !== 'active') return { generated: 0, skipped: [], reason: `series is ${s.status}` }

  const today = new Date().toISOString().slice(0, 10)
  const horizon = until || new Date(Date.now() + (s.generate_ahead_days || 84) * 86400000).toISOString().slice(0, 10)
  const dates = await occurrenceDates(s, today, horizon)

  // "0 lessons scheduled" reads as a failure, and the commonest cause is not one: a
  // series that starts beyond the generation horizon has simply not come round yet, and
  // the nightly job will pick it up when it does. Say which it is.
  if (!dates.length) {
    const startsOn = s.starts_on instanceof Date ? s.starts_on.toISOString().slice(0, 10) : String(s.starts_on)
    const note = startsOn > horizon
      ? `Nothing yet: this series starts on ${startsOn}, beyond the ${s.generate_ahead_days || 84}-day booking horizon (${horizon}). Lessons will be created automatically as the date approaches.`
      : (s.ends_on && String(s.ends_on).slice(0, 10) < today)
        ? 'This series has already ended.'
        : 'No dates in the window match this pattern — check the weekdays.'
    return { seriesId: s.id, generated: 0, horizon, skipped: [], note }
  }

  // The PAIR's permanent room, fetched once for the whole series — every lesson these
  // two have, in this term and the next, happens at the same link. That is the point of
  // a pair room: a student learns one address for their Tuesday Physics and never has
  // to look it up again.
  let room = { link: null, provider: null, ref: null }
  if (s.teacher_id && s.student_id) {
    try {
      const r = await pairRoom.getOrCreate({
        teacherId: s.teacher_id, studentId: s.student_id, subject: s.subject,
        title: `${s.subject} — ${s.teacher_name} & ${s.student_name}`,
      })
      room = { link: r.link, provider: r.provider, ref: r.ref }
    } catch (e) {
      // A provider hiccup must not cost the whole term: the lessons are still created,
      // and the link can be minted later from the session card.
      console.warn('[series] no room for the pair: ' + (e.code || '') + ' ' + e.message)
    }
  }

  const made = []; const skipped = []
  for (const d of dates) {
    try {
      const rows = await db.$queryRawUnsafe(
        `INSERT INTO "sessions"
           (title, subject, class_level, teacher_name, teacher_id, student_id, audience,
            starts_at, duration_min, mode, meeting_link, meeting_provider, meeting_provider_ref,
            series_id, series_occurrence_date, source, timezone, description,
            created_by, created_by_name)
         VALUES ($1,$2,$3,$4,$5::uuid,$6::uuid,'one_to_one',
                 $7::timestamptz,$8,'online',$9,$10,$11,
                 $12::uuid,$13::date,'series',$14,$15,$16::uuid,$17)
         ON CONFLICT DO NOTHING
         RETURNING id::text AS id, starts_at`,
        s.title, s.subject, s.class_level, s.teacher_name, s.teacher_id, s.student_id,
        d.starts_at, s.duration_min, room.link, room.provider, room.ref,
        s.id, d.on_date, s.timezone || 'Asia/Kolkata', s.description || '',
        s.created_by, s.created_by_name)

      if (!rows[0]) { skipped.push({ date: d.on_date, reason: 'already generated' }); continue }
      made.push(rows[0].id)

      if (queueMail) {
        try { await notify.onBooked(rows[0].id) }
        catch (e) { console.warn('[series] generated but could not queue mail: ' + e.message) }

        // A recurring lesson deserves a calendar entry as much as a one-off does. It
        // was missing here because generation came later than the booking path, and a
        // weekly class that appears in nobody's calendar is the one most likely to be
        // forgotten — it is the one people stop actively remembering.
        if (calendarInvite.configured()) {
          try { await calendarInvite.sync(rows[0].id) }
          catch (e) { console.warn('[series] no calendar entry for ' + d.on_date + ': ' + e.message) }
        }
      }
    } catch (e) {
      const m = String(e.message || '')
      const reason = /sessions_teacher_no_overlap/.test(m) ? 'the teacher is already busy then'
        : /sessions_student_no_overlap/.test(m) ? 'the student is already busy then'
          : m.slice(0, 120)
      skipped.push({ date: d.on_date, reason })
    }
  }

  await db.$executeRawUnsafe(`UPDATE "session_series" SET updated_at = now() WHERE id = $1::uuid`, seriesId)
  return { seriesId, generated: made.length, horizon, skipped }
}

// Every active series, extended by one horizon. This is what a nightly job calls, and
// it is safe to call repeatedly: ON CONFLICT DO NOTHING makes a second run a no-op.
async function generateAll() {
  const rows = await db.$queryRawUnsafe(
    `SELECT id::text AS id FROM "session_series" WHERE status='active' AND deleted_at IS NULL`)
  const out = []
  for (const r of rows) {
    try { out.push(await generate(r.id)) }
    catch (e) { out.push({ seriesId: r.id, error: e.message }) }
  }
  return { series: rows.length, results: out }
}

async function list({ teacherId, studentId } = {}) {
  const conds = ['s.deleted_at IS NULL']
  const p = []; const bind = (v) => { p.push(v); return `$${p.length}` }
  if (teacherId) conds.push(`s.teacher_id = ${bind(teacherId)}::uuid`)
  if (studentId) conds.push(`s.student_id = ${bind(studentId)}::uuid`)
  return db.$queryRawUnsafe(
    `SELECT s.id::text AS id, s.title, s.subject, s.freq, s.by_weekday AS "byWeekday",
            s.time_of_day AS "timeOfDay", s.duration_min AS "durationMin",
            s.starts_on AS "startsOn", s.ends_on AS "endsOn", s.status, s.timezone,
            s.teacher_id::text AS "teacherId", t.name AS "teacherName",
            s.student_id::text AS "studentId", st.name AS "studentName", st.email AS "studentEmail",
            (SELECT count(*)::int FROM "sessions" x
              WHERE x.series_id = s.id AND x.deleted_at IS NULL AND x.starts_at > now()) AS "upcomingCount"
       FROM "session_series" s
       LEFT JOIN "users" t  ON t.id  = s.teacher_id
       LEFT JOIN "users" st ON st.id = s.student_id
      WHERE ${conds.join(' AND ')}
      ORDER BY s.created_at DESC`, ...p)
}

// Ending a series stops FUTURE generation. Lessons already generated stay, because they
// are commitments somebody has in their diary; cancelling them is a separate, deliberate
// act with its own emails.
async function setStatus(id, status) {
  if (!['active', 'paused', 'ended'].includes(status)) throw new AppError('Invalid status', 422)
  await db.$executeRawUnsafe(
    `UPDATE "session_series" SET status=$2, updated_at=now() WHERE id=$1::uuid`, id, status)
  const [{ n }] = await db.$queryRawUnsafe(
    `SELECT count(*)::int AS n FROM "sessions"
      WHERE series_id=$1::uuid AND deleted_at IS NULL AND status='scheduled' AND starts_at > now()`, id)
  return { id, status, upcomingKept: n }
}

module.exports = { create, generate, generateAll, list, setStatus, loadSeries, occurrenceDates }
