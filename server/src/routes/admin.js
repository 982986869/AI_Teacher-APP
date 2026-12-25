'use strict'

// Admin Portal API — mounted at /api/admin. Every route (except login) runs through
// adminAuthenticate (requires an admin_role) then a per-route requirePermission guard.
// The student runtime routes are entirely untouched.

const { Router } = require('express')
const multer = require('multer')
const { adminAuthenticate, requirePermission } = require('../middleware/adminAuth')

const authCtrl = require('../controllers/admin/auth.controller')
const dashboardCtrl = require('../controllers/admin/dashboard.controller')
const usersCtrl = require('../controllers/admin/users.controller')
const contentCtrl = require('../controllers/admin/content.controller')
const reportsCtrl = require('../controllers/admin/reports.controller')
const announceCtrl = require('../controllers/admin/announcements.controller')
const settingsCtrl = require('../controllers/admin/settings.controller')
const flagsCtrl = require('../controllers/admin/featureFlags.controller')
const cmsCtrl = require('../controllers/admin/cms.controller')
const sessionsCtrl = require('../controllers/admin/sessions.controller')
const tuitionCtrl = require('../controllers/admin/tuition.controller')
const testsCtrl = require('../controllers/admin/tests.controller')
const resCtrl = require('../controllers/admin/resources.controller')
const parentsCtrl = require('../controllers/admin/parents.controller')
const analyticsCtrl = require('../controllers/admin/analytics.controller')
const auditCtrl = require('../controllers/admin/audit.controller')
const errorLogsCtrl = require('../controllers/admin/errorLogs.controller')
const aiCtrl = require('../controllers/admin/aiTeacher.controller')
const uploadsCtrl = require('../controllers/admin/uploads.controller')
const booksCtrl = require('../controllers/admin/books.controller')
const scCtrl = require('../controllers/admin/studentContent.controller')

const router = Router()

// In-memory image upload for authored question/option diagrams (max 5 MB, one file).
const imageUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } })
// Textbook PDFs run to tens of megabytes; 40 MB covers a scanned NCERT volume
// without inviting someone to post a gigabyte at a free-tier instance.
const pdfUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 40 * 1024 * 1024, files: 1 } })

// ─── Auth (public login, then everything below requires an admin session) ──────
router.post('/auth/login', authCtrl.login)
router.get('/auth/me', adminAuthenticate, authCtrl.me)

router.use(adminAuthenticate) // ← gate everything past this point

// ─── Dashboard ─────────────────────────────────────────────────────────────────
router.get('/dashboard', requirePermission('dashboard.view'), dashboardCtrl.overview)
router.get('/modules', requirePermission('dashboard.view'), require('../controllers/admin/modules.controller').overview)

// ─── Users ───────────────────────────────────────────────────────────────────
router.get('/users/meta', requirePermission('users.view'), usersCtrl.meta)
router.get('/users', requirePermission('users.view'), usersCtrl.list)
// BEFORE /users/:id — a literal path declared after a parameterised one is never
// reached, because ':id' matches the word "teachers" perfectly happily.
router.post('/users/teachers', requirePermission('users.role'), usersCtrl.createTeacher)
router.get('/users/:id', requirePermission('users.view'), usersCtrl.detail)
router.patch('/users/:id/role', requirePermission('users.role'), usersCtrl.setRole)
// The only route that can make someone a teacher. Self-service was removed: 'teacher'
// grants full content access, so it is a privilege to be granted, not a preference to
// be picked. Same permission as admin roles, for the same reason.
router.patch('/users/:id/account-type', requirePermission('users.role'), usersCtrl.setAccountType)
router.post('/users/:id/reset-password', requirePermission('users.password'), usersCtrl.resetPassword)
router.patch('/users/:id/status', requirePermission('users.edit'), usersCtrl.setStatus)
router.patch('/users/:id/access', requirePermission('users.edit'), usersCtrl.setAccess)
router.delete('/users/:id', requirePermission('users.delete'), usersCtrl.remove)

// ─── Student Results (admin views any student's Results — reuses results.service) ──
const studentResultsCtrl = require('../controllers/admin/studentResults.controller')
router.get('/students/:id/results', requirePermission('users.view'), studentResultsCtrl.results)
router.get('/students/:id/results/attempt/:attemptId', requirePermission('users.view'), studentResultsCtrl.attemptDetail)

