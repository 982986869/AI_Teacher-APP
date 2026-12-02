# Teacher calendar + reschedule — what changed and how to deploy

## What it does

- **Teachers see what the admin booked.** The teacher app reads the same lessons as the admin's
  Schedule Call (sessions with `teacher_id` + `student_id`) and the admin's allocations
  (`teacher_students`). New **Calendar** tab: the month, same Sunday-first grid as the admin page.
- **Teachers move their own lessons.** No admin approval and no cut-off. Any lesson that is still
  "scheduled" can be moved, even one that was missed. The new time must be in the future and a
  reason is required. Clashes are refused: the teacher's own other lesson, or the student's lesson
  with any teacher (that other teacher is not named).
- **Mail.** A move queues the existing "Class moved" email (old time struck through, new time, same
  room link). It now also says who moved it and why. It goes to the student, their linked parents
  and the teacher. The 10-minute reminder is re-queued and the Google Calendar entry is moved
  (when configured).
- **Admin.** The new time shows on Schedule Call at once (same row). The move is in the audit log
  (`sessions / reschedule`, actor = the teacher). Every move, by a teacher or an admin, is kept in
  `session_reschedules`.
- **One pair list.** `teacher_assignments` (the teacher app's old list) is copied into
  `teacher_students` and no longer read. Homework now stores its own teacher/student/subject, so
  removing an allocation no longer deletes a child's homework.
- **Privacy fix.** The student Sessions tab used to show an admin-booked 1:1 lesson, with its join
  link, to every student in that class. Now a lesson with a student goes only to that student.

## New API

- `GET  /api/teaching/calendar?from=YYYY-MM-DD&to=YYYY-MM-DD` (teacher; IST days; at most 62 days)
- `POST /api/teaching/lessons/:id/reschedule` `{ startsAt: ISO with zone, reason }` (teacher)

## Deploy (AWS) — SQL FIRST, in this order

Every file is idempotent. Skip any that are already applied.

1. `classroom.sql`, `session_scheduling.sql`, `meeting_provider.sql`, `session_one_to_one.sql`,
   `series_one_to_one.sql`, `teacher_permanent_room.sql`, `pair_room.sql`, `session_presence.sql`
   (Komal's Schedule Call; needed by the code already on main)
2. `teacher_dashboard.sql` (teacher app: `teacher_assignments`, `homework`)
3. **`teacher_one_pair_list.sql`** (this change: homework people columns, pair copy, lesson
   students, `session_reschedules`)

```
psql "$DATABASE_URL" -f prisma/sql/teacher_one_pair_list.sql
```

Then pull, restart the API and publish the app with an EAS update. No `prisma generate` is needed
(all raw SQL).

Mail needs the production mailer (relay or SMTP) and the `/api/jobs` cron that drains
`session_notifications`. Rooms need a real `MEET_PROVIDER` (jitsi/google). The default `static`
provider gives every pair the same link, and the pair-room unique index refuses the second one.

## Tests

- `server/tests/teaching.db.test.js` (real DB): ownership, calendar, reschedule clashes/history,
  homework outliving the pair, student Sessions privacy
- `server/tests/teachingDashboard.test.js`: input rules, lesson fields, the "moved" email (reason
  escaped)
- `src/screens/teacher/__tests__/reschedule.test.mjs`, `teacherCalendar.test.mjs`
