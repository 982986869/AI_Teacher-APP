'use strict'

// ─────────────────────────────────────────────────────────────────────────────
// The AI Teacher budget: what one student's Claude calls may COST per month.
//
// MONEY, MEASURED FROM THE API'S OWN TOKEN COUNTS
// Every Claude reply says how many tokens it used. AnthropicProvider hands that
// to recordUsage(), which prices it (config.aiUsage.prices) and adds it to the
// student's row for today in ai_usage_daily.cost_micros (millionths of a USD).
// The monthly figure is the SUM over the current IST calendar month.
//
// WHICH STUDENT? The gate (middleware/aiUsageLimit) opens an AsyncLocalStorage
// context for each capped request; every model call made while serving it —
// however deep in the services — lands in that context. Calls made outside one
// (admin uploads, Brain Gym generation, exempt teachers) are not charged to
// anyone.
//
// The student sees POINTS: 1 point = $0.001, so the default $2 = 2,000 points.
//
// TIME IS STILL COUNTED (seconds_used), from the gaps between a student's own
// requests, because Student Reports shows "AI minutes". It no longer limits
// anyone.
// ─────────────────────────────────────────────────────────────────────────────

const { AsyncLocalStorage } = require('node:async_hooks')
const db = require('../config/database')
const { config } = require('../config/env')

const ai = () => config.aiUsage
const als = new AsyncLocalStorage()

const MICROS_PER_USD = 1e6
const MICROS_PER_POINT = 1000 // 1 point = $0.001

// ─── Pricing ────────────────────────────────────────────────────────────────

// Longest matching prefix wins, so 'claude-haiku-4-5-20251001' finds 'claude-haiku-4-5'.
function priceFor(model) {
  const table = ai().prices || {}
  const id = String(model || '')
  let best = null
  for (const k of Object.keys(table)) {
    if (k !== 'default' && id.startsWith(k) && (!best || k.length > best.length)) best = k
  }
  return table[best || 'default'] || { in: 3, out: 15, cacheWrite: 3.75, cacheRead: 0.3 }
}

// usage = the `usage` object of a Claude reply. Returns whole micro-dollars.
function costMicros(model, usage) {
  if (!usage) return 0
  const p = priceFor(model)
  const n = (v) => Math.max(0, Number(v) || 0)
  // Prices are USD per million tokens, so tokens × price = micro-dollars.
  const micros =
    n(usage.input_tokens) * p.in +
    n(usage.output_tokens) * p.out +
    n(usage.cache_creation_input_tokens) * (p.cacheWrite != null ? p.cacheWrite : p.in * 1.25) +
    n(usage.cache_read_input_tokens) * (p.cacheRead != null ? p.cacheRead : p.in * 0.1)
  return Math.ceil(micros)
}

// ─── Request context ────────────────────────────────────────────────────────

// Run `fn` with every model call inside it charged to userId.
function runAs(userId, fn) {
  const store = { userId, micros: 0, writes: Promise.resolve() }
  return als.run(store, () => fn(store))
}

async function addCost(userId, micros) {
  if (!micros) return
  await db.$executeRawUnsafe(
    `INSERT INTO ai_usage_daily (user_id, day, cost_micros)
     VALUES ($1::uuid, (now() AT TIME ZONE $2)::date, GREATEST(0, $3::bigint))
     ON CONFLICT (user_id, day) DO UPDATE
        SET cost_micros = GREATEST(0, ai_usage_daily.cost_micros + $3::bigint)`,
    userId, ai().timezone, micros)
}

// Called by AnthropicProvider for every reply. Never throws: a broken ledger must
// not cost a student their answer.
function recordUsage(model, usage) {
  const store = als.getStore()
  if (!store) return
  const micros = costMicros(model, usage)
  if (!micros) return
  store.micros += micros
  store.writes = store.writes
    .then(() => addCost(store.userId, micros))
    .catch((e) => console.error('[aiUsage] could not record cost: ' + e.message))
}

// Our failure is not the student's money: give back what this request spent.
function refundStore(store) {
  if (!store || !store.micros) return Promise.resolve()
  const micros = store.micros
  store.micros = 0
  return store.writes.then(() => addCost(store.userId, -micros))
}

// ─── Limits ─────────────────────────────────────────────────────────────────

let defaultCache = { at: 0, micros: null }

// The default monthly limit: Admin > Settings 'ai_monthly_budget' {usd}, else env.
// Cached for a minute so the gate does not read app_settings on every question.
async function defaultLimitMicros() {
  if (defaultCache.micros !== null && Date.now() - defaultCache.at < 60000) return defaultCache.micros
  let usd = ai().monthlyLimitUsd
  try {
    const rows = await db.$queryRawUnsafe(`SELECT value FROM "app_settings" WHERE key = 'ai_monthly_budget' LIMIT 1`)
    const v = rows[0] && rows[0].value
    if (v && v.usd !== undefined && v.usd !== null && Number.isFinite(Number(v.usd)) && Number(v.usd) >= 0) usd = Number(v.usd)
  } catch (e) {
    console.warn('[aiUsage] could not read ai_monthly_budget, using env: ' + e.message)
  }
  defaultCache = { at: Date.now(), micros: Math.round(usd * MICROS_PER_USD) }
  return defaultCache.micros
}

