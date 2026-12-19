import axiosInstance from './axiosInstance';
import { API_BASE_URL } from '../constants/config';
import { getToken } from '../utils/storage';

// Server base URL, normalised like axiosInstance (no trailing slash / "/api").
const STREAM_BASE = String(API_BASE_URL || '').replace(/\/+$/, '').replace(/\/api$/i, '');

// Parse one SSE record ("event: x\ndata: {...}") into { event, data }.
function parseSSE(raw) {
  let event = 'message';
  let data = '';
  for (const line of raw.split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) data += line.slice(5).trim();
  }
  let parsed = {};
  try { parsed = data ? JSON.parse(data) : {}; } catch (e) { parsed = {}; }
  return { event, data: parsed };
}

// All AI endpoints require a valid JWT — the token is attached automatically by
// the axiosInstance request interceptor, so nothing auth-related is needed here.
//
// The backend wraps every response as { success, message, data }, so we unwrap
// `res.data.data` and return the payload directly to callers.

// POST /api/ai/lesson/generate → { lessonId, lesson }
// `mode` (optional): a teaching-mode key (eli5/beginner/…/interview). Omit or pass
// null/'auto' to let the teacher auto-select from the student's mastery.
// `source` (optional): a textbook scope { chapterId, kind:'summary' } or
// { chapterId, kind:'topics', topicIds:[…] } — the server derives topic/subject from it,
// so they may be omitted; the lesson comes back with `lesson.source` describing the book.
// `progressId` (optional): a random id the caller then polls with getLessonBuild()
// to show a live percentage while this request is still running.
export const generateLesson = async ({ topic, subject, gradeLevel, mode, prefs, source, progressId }) => {
  // Full lesson generation by Opus can take 30–90s — allow up to 2 minutes.
  const res = await axiosInstance.post('/api/ai/lesson/generate', {
    ...(topic ? { topic } : {}),
    ...(subject ? { subject } : {}),
    ...(gradeLevel ? { gradeLevel } : {}),
    ...(mode && mode !== 'auto' ? { mode } : {}),
    ...(prefs ? { prefs } : {}),
    ...(source ? { source } : {}),
    ...(progressId ? { progressId } : {}),
  }, { timeout: 120000 });
  return res.data.data;
};

