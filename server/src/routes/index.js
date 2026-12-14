'use strict'

const { Router } = require('express')
const healthRouter = require('./health')
const { authenticate, requireFullAccess } = require('../middleware/auth')

const router = Router()

// ── The content paywall ───────────────────────────────────────────────────────
// `paid` mounts a router behind requireFullAccess: a free account gets 403 LOCKED
// and the app raises its unlock sheet. This is the enforcement — the locks the app
// draws are presentation, and a token plus curl would walk straight past them.
//
// It is applied HERE, in one list, rather than inside each router, so that the set
// of things you have to pay for is one readable block instead of a property you can
// only discover by opening nineteen files. A new content router that forgets to
// register here is the failure mode; see the routing test.
//
// authenticate is repeated because requireFullAccess needs req.scope and most of
// these routers only authenticate internally, i.e. too late. It short-circuits when
// req.user is already set, so this costs nothing.
const paid = (mod) => [authenticate, requireFullAccess, mod]

router.use('/health',    healthRouter)
router.use('/config',    require('./config'))
router.use('/cms',       require('./cms'))
router.use('/auth',      require('./auth'))

// Work triggered by an external scheduler, gated by a shared secret rather than by a
// session. Mounted here, outside the admin router, because that one gates everything
// past its login on an admin JWT and a cron service has none.
router.use('/jobs',      require('./jobs'))

// Free: the whole point of the free tier. Brain Gym, the Arena and the games are
// what a new account can do before paying, and support is how they ask to pay.
router.use('/brain-gym',  require('./brainGym'))
router.use('/arena',      require('./arena'))
router.use('/support',    require('./support'))
router.use('/parent',     require('./parent'))
// Free: the app reports its own swallowed errors here. Paywalling the error reporter
// would hide exactly the bugs a free account hits on its way to paying.
router.use('/logs',       require('./logs'))

// Free. Every endpoint here is a derived view of the student's OWN history —
// mastery, weak concepts, revision due, results, mistake book. None of them return
// lesson or question content, so there is nothing here to withhold, and for a free
// account they are all empty anyway. The Results SCREEN is gated in the app; that is
// a product choice about what to show, not a leak this router could cause.
router.use('/learning',   require('./learning'))
router.use('/announcements', authenticate, require('./announcements'))
router.use('/books',        authenticate, require('./books'))

// Free. Which teacher to render, matched to the voice the student is actually
// hearing. Not gated: the lesson screen needs it before it knows whether the
// student is paid, and it returns no lesson content — only a name and asset URLs.
router.use('/teacher',    require('./teacherIdentity'))

// Teacher <-> student homework: rosters, setting work, and a student's own list.
// Not under /teacher — that prefix is the AI teacher's identity above. Not paid
// either: homework is set BY a school, so gating it behind the student's own
// subscription would let a lapsed plan hide work their teacher assigned.
//
// NOTE: /classroom and /teaching + /homework below are two implementations of the same
// idea, from two branches that landed together. Both are mounted so neither app breaks
// mid-merge; one of them should be retired deliberately rather than by a merge
// resolution. /teaching is the newer and more complete of the two.
router.use('/classroom',  require('./classroom'))

// The human teacher's dashboard (teachers only — routes/teaching.js), and a student's
// homework (routes/homework.js) and classes with their room links (routes/myClasses.js).
// Not paywalled: these are the live classes, not app content.
router.use('/teaching',   require('./teaching'))
router.use('/homework',   require('./homework'))
router.use('/my-classes', require('./myClasses'))
// Files, links and notes an admin gave this one student (routes/myContent.js).
router.use('/my-content', require('./myContent'))

// Free. Figure images for the lesson board, fetched by a plain <Image> URL. They are
// NCERT's own published figures; the paid part is the lesson that shows them, and the
// ids only ever reach a client inside a lesson (routes/textbookFigures.js).
router.use('/textbook-figures', require('./textbookFigures'))
// Free, same reasoning: diagrams the server drew for a lesson (routes/lessonDiagrams.js).
router.use('/lesson-diagrams', require('./lessonDiagrams'))

// Paid.
router.use('/ai',           paid(require('./ai')))
router.use('/textbooks', paid(require('./textbooks')))   // textbook browsing for the AI Teacher
router.use('/knowledge',    paid(require('./knowledge')))
router.use('/tts',          paid(require('./tts')))
// Real per-minute cost (HeyGen streaming avatar) — paid tier on top of the
// tester-allowlist + enabled flag already gating it inside routes/avatar.js.
router.use('/avatar',       paid(require('./avatar')))
router.use('/resources',    paid(require('./resources')))
router.use('/mcq-practice', paid(require('./mcqPractice')))
router.use('/activities',   paid(require('./activities')))
router.use('/online-tests', paid(require('./onlineTest')))
router.use('/offline-tests', paid(require('./offlineTest')))
router.use('/mock-tests',   paid(require('./mockTests')))
// The lobby is mounted FIRST and without paid(): a student with a booked lesson must
// be able to reach it whatever their content plan. Anything it does not match falls
// through to the paid sessions router below.
// STU-024: recording stream. Before the paid/auth mount: the video player sends no
// bearer token, so the signed link handed out by GET /sessions is the authorisation.
router.get('/sessions/:id([0-9a-fA-F-]{36})/recording', require('../controllers/sessions.controller').recording)
router.use('/sessions',     require('./presence'))
router.use('/sessions',     paid(require('./sessions')))

router.use('/admin',      require('./admin'))

module.exports = router
