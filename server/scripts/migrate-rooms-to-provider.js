'use strict'

// Move every teacher-student pair onto the meeting provider that is currently live.
//
//   node scripts/migrate-rooms-to-provider.js            # show what would change
//   node scripts/migrate-rooms-to-provider.js --apply    # do it
//
// WHY THIS IS NEEDED AT ALL
// A pair's room is permanent by design: it is stored on the pairing and deliberately
// never changes, so both people can learn it once. That is exactly why switching
// MEET_PROVIDER does NOT move anyone — new pairs get Meet links while existing pairs
// keep the Jitsi room they were given, for ever.
//
// This walks the existing pairs and re-mints each one on the live provider.
//
// WHAT IT DOES TO LESSONS
// Upcoming lessons are re-pointed to the new room, because they have not happened yet
// and leaving a child pointed at an abandoned room is the whole problem.
//
// PAST lessons keep their old link. Those rows record where a lesson ACTUALLY took
// place; rewriting them would be a lie about history, and it would break any recording
// later matched to them.
//
// Safe to re-run: a pair already on the live provider is skipped.

require('dotenv').config()

const db = require('../src/config/database')
const meeting = require('../src/services/meeting')
const pairRoom = require('../src/services/pairRoom.service')

const APPLY = process.argv.includes('--apply')

async function main() {
  const active = meeting.activeProvider()
  if (!active.known) {
    console.error(`\nMEET_PROVIDER="${active.key}" is not a known provider. Nothing done.\n`)
    process.exit(1)
  }

  const pairs = await db.$queryRawUnsafe(
    `SELECT ts.id::text AS id, ts.subject,
            ts.meeting_link AS link, ts.meeting_provider AS provider,
            t.name AS teacher, t.email AS teacher_email,
            s.name AS student, s.email AS student_email,
            (SELECT count(*)::int FROM "sessions" x
              WHERE x.teacher_id = ts."teacherId" AND x.student_id = ts."studentId"
                AND x.deleted_at IS NULL AND x.status = 'scheduled' AND x.starts_at > now()) AS upcoming
       FROM "teacher_students" ts
       JOIN "users" t ON t.id = ts."teacherId"
       JOIN "users" s ON s.id = ts."studentId"
      ORDER BY t.name, s.name`)

  const stale = pairs.filter((p) => p.provider !== active.key)
  const fine = pairs.length - stale.length

  console.log(`\nLive provider : ${active.key}`)
  console.log(`Pairs         : ${pairs.length}  (${fine} already on ${active.key}, ${stale.length} to move)`)
  if (!stale.length) { console.log('\nNothing to do.\n'); process.exit(0) }

  console.log('')
  for (const p of stale) {
    console.log(`  ${p.teacher} -> ${p.student}  (${p.subject})`)
    console.log(`      now : ${p.provider || 'no room'}  ${p.link || ''}`)
    console.log(`      upcoming lessons that would be re-pointed: ${p.upcoming}`)
  }

  if (!APPLY) {
    console.log('\nDry run. Re-run with --apply to move them.\n')
    process.exit(0)
  }

  console.log('\nApplying…\n')
  let moved = 0; let failed = 0
  for (const p of stale) {
    try {
      // rotate() mints on the live provider, re-points upcoming lessons, and leaves
      // past ones alone. One pair at a time so a provider rate limit costs one pair
      // rather than the whole run — Meet allows 10 space creations per minute per user.
      const r = await pairRoom.rotate(p.id)
      console.log(`  ok    ${p.teacher} -> ${p.student}  ${r.link}  (${r.upcomingRepointed} lesson(s) re-pointed)`)
      moved += 1
    } catch (e) {
      console.log(`  FAIL  ${p.teacher} -> ${p.student}  ${e.code || ''} ${e.message}`)
      failed += 1
    }
  }

  console.log(`\nMoved ${moved}, failed ${failed}.`)
  if (failed) {
    console.log('Failed pairs keep their old room and can be re-run — this script is idempotent.')
  }
  console.log('\nTell the two people in each moved pair: their link has changed.')
  console.log('Already-booked lessons now carry the new one; the emails already sent carry the old.\n')
  process.exit(failed ? 1 : 0)
}

main().catch((e) => { console.error('\n' + e.stack + '\n'); process.exit(1) })