// ─── Parents (parent-centric view of the users table) ──────────────────────────
router.get('/parents', requirePermission('users.view'), parentsCtrl.list)
router.get('/parents/:id', requirePermission('users.view'), parentsCtrl.detail)
router.post('/parents/:id/link', requirePermission('users.edit'), parentsCtrl.link)
router.post('/parents/:id/unlink', requirePermission('users.edit'), parentsCtrl.unlink)

// ─── Content ─────────────────────────────────────────────────────────────────
router.get('/content/overview', requirePermission('content.view'), contentCtrl.overview)
router.get('/content/subjects', requirePermission('content.view'), contentCtrl.subjects)
router.get('/content/chapters', requirePermission('content.view'), contentCtrl.chapters)
router.get('/content/mock-tests', requirePermission('content.view'), contentCtrl.mockTests)
router.get('/content/braingym-questions', requirePermission('content.view'), contentCtrl.brainGymQuestions)
router.patch('/content/braingym-questions/:id/status', requirePermission('content.edit'), contentCtrl.setBrainGymStatus)

// ─── Reports ─────────────────────────────────────────────────────────────────
router.get('/reports', requirePermission('reports.view'), reportsCtrl.analytics)
// What each student did: everyone in one list, then one student day by day.
const studentReportsCtrl = require('../controllers/admin/studentReports.controller')
router.get('/student-reports', requirePermission('reports.view'), studentReportsCtrl.list)
router.get('/student-reports/:id', requirePermission('reports.view'), studentReportsCtrl.detail)
router.put('/student-reports/:id/ai-budget', requirePermission('users.edit'), studentReportsCtrl.setAiBudget)

// ─── Analytics (filterable SaaS dashboard, built on analytics.service) ──────────
router.get('/analytics/facets', requirePermission('reports.view'), analyticsCtrl.facets)
router.get('/analytics/summary', requirePermission('reports.view'), analyticsCtrl.summary)
router.get('/analytics/trends', requirePermission('reports.view'), analyticsCtrl.trends)
router.get('/analytics/top', requirePermission('reports.view'), analyticsCtrl.top)
router.get('/analytics/activity', requirePermission('reports.view'), analyticsCtrl.activity)

// ─── AI Teacher (monitor + non-runtime config) ─────────────────────────────────
router.get('/ai-teacher/overview', requirePermission('aiteacher.view'), aiCtrl.overview)
router.get('/ai-teacher/lessons', requirePermission('aiteacher.view'), aiCtrl.lessons)
router.get('/ai-teacher/lessons/:id', requirePermission('aiteacher.view'), aiCtrl.lessonDetail)
router.get('/ai-teacher/lessons/:id/analytics', requirePermission('aiteacher.view'), aiCtrl.lessonAnalytics)
router.patch('/ai-teacher/config', requirePermission('aiteacher.edit'), aiCtrl.saveConfig)

// ─── Announcements ─────────────────────────────────────────────────────────────
router.get('/announcements', requirePermission('announcements.view'), announceCtrl.list)
router.post('/announcements', requirePermission('announcements.edit'), announceCtrl.create)
router.patch('/announcements/:id', requirePermission('announcements.edit'), announceCtrl.update)
router.post('/announcements/:id/transition', requirePermission('announcements.edit'), announceCtrl.transition)
router.delete('/announcements/:id', requirePermission('announcements.edit'), announceCtrl.remove)

// ─── Settings ────────────────────────────────────────────────────────────────
router.get('/settings', requirePermission('settings.view'), settingsCtrl.list)
router.patch('/settings/:key', requirePermission('settings.edit'), settingsCtrl.update)

// ─── Feature Flags ─────────────────────────────────────────────────────────────
router.get('/feature-flags', requirePermission('flags.view'), flagsCtrl.list)
router.patch('/feature-flags/:key', requirePermission('flags.edit'), flagsCtrl.update)