// A fresh id for one lesson build (server accepts [A-Za-z0-9_-]{8,64}).
export const newProgressId = () =>
  `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;

// Live build progress → { percent, phase, slide, slidesExpected } or null when the
// server has none yet (404 before the build registers, or an older server).
// `have`: slides already on screen; the reply carries `lesson` (the slides written so
// far) when there are more than that. An older server never sends it.
export const getLessonBuild = async (progressId, have = 0) => {
  try {
    const res = await axiosInstance.get(`/api/ai/lesson-build/${progressId}?have=${have}`, { timeout: 5000 });
    return res.data.data;
  } catch (_) {
    return null;
  }
};

// The teaching-mode catalog (client-side; mirrors server/src/services/teachingModes.js).
// 'auto' = let the teacher choose the register from what it knows about the student.
export const TEACHING_MODES = [
  { key: 'auto', label: 'Auto', short: 'Auto' },
  { key: 'eli5', label: 'Explain Like I’m 5', short: 'ELI5' },
  { key: 'beginner', label: 'Beginner', short: 'Beginner' },
  { key: 'intermediate', label: 'Intermediate', short: 'Standard' },
  { key: 'advanced', label: 'Advanced', short: 'Advanced' },
  { key: 'exam', label: 'Exam Preparation', short: 'Exam' },
  { key: 'revision', label: 'Revision', short: 'Revision' },
  { key: 'interview', label: 'Interview Mode', short: 'Interview' },
];

// GET /api/ai/lesson/:lessonId → { lesson }
export const getLesson = async (lessonId) => {
  const res = await axiosInstance.get(`/api/ai/lesson/${lessonId}`);
  return res.data.data;
};

// POST /api/ai/lesson/:lessonId/doubt → { answer, sessionId, messageId }
export const askDoubt = async (lessonId, { question, slideIndex }) => {
  const body = { question };
  if (slideIndex !== undefined && slideIndex !== null) body.slideIndex = slideIndex;
  const res = await axiosInstance.post(`/api/ai/lesson/${lessonId}/doubt`, body);
  return res.data.data;
};

// POST /api/ai/ask → the unified AI Teacher agent. Returns
// { intent, language, grounded, confidence, sources, answer, resumeCue, ... }.
// Used for in-lesson doubts and free-form questions (intent + RAG + teacher style).
export const askAgent = async ({ text, subject, gradeLevel, lessonId, slideIndex, history, level, pending }) => {
  const body = { text };
  if (subject) body.subject = subject;
  if (gradeLevel) body.gradeLevel = gradeLevel;
  if (lessonId) body.lessonId = lessonId;
  if (slideIndex !== undefined && slideIndex !== null) body.slideIndex = slideIndex;
  if (Array.isArray(history) && history.length) body.history = history;
  if (level) body.level = level;
  if (pending) body.pending = pending; // carries quiz / understanding-check state forward
  const res = await axiosInstance.post('/api/ai/ask', body, { timeout: 30000 });
  return res.data.data;
};

// GET /api/ai/usage → today's AI Teacher budget, as the server counts it.
//   { enabled, exempt, limitSeconds, usedSeconds, remainingSeconds, requests,
//     exhausted, resetsAt }
// `enabled:false` means the cap is switched off server-side (AI_DAILY_LIMIT_MIN=0) and
// `exempt:true` means this account is not subject to it (teacher/admin) — in both cases
// the server sends NO numbers, so the app must hide the meter rather than draw zeros.
//
// Deliberately short-timeout and never retried: this is a label on a screen, and a
// student should not wait on it. A failure resolves to null and the meter stays hidden.
export const getAiUsage = async () => {
  try {
    const res = await axiosInstance.get('/api/ai/usage', { timeout: 10000 });
    return res.data.data;
  } catch (_) {
    return null;
  }
};

// Pull the budget out of a rejected request. The cap answers 429 with the same numbers
// GET /usage returns (middleware/aiUsageLimit.js), so running out is itself a usage
// reading — and the freshest one available. Returns null for every other failure.
export const aiUsageFromError = (e) => {
  const body = e && e.response && e.response.data;
  if (!body || body.code !== 'AI_DAILY_LIMIT_REACHED' || !body.data) return null;
  return { enabled: true, exempt: false, ...body.data };
};

export const isAiLimitError = (e) => !!aiUsageFromError(e);

// GET /api/ai/plan → { action, subject, chapter, reason, weakChapters }
// "What should I study next?" — the existing planner (revise vs learn vs review).
export const getStudyPlan = async (subject) => {
  const res = await axiosInstance.get('/api/ai/plan', {
    params: subject ? { subject } : undefined,
  });
  return res.data.data;
};

// POST /api/ai/revision → generated weak-topic revision (recap + a quick-check quiz).
// Returns { mode, focus, weakChapters, recap, answer, pending, ... }.
export const startRevision = async (subject) => {
  const body = subject ? { subject } : {};
  const res = await axiosInstance.post('/api/ai/revision', body, { timeout: 30000 });
  return res.data.data;
};

// POST /api/ai/lesson/:id/progress → records position, study time & current concept.
// Best-effort telemetry from the live player; failures never block playback.
export const updateLessonProgress = async (lessonId, { slideIndex, total, studyTimeSeconds, concept }) => {
  const body = { slideIndex };
  if (total != null) body.total = total;
  if (studyTimeSeconds != null) body.studyTimeSeconds = studyTimeSeconds;
  if (concept) body.concept = concept;
  const res = await axiosInstance.post(`/api/ai/lesson/${lessonId}/progress`, body);
  return res.data.data;
};

// POST /api/ai/lesson/:id/check → reports an in-lesson comprehension-check outcome.
// Best-effort telemetry from the live player; the server folds it into mastery only
// when DIAGNOSTIC_GATE is on (else recorded:false). Fire-and-forget — the caller
// swallows failures so playback is never affected.
export const postCheckOutcome = async (lessonId, { slideIndex, correct, concept }) => {
  const body = { slideIndex, correct };
  if (concept) body.concept = concept;
  const res = await axiosInstance.post(`/api/ai/lesson/${lessonId}/check`, body);
  return res.data.data;
};

// GET /api/ai/lessons/progress → user's lessons merged with progress (completed/resume).
export const getLessonsProgress = async () => {
  const res = await axiosInstance.get('/api/ai/lessons/progress');
  return res.data.data;
};

// GET /api/ai/chapters/progress → per-chapter completion %, weak/strong, recommended.
export const getChapterProgress = async (subject) => {
  const res = await axiosInstance.get('/api/ai/chapters/progress', {
    params: subject ? { subject } : undefined,
  });
  return res.data.data;
};

// GET /api/ai/session/resume → "Welcome back" continuity snapshot.
// { hasHistory, name, daysSince, last:{subject,chapter,at}, focusConcept, greeting, suggestion }.
export const getResumeContext = async (subject) => {
  const res = await axiosInstance.get('/api/ai/session/resume', {
    params: subject ? { subject } : undefined,
  });
  return res.data.data;
};

// GET /api/ai/memory/summary → progress snapshot.
// { chaptersEngaged, totalDoubts, totalMistakes, quizAccuracy, quiz,
//   weakChapters, strongChapters, recentActivity }.
export const getMemorySummary = async () => {
  const res = await axiosInstance.get('/api/ai/memory/summary');
  return res.data.data;
};

// Streaming agent call (SSE over XHR — RN-compatible, no extra library). Calls
// onMeta/onDelta as events arrive and resolves with the final `done` payload
// (same shape as askAgent). Lets the teacher start speaking sentence-by-sentence.
// `board: true` asks the server to let the teacher draw: it answers with extra `board`
// events (one validated element each — see server/src/utils/boardElements.js) that
// arrive interleaved with the text, in the order the teacher wants them drawn.
export const askAgentStream = ({ text, subject, gradeLevel, lessonId, slideIndex, history, level, pending, board }, { onMeta, onDelta, onBoard } = {}) =>
  new Promise((resolve, reject) => {
    (async () => {
      const token = await getToken().catch(() => null);
      const body = { text };
      if (subject) body.subject = subject;
      if (gradeLevel) body.gradeLevel = gradeLevel;
      if (lessonId) body.lessonId = lessonId;
      if (slideIndex !== undefined && slideIndex !== null) body.slideIndex = slideIndex;
      if (Array.isArray(history) && history.length) body.history = history;
      if (level) body.level = level;
      if (pending) body.pending = pending;
      if (board) body.board = true;

      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${STREAM_BASE}/api/ai/ask/stream`);
      xhr.setRequestHeader('Content-Type', 'application/json');
      xhr.setRequestHeader('Accept', 'text/event-stream');
      if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);

      let seen = 0;
      let buffer = '';
      let final = null;
      let failed = null;

      const drain = () => {
        const full = xhr.responseText || '';
        buffer += full.slice(seen);
        seen = full.length;
        let idx;
        while ((idx = buffer.indexOf('\n\n')) >= 0) {
          const raw = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          if (!raw.trim()) continue;
          const { event, data } = parseSSE(raw);
          if (event === 'meta') { if (onMeta) onMeta(data); }
          else if (event === 'delta') { if (onDelta && data && data.t) onDelta(data.t); }
          else if (event === 'board') { if (onBoard && data && typeof data.op === 'string') onBoard(data); }
          else if (event === 'done') { final = data; }
          else if (event === 'error') { failed = new Error(data.error || 'stream error'); }
        }
      };

      xhr.onprogress = drain;
      xhr.onload = () => { drain(); if (failed) reject(failed); else resolve(final || {}); };
      xhr.onerror = () => reject(new Error('stream connection failed'));
      xhr.ontimeout = () => reject(new Error('stream timed out'));
      xhr.timeout = 45000;
      xhr.send(JSON.stringify(body));
    })().catch(reject);
  });
