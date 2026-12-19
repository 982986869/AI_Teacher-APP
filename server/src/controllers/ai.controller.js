'use strict'

const { validationResult } = require('express-validator')
const aiService = require('../services/ai.service')
const teachingModes = require('../services/teachingModes')
const agentService = require('../services/agent.service')
const memoryService = require('../services/memory.service')
const masteryService = require('../services/mastery.service')
const knowledgeGraph = require('../services/knowledgeGraph.service')
const { config } = require('../config/env')
const plannerService = require('../services/planner.service')
const sessionService = require('../services/session.service')
const progressService = require('../services/progress.service')
const lessonService = require('../services/lesson.service')
const lessonBuildProgress = require('../services/lessonBuildProgress')
const { parseSourceBody } = require('../services/lessonSource')
const ApiResponse = require('../utils/ApiResponse')
const { AppError } = require('../middleware/errorHandler')
const aiUsage = require('../services/aiUsage.service')
const aiUsageLimitMw = require('../middleware/aiUsageLimit')

// The AI Teacher only ever knows the student's OWN class/stream (from req.scope) —
// never a client-supplied gradeLevel. Returns the class string or null.
// NOTE: the AI Teacher ALWAYS teaches the asked topic — it never refuses a question as
// "out of syllabus". Only the explanation DEPTH changes with the class (see the
// class-level guidance in lessonGeneration.prompt.js / the agent). Content restriction
// by class/stream applies to Practice/Resources/BrainGym, NOT to what the teacher will
// explain when a student asks.
const scopeGrade = (req) => (req.scope && req.scope.classNum ? String(req.scope.classNum) : null)

// ─── POST /api/ai/lesson/generate ────────────────────────────────────────────

async function generateLesson(req, res, next) {
  try {
    const errors = validationResult(req)
    if (!errors.isEmpty()) return ApiResponse.error(res, errors.array()[0].msg, 422)

    // Optional textbook scope: { chapterId, kind: 'summary' | 'topics', topicIds }.
    // With it, topic/subject come from the book; the service derives them.
    const { source, error: sourceError } = parseSourceBody(req.body)
    if (sourceError) return ApiResponse.error(res, sourceError, 422)
    const topic = req.body.topic ? String(req.body.topic).trim() : ''
    const subject = req.body.subject ? String(req.body.subject).trim() : ''
    // The AI always teaches at the student's OWN class — never asks, never higher,
    // never a client-supplied grade.
    // A textbook lesson is taught at the BOOK's class (the service takes it from the
    // chapter), so it needs no profile class.
    const grade = scopeGrade(req)
    if (!grade && !source) return ApiResponse.error(res, 'Complete your class profile to start lessons.', 422, 'PROFILE_INCOMPLETE')

    // Optional teaching mode (the "how"): honour a valid explicit choice, else null so
    // the service auto-selects from the learner's mastery. Invalid values are ignored
    // (never an error) — the API stays backward compatible.
    const mode = teachingModes.isMode(req.body.mode) ? req.body.mode : null

    const lesson = await aiService.generateLesson({
      userId: req.user.id,
      topic,
      subject,
      gradeLevel: grade,
      board: req.scope && req.scope.board,
      stream: req.scope && req.scope.stream,
      language: req.scope && req.scope.language,
      mode,
      prefs: req.body.prefs, // learner preferences (sanitised in the service)
      source,
      // Optional client-chosen id: the app polls GET /api/ai/lesson-build/:id with it
      // to show a live percentage. Malformed / absent → no tracking, nothing else changes.
      onProgress: lessonBuildProgress.isProgressId(req.body.progressId)
        ? lessonBuildProgress.start(req.user.id, req.body.progressId)
        : undefined,
    })

    return ApiResponse.created(
      res,
      { lessonId: lesson.id, lesson },
      'Lesson generated successfully'
    )
  } catch (err) {
    next(err)
  }
}

// ─── GET /api/ai/lesson-build/:progressId ─────────────────────────────────────
// Live progress of a lesson being generated → { percent, phase, slide, slidesExpected }.
// With ?have=N it also returns `lesson` (the slides written so far) once there are more than N.
// Scoped to the caller: one student can never read another's build. 404 until the
// generate request has started tracking it (or after it is forgotten) — the client
// treats that as "no live progress yet" and keeps polling briefly.

function getLessonBuild(req, res) {
  const { progressId } = req.params
  if (!lessonBuildProgress.isProgressId(progressId)) return ApiResponse.error(res, 'Invalid progress id', 422)
  const data = lessonBuildProgress.get(req.user.id, progressId, parseInt(req.query.have, 10))
  if (!data) return ApiResponse.error(res, 'No lesson build in progress', 404)
  return ApiResponse.success(res, data)
}

// ─── GET /api/ai/lesson/:lessonId ─────────────────────────────────────────────