// ─── CMS (content hierarchy) ────────────────────────────────────────────────────
router.get('/cms/meta', requirePermission('content.view'), cmsCtrl.meta)
router.get('/cms/nodes', requirePermission('content.view'), cmsCtrl.list)
router.get('/cms/nodes/:id', requirePermission('content.view'), cmsCtrl.get)
router.get('/cms/nodes/:id/versions', requirePermission('content.view'), cmsCtrl.versions)
router.get('/cms/nodes/:id/subtree', requirePermission('content.view'), cmsCtrl.subtree)
router.post('/cms/nodes/:id/duplicate', requirePermission('content.edit'), cmsCtrl.duplicate)
router.post('/cms/nodes', requirePermission('content.edit'), cmsCtrl.create)
router.post('/cms/nodes/reorder', requirePermission('content.edit'), cmsCtrl.reorder)
router.patch('/cms/nodes/:id', requirePermission('content.edit'), cmsCtrl.update)
router.post('/cms/nodes/:id/status', requirePermission('content.edit'), cmsCtrl.transition) // publish gated inside
router.post('/cms/nodes/:id/versions/:version/restore', requirePermission('content.edit'), cmsCtrl.restore)
router.delete('/cms/nodes/:id', requirePermission('content.edit'), cmsCtrl.remove)

// ── Sessions ────────────────────────────────────────────────────────────────────
router.get('/sessions', requirePermission('content.view'), sessionsCtrl.list)
// BEFORE /sessions/:id — a literal path declared after a parameterised one is never
// reached, because ':id' happily matches the word "meeting-provider".
router.get('/sessions/meeting-provider', requirePermission('content.view'), sessionsCtrl.provider)
router.get('/sessions/:id', requirePermission('content.view'), sessionsCtrl.get)
router.post('/sessions', requirePermission('content.edit'), sessionsCtrl.create)
router.patch('/sessions/:id', requirePermission('content.edit'), sessionsCtrl.update)
router.post('/sessions/:id/status', requirePermission('content.edit'), sessionsCtrl.transition)
router.post('/sessions/:id/meeting-link', requirePermission('content.edit'), sessionsCtrl.regenerateLink)
router.delete('/sessions/:id', requirePermission('content.edit'), sessionsCtrl.remove)

// ── 1:1 tuition ───────────────────────────────────────────────────────────────
// Who teaches whom (allocations) and where each teacher's standing room is. Both are
// prerequisites for booking a lesson, so they sit beside sessions rather than under it.
router.get('/tuition/allocations', requirePermission('content.view'), tuitionCtrl.listAllocations)
router.post('/tuition/allocations', requirePermission('content.edit'), tuitionCtrl.createAllocation)
router.delete('/tuition/allocations/:id', requirePermission('content.edit'), tuitionCtrl.removeAllocation)

router.get('/tuition/teachers', requirePermission('content.view'), tuitionCtrl.listTeachers)
router.get('/tuition/students', requirePermission('content.view'), tuitionCtrl.listStudents)
// A room belongs to a teacher-student PAIR, so both routes hang off the allocation.
// ensure mints one if the pair has none; rotate replaces one that has leaked. Two
// separate routes because they are two very different acts.
router.post('/tuition/allocations/room', requirePermission('content.edit'), tuitionCtrl.ensureRoom)
router.post('/tuition/allocations/:id/room/rotate', requirePermission('content.edit'), tuitionCtrl.rotateRoom)

// The month grid behind "Schedule Call": pick a teacher, then look at their month.
router.get('/tuition/calendar', requirePermission('content.view'), tuitionCtrl.calendar)

// Regular (recurring) lessons. A series is the RULE; the lessons are generated rows.
router.get('/tuition/series', requirePermission('content.view'), tuitionCtrl.listSeries)
router.post('/tuition/series', requirePermission('content.edit'), tuitionCtrl.createSeries)
router.post('/tuition/series/:id/generate', requirePermission('content.edit'), tuitionCtrl.regenerateSeries)
router.post('/tuition/series/:id/status', requirePermission('content.edit'), tuitionCtrl.setSeriesStatus)

