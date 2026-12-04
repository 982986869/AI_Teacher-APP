# Deploy: Books for chosen students, Study Kit, AI study material from Student Content (2026-12-04)

Run the SQL on AWS BEFORE pulling and restarting. Every file is idempotent, so running one twice does no harm.

```
cd ~/app/server
psql "$DATABASE_URL" -f prisma/sql/book_recipients.sql      # who a book is shared with
psql "$DATABASE_URL" -f prisma/sql/student_content_ai.sql   # student_content.book_id (needs the one above)
node scripts/ai-usage-setup.js                              # Komal's 20-min AI Teacher cap (82234e9)
```

Then `git pull`, restart the API, rebuild/restart admin, and push the app with
`npx eas-cli@latest update --channel production --platform android`.

## What changes for people

- **Books are no longer class-wide.** A student sees a book only if it is shared with them
  (book_recipients) AND the book, chapter and section are published. Books that were
  class-wide before reach nobody until students are picked on the book's admin page.
- **Books is hidden from the admin menu** for now (owner's choice). The page still works at
  `/books`; uncomment the line in `admin/components/nav.ts` to bring it back.
- **Student Content** can send a PDF "with AI study material": it also becomes a book, shared
  with the same students, reviewed at `/student-content/book/<id>`.
- **Study Kit** (was "For You") on the app: one list of everything the teacher gave, with the
  shared books; cards in the app's violet; Notes / Practice / Quiz one tap away.
- **Weekly goal** counts any learning (lessons, practice, tests, doubts, homework) in India
  time, not only AI Gym. Sign-ins no longer show up as "Learning activity".
- Homework and Student Content photos load from the current API even when saved with an old host.

## Checks run locally

Server suite 450/454 (only the 2 known failures: personalization "NEVER refuse",
support.lifecycle teardown). App tests 44/45 (diagramDirector cannot load an extensionless
import, untouched here). Admin `tsc --noEmit` clean.