async function getLesson(req, res, next) {
  try {
    const lesson = await lessonService.getLessonWithSlides(req.params.lessonId, req.user.id)
    if (!lesson) throw new AppError('Lesson not found', 404)
    return ApiResponse.success(res, { lesson })
  } catch (err) {
    next(err)
  }
}

// ─── GET /api/ai/lessons ──────────────────────────────────────────────────────

async function getLessons(req, res, next) {
  try {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1)
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 20))
    const result = await lessonService.getUserLessons(req.user.id, { page, limit })
    return ApiResponse.success(res, result)
  } catch (err) {
    next(err)
  }
}

// ─── DELETE /api/ai/lesson/:lessonId ──────────────────────────────────────────

async function deleteLesson(req, res, next) {
  try {
    const deleted = await lessonService.deleteLesson(req.params.lessonId, req.user.id)
    if (!deleted) throw new AppError('Lesson not found', 404)
    return ApiResponse.success(res, { lessonId: req.params.lessonId }, 'Lesson deleted')
  } catch (err) {
    next(err)
  }
}

// ─── POST /api/ai/lesson/:lessonId/doubt ──────────────────────────────────────

async function askDoubt(req, res, next) {
  try {
    const errors = validationResult(req)
    if (!errors.isEmpty()) return ApiResponse.error(res, errors.array()[0].msg, 422)

    const { question, slideIndex } = req.body

    const result = await aiService.answerDoubt({
      userId: req.user.id,
      lessonId: req.params.lessonId,
      question,
      slideIndex: slideIndex !== undefined ? Number(slideIndex) : undefined,
    })

    return ApiResponse.success(res, result)
  } catch (err) {
    next(err)
  }
}

// ─── GET /api/ai/lesson/:lessonId/doubts ──────────────────────────────────────

async function getDoubts(req, res, next) {
  try {
    const result = await lessonService.getDoubtHistory(req.params.lessonId, req.user.id)
    return ApiResponse.success(res, result)
  } catch (err) {
    next(err)
  }
}

// ─── POST /api/ai/ask  (unified AI Teacher agent) ─────────────────────────────
// Intent → RAG retrieve → grounded teacher response → quality guard → resume cue.
async function ask(req, res, next) {
  try {
    const errors = validationResult(req)
    if (!errors.isEmpty()) return ApiResponse.error(res, errors.array()[0].msg, 422)

    const { text, subject, lessonId, slideIndex, history, level, pending } = req.body
    // Optional teaching mode (the "how"): honour a valid explicit choice, else null so
    // the answer is taught in the default register (unchanged behaviour).
    const mode = teachingModes.isMode(req.body.mode) ? req.body.mode : null
    const grade = scopeGrade(req)
    if (!grade) return ApiResponse.error(res, 'Complete your class profile to use the AI Teacher.', 422, 'PROFILE_INCOMPLETE')

    const result = await agentService.ask({
      userId: req.user.id,
      text,
      subject,
      gradeLevel: grade,
      lessonId,
      slideIndex: slideIndex !== undefined && slideIndex !== null ? Number(slideIndex) : undefined,
      history,
      level,
      mode,
      pending,
    })

    return ApiResponse.success(res, result)
  } catch (err) {
    next(err)
  }
}

// ─── POST /api/ai/ask/stream  (Server-Sent Events) ────────────────────────────
// Streams the teacher answer: `meta` event first, then `delta` chunks, then
// `done` with the full guarded result (intent, source, pending, resumeCue…).
async function askStream(req, res, next) {
  const errors = validationResult(req)
  if (!errors.isEmpty()) return ApiResponse.error(res, errors.array()[0].msg, 422)

  const { text, subject, lessonId, slideIndex, history, level, pending } = req.body
  const mode = teachingModes.isMode(req.body.mode) ? req.body.mode : null
  // Need the class to know WHICH LEVEL to teach at — but we never refuse the topic.
  const grade = scopeGrade(req)
  if (!grade) return ApiResponse.error(res, 'Complete your class profile to use the AI Teacher.', 422, 'PROFILE_INCOMPLETE')

  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  })
  if (res.flushHeaders) res.flushHeaders()
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)

  try {
    const final = await agentService.askStream(
      {
        userId: req.user.id, text, subject, gradeLevel: grade, lessonId,
        slideIndex: slideIndex !== undefined && slideIndex !== null ? Number(slideIndex) : undefined,
        history, level, mode, pending,
        board: req.body.board === true,
      },
      { onMeta: (m) => send('meta', m), onDelta: (t) => send('delta', { t }), onBoard: (el) => send('board', el) }
    )
    send('done', final)
  } catch (err) {
    send('error', { error: err && err.message ? err.message : 'stream failed' })
  }
  res.end()
}