// ── Tests (Mock Tests) ──────────────────────────────────────────────────────────
router.get('/tests', requirePermission('content.view'), testsCtrl.list)
router.get('/tests/subjects', requirePermission('content.view'), testsCtrl.subjects) // before /tests/:id
router.get('/tests/classes', requirePermission('content.view'), testsCtrl.classes)   // before /tests/:id
router.get('/tests/:id', requirePermission('content.view'), testsCtrl.get)
router.post('/tests', requirePermission('content.edit'), testsCtrl.create)
router.patch('/tests/:id', requirePermission('content.edit'), testsCtrl.update)
router.post('/tests/:id/status', requirePermission('content.edit'), testsCtrl.transition)
router.post('/tests/:id/duplicate', requirePermission('content.edit'), testsCtrl.duplicate)
router.delete('/tests/:id', requirePermission('content.edit'), testsCtrl.remove)
router.post('/tests/:id/questions', requirePermission('content.edit'), testsCtrl.addQuestion)
router.post('/tests/:id/questions/reorder', requirePermission('content.edit'), testsCtrl.reorderQuestions)
router.patch('/tests/:id/questions/:qid', requirePermission('content.edit'), testsCtrl.updateQuestion)
router.post('/tests/:id/questions/:qid/duplicate', requirePermission('content.edit'), testsCtrl.duplicateQuestion)
router.delete('/tests/:id/questions/:qid', requirePermission('content.edit'), testsCtrl.removeQuestion)

// ── Online Tests (imported examin8 MCQ tests; class → subject → chapter → test) ──
const otCtrl = require('../controllers/admin/onlineTests.controller')
router.get('/online-tests/classes', requirePermission('content.view'), otCtrl.classes)
router.get('/online-tests/subjects', requirePermission('content.view'), otCtrl.subjects)
router.get('/online-tests/subjects/:slug/chapters', requirePermission('content.view'), otCtrl.chapters)
router.get('/online-tests/tests', requirePermission('content.view'), otCtrl.tests)
router.post('/online-tests/reorder', requirePermission('content.edit'), otCtrl.reorder)
router.get('/online-tests/:id', requirePermission('content.view'), otCtrl.test)
router.delete('/online-tests/:id', requirePermission('content.edit'), otCtrl.remove)

// ── Resources (browse subjects; manage chapters + previous-year papers) ─────────
router.get('/resources/classes', requirePermission('content.view'), resCtrl.classesList)
router.get('/resources/subjects', requirePermission('content.view'), resCtrl.subjects)
router.patch('/resources/subjects/:id', requirePermission('content.edit'), resCtrl.renameSubject)
router.get('/resources/subjects/:slug/chapters', requirePermission('content.view'), resCtrl.chapters)
router.post('/resources/subjects/:slug/chapters', requirePermission('content.edit'), resCtrl.createChapter)
router.get('/resources/subjects/:slug/papers', requirePermission('content.view'), resCtrl.papers)
router.post('/resources/subjects/:slug/papers/reorder', requirePermission('content.edit'), resCtrl.reorderPapers)
router.post('/resources/subjects/:slug/papers', requirePermission('content.edit'), resCtrl.createPaper)
router.get('/resources/subjects/:slug/papers/:extUid', requirePermission('content.view'), resCtrl.paperOne)
router.put('/resources/subjects/:slug/papers/:extUid', requirePermission('content.edit'), resCtrl.updatePaper)
router.delete('/resources/subjects/:slug/papers', requirePermission('content.edit'), resCtrl.deletePaper)
router.post('/resources/chapters/reorder', requirePermission('content.edit'), resCtrl.reorderChapters)
router.patch('/resources/chapters/:id', requirePermission('content.edit'), resCtrl.updateChapter)
router.post('/resources/chapters/:id/status', requirePermission('content.edit'), resCtrl.chapterStatus)
router.get('/resources/chapters/:id/notes', requirePermission('content.view'), resCtrl.chapterNotes)
router.put('/resources/chapters/:id/notes', requirePermission('content.edit'), resCtrl.saveChapterNotes)
router.get('/resources/chapters/:id/questions/:type', requirePermission('content.view'), resCtrl.chapterQuestions)
router.put('/resources/chapters/:id/questions/:type', requirePermission('content.edit'), resCtrl.saveChapterQuestions)
router.post('/resources/upload-image', requirePermission('content.edit'), imageUpload.single('file'), uploadsCtrl.uploadContentImage)

