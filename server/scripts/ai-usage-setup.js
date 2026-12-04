'use strict'

/**
 * AI Teacher daily-budget schema setup. Idempotent — safe to re-run. Applies
 * prisma/sql/ai_usage_limit.sql (creates ai_usage_daily and its indexes).
 *
 * Nothing is seeded: a student's first AI request creates their row for the day.
 *
 * Usage:  node scripts/ai-usage-setup.js
 *
 * Run this BEFORE deploying the code that uses it. The cap fails open, so a
 * server running the new code against a database without this table keeps
 * answering students — it just logs and enforces nothing, which is the one
 * failure mode worth knowing about rather than discovering from a bill.
 */

require('dotenv').config()
const fs = require('fs')
const path = require('path')
const { PrismaClient } = require('@prisma/client')

const db = new PrismaClient()
const SQL_PATH = path.join(__dirname, '..', 'prisma', 'sql', 'ai_usage_limit.sql')

function splitStatements(sql) {
  return sql
    .split('\n')
    .filter((l) => !l.trim().startsWith('--'))
    .join('\n')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)
}

async function main() {
  await db.$connect()
  const sql = fs.readFileSync(SQL_PATH, 'utf8')
  for (const stmt of splitStatements(sql)) await db.$executeRawUnsafe(stmt)

  const cols = await db.$queryRawUnsafe(
    `SELECT column_name FROM information_schema.columns
      WHERE table_name = 'ai_usage_daily' ORDER BY ordinal_position`)
  console.log('✓ ai_usage_daily ready: ' + cols.map((c) => c.column_name).join(', '))

  const n = await db.$queryRawUnsafe('SELECT count(*)::int AS n FROM ai_usage_daily')
  console.log('  rows: ' + n[0].n)
}

main()
  .catch((err) => { console.error('AI usage setup failed:', err); process.exitCode = 1 })
  .finally(async () => { await db.$disconnect() })