// ─── POST /api/ai/revision  (weak-topic revision mode) ────────────────────────
async function startRevision(req, res, next) {
  try {
    const result = await agentService.startRevision({ userId: req.user.id, subject: req.body.subject })
    return ApiResponse.success(res, result)
  } catch (err) {
    next(err)
  }
}

// ─── Lesson progress tracking ─────────────────────────────────────────────────
async function updateProgress(req, res, next) {
  try {
    const errors = validationResult(req)
    if (!errors.isEmpty()) return ApiResponse.error(res, errors.array()[0].msg, 422)
    const result = await progressService.updateProgress({
      userId: req.user.id,
      lessonId: req.params.lessonId,
      slideIndex: Number(req.body.slideIndex),
      total: req.body.total !== undefined ? Number(req.body.total) : undefined,
      studyTimeSeconds: req.body.studyTimeSeconds !== undefined ? Number(req.body.studyTimeSeconds) : undefined,
      concept: req.body.concept,
    })
    return ApiResponse.success(res, result)
  } catch (err) {
    next(err)
  }
}

async function getProgress(req, res, next) {
  try {
    const result = await progressService.getProgress(req.user.id, req.params.lessonId)
    return ApiResponse.success(res, result)
  } catch (err) {
    next(err)
  }
}

// ─── GET /api/ai/lessons/progress ─────────────────────────────────────────────
// The user's lessons merged with their progress (for "completed lessons" + resume).
async function getLessonsProgress(req, res, next) {
  try {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1)
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 30))
    const { lessons, total, totalPages } = await lessonService.getUserLessons(req.user.id, { page, limit })
    const progressById = await progressService.getProgressForLessons(req.user.id, lessons.map((l) => l.id))
    const merged = lessons.map((l) => {
      const p = progressById[l.id] || null
      return {
        ...l,
        percent: p ? p.percent : 0,
        completed: p ? p.completed : false,
        lastSlideIndex: p ? p.lastSlideIndex : 0,
        studyTimeSeconds: p ? p.studyTimeSeconds : 0,
        currentConcept: p ? p.currentConcept : null,
      }
    })
    return ApiResponse.success(res, { lessons: merged, total, page, totalPages })
  } catch (err) {
    next(err)
  }
}

// ─── POST /api/ai/memory/event ────────────────────────────────────────────────
// Record a learning signal: { type: 'doubt'|'mistake'|'quiz', subject, chapter, detail }
async function recordMemory(req, res, next) {
  try {
    const errors = validationResult(req)
    if (!errors.isEmpty()) return ApiResponse.error(res, errors.array()[0].msg, 422)
    const { type, subject, chapter, detail } = req.body
    const result = await memoryService.recordEvent({ userId: req.user.id, type, subject, chapter, detail })
    return ApiResponse.success(res, result)
  } catch (err) {
    next(err)
  }
}

// Idempotency guard for check outcomes — a repeated submission of the SAME check
// (retry, double-tap) must not double-count mastery. Bounded in-process LRU (same
// pattern as the embedding cache); a process restart just forgets, worst case one
// extra best-effort write. Key = user:lesson:slide:concept:correct.
const CHECK_SEEN = new Map()
const CHECK_SEEN_MAX = 2000
function checkSeen(key) {
  if (CHECK_SEEN.has(key)) { CHECK_SEEN.delete(key); CHECK_SEEN.set(key, 1); return true }
  CHECK_SEEN.set(key, 1)
  if (CHECK_SEEN.size > CHECK_SEEN_MAX) CHECK_SEEN.delete(CHECK_SEEN.keys().next().value)
  return false
}

// ─── POST /api/ai/lesson/:lessonId/check ──────────────────────────────────────
// Records the outcome of an in-lesson comprehension check for one slide:
// { slideIndex, correct, concept?, conceptId?, firstTry?, timeMs? }. Ownership-checked.
// Behind DIAGNOSTIC_GATE (default OFF): when ON, resolve the concept DETERMINISTICALLY
// (explicit conceptId, else exact subject+chapter+name match — never embeddings, never
// guessing) and fold the outcome into mastery via the existing EWMA service. Idempotent
// and fire-and-forget — the mastery write never blocks or fails the check. Returns
// { ok, recorded }: recorded=false when the gate is off, the concept can't be resolved,
// or the same check was already recorded. Old clients ignore the extra field.
async function recordCheck(req, res, next) {
  try {
    const errors = validationResult(req)
    if (!errors.isEmpty()) return ApiResponse.error(res, errors.array()[0].msg, 422)
    const lesson = await lessonService.getLessonById(req.params.lessonId, req.user.id)
    if (!lesson) throw new AppError('Lesson not found', 404)

    // Gate OFF (default) → accept but never write mastery (today's behaviour).
    if (!config.flags.diagnosticGate) return ApiResponse.success(res, { ok: true, recorded: false })

    // Deterministic concept resolution: prefer an explicit conceptId, else an EXACT
    // subject+chapter+name lookup. No fuzzy/embedding fallback — unresolved ⇒ recorded:false.
    let conceptId = req.body.conceptId || null
    if (!conceptId && req.body.concept) {
      conceptId = await knowledgeGraph.getConceptId(lesson.subject, lesson.chapter, req.body.concept)
    }
    if (!conceptId) return ApiResponse.success(res, { ok: true, recorded: false })

    // Idempotency — drop duplicate submissions of the same check outcome.
    const key = `${req.user.id}:${lesson.id}:${req.body.slideIndex}:${conceptId}:${req.body.correct ? 1 : 0}`
    if (checkSeen(key)) return ApiResponse.success(res, { ok: true, recorded: false })

    // Fire-and-forget mastery write, reusing the existing EWMA service.
    masteryService.updateMastery({
      userId: req.user.id,
      conceptId,
      signal: req.body.correct ? 'quiz_correct' : 'quiz_wrong',
      timeMs: req.body.timeMs,
    }).catch(() => {})

    return ApiResponse.success(res, { ok: true, recorded: true })
  } catch (err) {
    next(err)
  }
}