function clearDefaultCache() { defaultCache = { at: 0, micros: null } }

const pts = (micros) => Math.floor(Math.max(0, Number(micros) || 0) / MICROS_PER_POINT)

// This month's budget for one student, in the shape the app and the gate use.
// A limit of 0 (default or custom) means "no cap" — enabled:false.
async function status(userId) {
  const tz = ai().timezone
  const [rows, def] = await Promise.all([
    db.$queryRawUnsafe(
      `SELECT COALESCE((SELECT sum(cost_micros) FROM ai_usage_daily
                         WHERE user_id = $1::uuid
                           AND day >= date_trunc('month', (now() AT TIME ZONE $2))::date), 0)::bigint AS used,
              (SELECT monthly_limit_micros FROM ai_budget_override WHERE user_id = $1::uuid) AS custom,
              ((date_trunc('month', (now() AT TIME ZONE $2)) + interval '1 month') AT TIME ZONE $2) AS resets_at`,
      userId, tz),
    defaultLimitMicros(),
  ])
  const r = rows[0] || {}
  const custom = r.custom == null ? null : Number(r.custom)
  const limit = custom == null ? def : custom
  const used = Math.max(0, Number(r.used) || 0)
  return {
    enabled: limit > 0,
    custom: custom != null,
    limitPoints: pts(limit),
    usedPoints: pts(used),
    remainingPoints: Math.max(0, pts(limit) - pts(used)),
    limitUsd: limit / MICROS_PER_USD,
    usedUsd: used / MICROS_PER_USD,
    exhausted: limit > 0 && used >= limit,
    resetsAt: r.resets_at || null,
  }
}

// usd = null removes the student's custom limit (back to the default).
async function setStudentLimit(userId, usd, adminId) {
  if (usd === null) {
    await db.$executeRawUnsafe(`DELETE FROM ai_budget_override WHERE user_id = $1::uuid`, userId)
    return
  }
  await db.$executeRawUnsafe(
    `INSERT INTO ai_budget_override (user_id, monthly_limit_micros, updated_by, updated_at)
     VALUES ($1::uuid, $2::bigint, $3::uuid, now())
     ON CONFLICT (user_id) DO UPDATE
        SET monthly_limit_micros = EXCLUDED.monthly_limit_micros, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    userId, Math.round(usd * MICROS_PER_USD), adminId || null)
}

// ─── Activity time (for Student Reports only) ───────────────────────────────

const MINIMUM = {
  chat: () => ai().minChargeSec,
  lesson: () => ai().lessonChargeSec,
}

function minimumFor(kind) {
  const f = MINIMUM[kind] || MINIMUM.chat
  return Math.max(1, f())
}

// Count time on this request: real gap inside a burst, the minimum after a long
// gap. One statement, so two requests at once cannot both read the old total.
// Returns the seconds added.
async function charge(userId, kind) {
  const min = minimumFor(kind)
  const rows = await db.$queryRawUnsafe(
    `WITH prev AS (SELECT seconds_used FROM ai_usage_daily
                    WHERE user_id = $1::uuid AND day = (now() AT TIME ZONE $2)::date)
     INSERT INTO ai_usage_daily (user_id, day, seconds_used, requests, first_seen_at, last_seen_at)
     VALUES ($1::uuid, (now() AT TIME ZONE $2)::date, $3, 1, now(), now())
     ON CONFLICT (user_id, day) DO UPDATE
        SET seconds_used = ai_usage_daily.seconds_used +
              CASE
                WHEN now() - ai_usage_daily.last_seen_at <= make_interval(secs => $4::double precision)
                  THEN GREATEST($3::int, EXTRACT(EPOCH FROM (now() - ai_usage_daily.last_seen_at))::int)
                ELSE $3::int
              END,
            requests = ai_usage_daily.requests + 1,
            last_seen_at = now()
     RETURNING seconds_used - COALESCE((SELECT seconds_used FROM prev), 0) AS added`,
    userId, ai().timezone, min, ai().idleSec)
  return Math.max(0, Number((rows[0] || {}).added) || 0)
}

// Give back the time a failed request was counted (see middleware/aiUsageLimit).
async function refund(userId, seconds) {
  if (!(seconds > 0)) return
  await db.$executeRawUnsafe(
    `UPDATE ai_usage_daily
        SET seconds_used = GREATEST(0, seconds_used - $3::int), requests = GREATEST(0, requests - 1)
      WHERE user_id = $1::uuid AND day = (now() AT TIME ZONE $2)::date`,
    userId, ai().timezone, seconds)
}

module.exports = {
  status, setStudentLimit, defaultLimitMicros, clearDefaultCache,
  runAs, recordUsage, refundStore, costMicros, priceFor,
  charge, refund, minimumFor,
  MICROS_PER_POINT,
}
