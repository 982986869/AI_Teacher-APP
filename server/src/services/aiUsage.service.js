'use strict'

// ─────────────────────────────────────────────────────────────────────────────
// The daily AI Teacher budget: 20 minutes per student per calendar day.
//
// HOW TIME IS MEASURED, AND WHY NOT THE OBVIOUS WAY
// The obvious way is for the app to time itself and tell the server. We do not
// do that, because the app is on a child's phone and the thing being limited is
// something children want more of. A reported duration is a number the client
// chooses; this one is derived from the server's own clock.
//
// So time comes from the GAPS BETWEEN A STUDENT'S OWN REQUESTS:
//
//   ask ──12s── ask ──40s── ask ─────── 9 min ─────── ask ──8s── ask
//        └ 12s charged      └ 40s charged             └ new burst,  └ 8s
//                                                       charged the
//                                                       minimum
//
// A gap shorter than AI_USAGE_IDLE_SEC is time the student was demonstrably
// working with the AI, so it is charged in full. A longer gap means they went
// away — reading, eating, sleeping — and charging it would make a single
// morning question eat the whole day. That gap instead starts a fresh burst,
// charged the per-request minimum.
//
// WHAT THIS DELIBERATELY DOES NOT CHARGE FOR
// Reading a lesson that is already generated costs nothing, because it asks
// nothing of the model. If the intent were screen-time rather than AI usage,
// this would be the wrong instrument and the app would have to send heartbeats.
//
// WHY THE MINIMUM EXISTS AT ALL
// Without it, the first request of a burst is free (there is no previous
// timestamp to measure from), so a student could spend all day asking one
// question every ten minutes and never be charged a second. The minimum is
// what a single exchange is worth: long enough to read the answer.
//
// Lesson generation carries a larger minimum than a chat turn because it is a
// larger job — several model calls and a full set of slides — and a budget that
// priced them the same would be lying about what was consumed.
// ─────────────────────────────────────────────────────────────────────────────

const db = require('../config/database')
const { config } = require('../config/env')

const ai = () => config.aiUsage

// What one request costs when it opens a burst. Keys are the `cost` a route
// declares; anything unknown pays the chat rate, which is the safe default
// (never free, never the most expensive).
const MINIMUM = {
  chat: () => ai().minChargeSec,
  lesson: () => ai().lessonChargeSec,
}

function minimumFor(kind) {
  const f = MINIMUM[kind] || MINIMUM.chat
  return Math.max(1, f())
}

// Everything the app and the cap need to know, in one shape. Seconds, not
// minutes: minutes are for display, and rounding belongs at the edge.
function shape(row, limitSeconds, resetsAt) {
  const used = Math.max(0, Number((row && row.seconds_used) || 0))
  return {
    limitSeconds,
    usedSeconds: used,
    remainingSeconds: Math.max(0, limitSeconds - used),
    requests: Number((row && row.requests) || 0),
    exhausted: used >= limitSeconds,
    resetsAt: resetsAt || null,
  }
}

// Read today's budget without spending any of it. Used by GET /api/ai/usage so
// the app can show the remaining time, and by the cap before it decides.
async function status(userId) {
  const rows = await db.$queryRawUnsafe(
    `SELECT u.seconds_used, u.requests,
            (((now() AT TIME ZONE $2)::date + 1)::timestamp AT TIME ZONE $2) AS resets_at
       FROM (SELECT 1) AS _
       LEFT JOIN ai_usage_daily u
              ON u.user_id = $1::uuid
             AND u.day = (now() AT TIME ZONE $2)::date`,
    userId, ai().timezone)
  const row = rows[0] || {}
  return shape(row, ai().limitSeconds, row.resets_at)
}

// Spend time on this request and return the budget as it now stands.
//
// One statement, so two requests arriving together cannot both read the old
// total and write back the same sum — the second one's arithmetic runs against
// the first one's result because the row is locked by then.
async function charge(userId, kind) {
  const min = minimumFor(kind)
  const rows = await db.$queryRawUnsafe(
    `INSERT INTO ai_usage_daily (user_id, day, seconds_used, requests, first_seen_at, last_seen_at)
     VALUES ($1::uuid, (now() AT TIME ZONE $2)::date, $3, 1, now(), now())
     ON CONFLICT (user_id, day) DO UPDATE
        SET seconds_used = ai_usage_daily.seconds_used +
              CASE
                -- Still in the same burst: charge the real elapsed time, but never
                -- less than this request is worth on its own.
                WHEN now() - ai_usage_daily.last_seen_at <= make_interval(secs => $4::double precision)
                  THEN GREATEST($3::int, EXTRACT(EPOCH FROM (now() - ai_usage_daily.last_seen_at))::int)
                -- Came back after a long gap: a new burst, charged the minimum.
                ELSE $3::int
              END,
            requests = ai_usage_daily.requests + 1,
            last_seen_at = now()
     RETURNING seconds_used, requests,
               (((now() AT TIME ZONE $2)::date + 1)::timestamp AT TIME ZONE $2) AS resets_at`,
    userId, ai().timezone, min, ai().idleSec)

  const row = rows[0] || {}
  const out = shape(row, ai().limitSeconds, row.resets_at)

  // Stamp the moment they ran out, once per day. Separate from the charge so the
  // charge stays one statement, and best-effort so a failure here can never cost
  // a student their answer.
  if (out.exhausted) {
    try {
      await db.$executeRawUnsafe(
        `UPDATE ai_usage_daily SET limit_hit_at = now()
          WHERE user_id = $1::uuid AND day = (now() AT TIME ZONE $2)::date
            AND limit_hit_at IS NULL`,
        userId, ai().timezone)
    } catch (e) {
      console.warn('[aiUsage] could not stamp limit_hit_at: ' + e.message)
    }
  }

  return out
}

// Give back what a failed request was charged (see middleware/aiUsageLimit).
async function refund(userId, seconds) {
  if (!(seconds > 0)) return
  await db.$executeRawUnsafe(
    `UPDATE ai_usage_daily
        SET seconds_used = GREATEST(0, seconds_used - $3::int), requests = GREATEST(0, requests - 1), limit_hit_at = NULL
      WHERE user_id = $1::uuid AND day = (now() AT TIME ZONE $2)::date`,
    userId, ai().timezone, seconds)
}

// For the admin screen: who is actually running out, and who never comes close.
// The question behind it is whether 20 minutes is the right number.
async function dayReport(day) {
  return db.$queryRawUnsafe(
    `SELECT u.user_id::text AS "userId", usr.name, usr.grade,
            u.seconds_used AS "usedSeconds", u.requests,
            u.limit_hit_at AS "limitHitAt", u.first_seen_at AS "firstSeenAt", u.last_seen_at AS "lastSeenAt"
       FROM ai_usage_daily u
       JOIN "users" usr ON usr.id = u.user_id
      WHERE u.day = COALESCE($1::date, (now() AT TIME ZONE $2)::date)
      ORDER BY u.seconds_used DESC`,
    day || null, ai().timezone)
}

module.exports = { status, charge, refund, dayReport, minimumFor }