// ─── GET /api/ai/memory/summary ───────────────────────────────────────────────
async function getMemorySummary(req, res, next) {
  try {
    const summary = await memoryService.getSummary(req.user.id)
    return ApiResponse.success(res, summary)
  } catch (err) {
    next(err)
  }
}

// ─── GET /api/ai/chapters/progress ────────────────────────────────────────────
// Chapter-based learning view: per-chapter completion %, completed/in-progress,
// weak/strong flags, and the recommended next chapter. Composes existing systems.
async function getChaptersProgress(req, res, next) {
  try {
    const subject = req.query.subject
    const [chapters, weak, strong, plan] = await Promise.all([
      progressService.getChapterProgress(req.user.id, subject),
      memoryService.getWeakChapters(req.user.id, { subject, limit: 50 }),
      memoryService.getStrongChapters(req.user.id, { limit: 50 }),
      plannerService.recommendNext(req.user.id, subject).catch(() => ({})),
    ])
    const weakSet = new Set(weak.filter((w) => w.weakness > 0).map((w) => w.chapter))
    const strongSet = new Set(strong.map((s) => s.chapter))
    const enriched = chapters.map((c) => ({ ...c, weak: weakSet.has(c.chapter), strong: strongSet.has(c.chapter) }))
    return ApiResponse.success(res, {
      chapters: enriched,
      weakChapters: weak.filter((w) => w.weakness > 0),
      strongChapters: strong,
      recommendedChapter: plan && plan.chapter
        ? { subject: plan.subject, chapter: plan.chapter, concept: plan.concept || null, reason: plan.reason, action: plan.action }
        : null,
    })
  } catch (err) {
    next(err)
  }
}

// ─── GET /api/ai/plan ─────────────────────────────────────────────────────────
async function getPlan(req, res, next) {
  try {
    const plan = await plannerService.recommendNext(req.user.id, req.query.subject)
    return ApiResponse.success(res, plan)
  } catch (err) {
    next(err)
  }
}

// ─── GET /api/ai/session/resume ───────────────────────────────────────────────
// "Welcome back" continuity: what we studied last + the weak concept to continue.
async function getResume(req, res, next) {
  try {
    const resume = await sessionService.getResumeContext(req.user.id, {
      subject: req.query.subject,
      user: req.user,
    })
    return ApiResponse.success(res, resume)
  } catch (err) {
    next(err)
  }
}

// GET /api/ai/usage — how much AI Teacher time is left today.
//
// Reading the budget never spends it, so this is safe for the app to poll and
// safe to call on screen open. It answers for the signed-in student only; the
// id comes from the token, so there is nothing here to authorise.
//
// An exempt user (teacher, admin) gets exempt:true and no numbers, rather than a
// fake allowance — the app should hide the countdown for them, not show them a
// limit that will never apply.
async function getUsage(req, res, next) {
  try {
    if (!config.aiUsage.limitSeconds || aiUsageLimitMw.isExempt(req)) {
      return ApiResponse.success(res, { enabled: !!config.aiUsage.limitSeconds, exempt: true })
    }
    const status = await aiUsage.status(req.user.id)
    return ApiResponse.success(res, { enabled: true, exempt: false, ...status })
  } catch (err) {
    next(err)
  }
}

module.exports = {
  generateLesson, getLessonBuild, getLesson, getLessons, deleteLesson, askDoubt, getDoubts,
  ask, askStream, startRevision, updateProgress, getProgress, getLessonsProgress,
  getChaptersProgress, recordMemory, recordCheck, getMemorySummary, getPlan, getResume,
  getUsage,
}