// ── Uploaded books ──────────────────────────────────────────────────────────
// Upload a PDF, generate notes / quiz / practice / resources per chapter, review,
// and decide what students see. Every verb here is a write except the two lists,
// and all of them are behind content permissions — the student side is read-only.
router.get('/books', requirePermission('content.view'), booksCtrl.list)
router.get('/books/meta', requirePermission('content.view'), booksCtrl.meta)   // before /books/:id
router.get('/books/:id', requirePermission('content.view'), booksCtrl.one)
router.post('/books', requirePermission('content.edit'), pdfUpload.single('file'), booksCtrl.upload)
router.get('/books/:id/chapters', requirePermission('content.view'), booksCtrl.chapters)
router.get('/books/:id/reads', requirePermission('content.view'), booksCtrl.reads)
// Who a book is shared with — a book reaches only these students.
router.get('/books/:id/recipients', requirePermission('content.view'), booksCtrl.listRecipients)
router.post('/books/:id/publish-ready', requirePermission('content.edit'), booksCtrl.publishReady)
router.post('/books/:id/generate-missing', requirePermission('content.edit'), booksCtrl.generateMissing)
router.post('/books/:id/recipients', requirePermission('content.edit'), booksCtrl.addRecipients)
router.delete('/books/:id/recipients/:studentId', requirePermission('content.edit'), booksCtrl.removeRecipient)
router.patch('/books/:id', requirePermission('content.edit'), booksCtrl.update)
router.post('/books/:id/publish', requirePermission('content.edit'), booksCtrl.publish)
router.delete('/books/:id', requirePermission('content.edit'), booksCtrl.remove)
router.post('/books/chapter/:chapterId/generate', requirePermission('content.edit'), booksCtrl.generate)
router.post('/books/chapter/:chapterId/visible', requirePermission('content.edit'), booksCtrl.setChapterVisible)
router.get('/books/chapter/:chapterId/text', requirePermission('content.view'), booksCtrl.chapterText)
router.patch('/books/chapter/:chapterId', requirePermission('content.edit'), booksCtrl.editChapter)
router.get('/books/chapter/:chapterId/concepts', requirePermission('content.view'), booksCtrl.concepts)
router.post('/books/chapter/:chapterId/concepts/relink', requirePermission('content.edit'), booksCtrl.relinkConcepts)
router.get('/books/content/:id', requirePermission('content.view'), booksCtrl.content)
router.post('/books/content/:id/status', requirePermission('content.edit'), booksCtrl.setStatus)
router.patch('/books/content/:id', requirePermission('content.edit'), booksCtrl.updateContent)
router.delete('/resources/chapters/:id', requirePermission('content.edit'), resCtrl.deleteChapter)

// ── Personal content (one student or several, never a whole class) ─────────────
// Files go on disk like other uploads (services/storage.js); 40 MB covers a big PDF.
router.get('/student-content/students', requirePermission('content.view'), scCtrl.students)
router.get('/student-content/students/:id', requirePermission('content.view'), scCtrl.studentItems)
router.get('/student-content', requirePermission('content.view'), scCtrl.list)
router.post('/student-content', requirePermission('content.edit'), pdfUpload.single('file'), scCtrl.create)
router.get('/student-content/:id', requirePermission('content.view'), scCtrl.get)
router.patch('/student-content/:id', requirePermission('content.edit'), pdfUpload.single('file'), scCtrl.update)
router.post('/student-content/:id/recipients', requirePermission('content.edit'), scCtrl.addRecipients)
router.delete('/student-content/:id/recipients/:studentId', requirePermission('content.edit'), scCtrl.removeRecipient)
router.post('/student-content/:id/restore', requirePermission('content.edit'), scCtrl.restore)
router.delete('/student-content/:id', requirePermission('content.edit'), scCtrl.remove)

// ─── Audit Logs ────────────────────────────────────────────────────────────────
router.get('/audit/facets', requirePermission('audit.view'), auditCtrl.facets)
router.get('/audit', requirePermission('audit.view'), auditCtrl.list)

// ─── Error Logs ────────────────────────────────────────────────────────────────
// Separate permission from audit.view: an audit entry is a record of what staff did,
// which support needs; an error log is a stack trace naming internal files, which it
// does not. Purging is narrower still.
router.get('/error-logs/facets', requirePermission('logs.view'), errorLogsCtrl.facets)
router.get('/error-logs', requirePermission('logs.view'), errorLogsCtrl.list)
router.delete('/error-logs', requirePermission('logs.manage'), errorLogsCtrl.purge)

module.exports = router
