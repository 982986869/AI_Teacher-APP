'use strict'

const { config } = require('../config/env')
// Called through the module object (providers.getAIProvider) so tests can stub it.
const providers = require('../providers')
// Called through the module object (retriever.retrieve) so tests can stub it.
const retriever = require('./retriever.service')
const { canonicalSubject } = retriever
const { booksService } = require('./textbooks.service')
const { buildLessonContext, pickBookPassages, replyLanguageFor } = require('./lessonContext')
const memory = require('./memory.service')
const mastery = require('./mastery.service')
const planner = require('./planner.service')
const session = require('./session.service')
const lessonService = require('./lesson.service')
const lessonBuildProgress = require('./lessonBuildProgress')
const lifecycle = require('./masteryLifecycle')
const teacherBridge = require('./braingym/teacherBridge')
const mistakeBook = require('./mistakeBook.service')
const db = require('../config/database')
const { applyGuard, trimToLastSentence, createSpokenGate } = require('../utils/responseGuard')
const { createBoardStreamParser } = require('../utils/boardStream')
const { MOCK_BOARD_SAMPLE } = require('../utils/boardElements')
const { quickIntent } = require('../prompts/intentClassify.prompt')

// Grounding floor (config default 0.2 is too low). Below this we answer from
// general knowledge instead of curriculum.
const GROUND_FLOOR = 0.4
// Escalating re-explanation strategies when a student doesn't understand.
const STRATEGY_ORDER = ['simpler', 'analogy', 'example', 'step_by_step']
// Intents that end with an understanding check ("Clear?").
const CHECK_INTENTS = new Set(['concept_explanation', 'doubt', 'formula'])
const ENGAGE_INTENTS = new Set(['concept_explanation', 'doubt', 'formula', 'example_request'])

const LINES = {
  off_topic: {
    en: "Let's stay on the topic. Ask me something about your lesson. Clear?",
    hi: 'अभी पढ़ाई पर ध्यान देते हैं। अपने पाठ के बारे में कुछ पूछो। ठीक है?',
    hinglish: 'Abhi padhai pe focus karte hain. Lesson ke baare me kuch poochho. Theek hai?',
  },
  unclear: {
    en: "I didn't quite catch that. Can you ask it in one short line?",
    hi: 'मैं समझ नहीं पाई। एक छोटी लाइन में फिर से पूछो?',
    hinglish: 'Samajh nahi aaya. Ek chhoti line me phir se poochho?',
  },
  resume: { en: "Let's continue.", hi: 'चलो आगे बढ़ते हैं।', hinglish: 'Chalo, aage badhte hain.' },
  understood: { en: "Good. Let's continue.", hi: 'बहुत बढ़िया! चलो आगे बढ़ते हैं।', hinglish: 'Shabaash! Chalo aage badhte hain.' },
  giveUp: {
    en: "No worries — let's come back to this later. Ask me anything else.",
    hi: 'कोई बात नहीं — इसे बाद में देखेंगे। और कुछ पूछो।',
    hinglish: 'Koi baat nahi — ye baad me dekhte hain. Aur kuch poochho.',
  },
  // Signing off. Warm and without guilt: a student who says they have had enough
  // should not be argued with or made to feel they failed, or they learn not to
  // say it. No question at the end either — this reply is meant to close the
  // conversation, and inviting another turn would undo it.
  stop_lesson: {
    en: "Sure — we'll stop here. You did well today. Come back whenever you're ready.",
    hi: 'ठीक है — आज यहीं रोकते हैं। तुमने अच्छा किया। जब मन हो, फिर आ जाना।',
    hinglish: 'Theek hai — aaj yahin rokte hain. Aaj achha kiya tumne. Jab mann ho, phir aa jaana.',
  },
}
// Reply language, owner decision 2026-11-18 (1a): English, except Hindi/Sanskrit
// lessons ('hi'). Everything that is not 'hi' — including a 'hinglish' carried in an
// older client's `pending` — is answered in English. The hinglish copy below stays
// in place so mirroring can be switched back on.
const langOf = (language) => (language === 'hi' ? 'hi' : 'en')
const line = (key, language) => (LINES[key] && (LINES[key][langOf(language)] || LINES[key].en)) || ''

// ─── Finishing one thing before starting another ─────────────────────────────
// A student mid-way through Physics who asks for Chemistry gets told to wait, and
// the request is remembered rather than dropped.
//
// The trigger is deliberately narrow: the message must NAME a different subject
// while a lesson is running. Anything looser — say, deferring whenever retrieval
// drifts off the lesson's chapter — would start refusing ordinary follow-up
// doubts, which is the opposite of what a teacher should do. Asking "why does
// this work?" must always be answered on the spot.
const SUBJECT_WORDS = {
  physics: /\b(physics|bhautiki)\b|भौतिक/i,
  chemistry: /\b(chemistry|rasayan)\b|रसायन/i,
  biology: /\b(biology|jeev vigyan)\b|जीव\s*विज्ञान/i,
  mathematics: /\b(math|maths|mathematics|ganit)\b|गणित/i,
}

function namedSubject(text) {
  for (const [subject, re] of Object.entries(SUBJECT_WORDS)) {
    if (re.test(String(text || ''))) return subject
  }
  return null
}

// "Let me finish X first, then I'll take Y." Built per language rather than by
// string-concatenating an English frame, so Hindi and Hinglish read naturally.
function deferLine(currentSubject, askedSubject, rawLanguage) {
  const language = langOf(rawLanguage)
  const cur = currentSubject || 'this'
  if (language === 'hi') {
    return `पहले ${cur} का यह हिस्सा पूरा कर लें — फिर ${askedSubject} पढ़ाती हूँ। याद है मुझे।`
  }
  if (language === 'hinglish') {
    return `Pehle ${cur} ka ye topic complete kar lete hain — uske baad ${askedSubject} padhaungi. Yaad hai mujhe.`
  }
  return `Let's finish this ${cur} topic first — then I'll take ${askedSubject}. I've noted it down.`
}

// What the teacher says when the deferred topic's turn comes.
function deferredNowLine(askedSubject, rawLanguage) {
  const language = langOf(rawLanguage)
  if (language === 'hi') return `अब ${askedSubject} पर आते हैं, जैसा तुमने पूछा था।`
  if (language === 'hinglish') return `Ab ${askedSubject} pe aate hain, jaisa tumne poochha tha.`
  return `Now let's come to ${askedSubject}, as you asked.`
}

// Warm greetings — what a real teacher says when you walk in, in the student's
// language. Continuity copy uses the chapter name (a proper noun) inside a
// localized sentence, so it reads naturally in en / hi / hinglish.
const GREET = {
  en: 'Hi! Lovely to see you. What shall we learn today?',
  hi: 'नमस्ते! तुम्हें देखकर अच्छा लगा। आज हम क्या सीखें?',
  hinglish: 'Arre, hello! Tumhe dekh ke accha laga. Aaj kya seekhein?',
}
// Continuation copy. When we know the specific concept the student paused on, name
// it ("shall we continue from escape velocity?"); otherwise reference the chapter.
const CONTINUE = {
  en: (ch, concept) => concept
    ? `Welcome back! We stopped while working on ${ch}. Shall we pick up from ${concept}, or is something else on your mind?`
    : `Welcome back! Last time we were on ${ch}. Shall we continue, or is there something you'd like to ask?`,
  hi: (ch, concept) => concept
    ? `वापस आ गए! पिछली बार हम ${ch} पर रुके थे। ${concept} से आगे बढ़ें, या कुछ और पूछना है?`
    : `वापस आ गए! पिछली बार हम ${ch} पर थे। आगे बढ़ें, या कुछ पूछना है?`,
  hinglish: (ch, concept) => concept
    ? `Welcome back! Pichhli baar hum ${ch} pe ruke the. ${concept} se aage badhein, ya kuch aur poochhna hai?`
    : `Welcome back! Pichhli baar hum ${ch} pe the. Aage badhein, ya kuch poochhna hai?`,
}

// A greeting or acknowledgement → respond like a teacher, not a gatekeeper. In a
// lesson it's a brief warm nod; on the home turn it greets and offers continuity.
async function greetingReply({ userId, language, lessonId, slideIndex, subject }) {
  // The reply language is decided by the lesson's subject (prepareTurn), not by the
  // language the student usually speaks — owner decision 2026-11-18 (English, except
  // Hindi/Sanskrit lessons). memory.getPreferredLanguage is no longer consulted here.
  const lang = langOf(language)
  let answer
  if (lessonId) {
    answer = line('understood', lang) // "Good. Let's continue." — brief, warm, in-lesson
  } else {
    const resume = userId ? await session.getResumeContext(userId, { subject }).catch(() => null) : null
    if (resume && resume.hasHistory && resume.last && resume.last.chapter) {
      const concept = resume.focusConcept && resume.focusConcept.concept ? resume.focusConcept.concept : null
      answer = (CONTINUE[lang] || CONTINUE.en)(resume.last.chapter, concept)
    } else {
      answer = GREET[lang] || GREET.en
    }
  }
  return {
    intent: 'greeting', language: lang, mode: 'greeting',
    grounded: false, source: 'none', confidence: 0, sources: [],
    answer, expecting: null, pending: null,
    resumeCue: lessonId ? line('resume', lang) : null, resumeSlideIndex: slideIndex ?? null,
  }
}

function cannedReply(intent, language, { lessonId, slideIndex, via }) {
  return {
    intent, language, intentVia: via, mode: 'canned',
    grounded: false, source: 'none', confidence: 0, sources: [],
    answer: line(intent, language), expecting: null, pending: null,
    resumeCue: lessonId ? line('resume', language) : null, resumeSlideIndex: slideIndex ?? null,
  }
}

function buildSources(chunks) {
  const seen = new Map()
  for (const c of chunks) {
    const chapter = c.metadata && c.metadata.chapter ? c.metadata.chapter : null
    const key = `${c.sourceTitle}::${chapter || ''}`
    if (!seen.has(key) || c.similarity > seen.get(key).similarity) {
      seen.set(key, { title: c.sourceTitle, chapter, similarity: Math.round(c.similarity * 100) / 100 })
    }
  }
  return [...seen.values()].sort((a, b) => b.similarity - a.similarity).slice(0, 4)
}

// Rule-based understanding signal: did the student get it, not get it, or move on?
// Only a SHORT reply that is nothing but the signal counts ("haan", "nahi samjha").
// Anything longer, any question ("ok but why…?", "right angle kyun…", "why is it not
// zero?"), is a new question — reading it as a signal used to drop the real question.
// Negations are checked FIRST so "nahi samajh aaya" is not read as "samajh aaya".
const QUESTION_WORD = /\b(why|how|what|which|when|where|kyun|kyu|kyon|kaise|kya|kaun|kab|kahan)\b/
const NOT_UNDERSTOOD = /^(no|nope|nah|nahi|nhi|nai|repeat|again|phir se|still confused|confused|not clear|not understood|don'?t (get it|understand)|dont (get it|understand)|didn'?t (get it|understand)|didnt (get it|understand)|do not understand|(main |mujhe )?(samajh|samjh|samjha|samjhi) (nahi|nhi)( aaya| aya)?|(nahi|nhi) (samajh|samjha|samjhi)( aaya| aya)?|samajh nahi aaya( kuch)?|still (don'?t|not) (get it|clear))( (please|pls|yaar|ma'?am|sir))?$/
const UNDERSTOOD = /^(yes|yeah|yep|yup|ok|okay|k|kk|got ?it|clear|cleared|understood|haan|haa|ha|hmm|theek|thik|theek hai|thik hai|done|next|continue|aage|aage chalo|right|good|great|makes sense|clear hai|samajh (gaya|gyi|gayi|gya|aaya|aa gaya|liya)|samjh (gaya|gya|aaya)|ho gaya)( (thanks|thank you|ma'?am|sir|yaar))?$/
// A leading subject ("I don't understand", "I'm confused", "kuch samajh nahi aaya")
// and a leading yes-word before the signal ("haan samajh gaya", "yes, clear") are
// allowed — they are still only the signal.
const SUBJECT_PREFIX = /^(i|i'?m|im|main|mujhe|kuch|abhi bhi)\s+/
const YES_PREFIX = /^(haan|haa|yes|yeah|ok|okay|ji)\s+/
function classifyUnderstanding(text) {
  let t = String(text || '').trim().toLowerCase().replace(/[.!]+$/g, '').replace(/,/g, ' ').replace(/\s+/g, ' ').trim()
  if (!t || t.split(' ').length > 5 || t.includes('?') || QUESTION_WORD.test(t)) return 'other'
  t = t.replace(SUBJECT_PREFIX, '').replace(SUBJECT_PREFIX, '')
  if (NOT_UNDERSTOOD.test(t)) return 'not_understood'
  if (UNDERSTOOD.test(t) || UNDERSTOOD.test(t.replace(YES_PREFIX, ''))) return 'understood'
  return 'other'
}

function logEngagement({ userId, subject, intent, contexts }) {
  if (userId && subject && ENGAGE_INTENTS.has(intent)) {
    const ch = contexts[0] && contexts[0].metadata && contexts[0].metadata.chapter
    memory.recordEvent({ userId, type: 'doubt', subject: canonicalSubject(subject), chapter: ch || '' }).catch(() => {})
  }
}

// Lesson context + concurrent intent/retrieval.
//
// Also loads what is on the student's screen (the slides around `slideIndex` and,
// for a textbook lesson, the most relevant book passages) into `lessonContext`, so
// the teacher answers about THIS slide instead of from general knowledge. Every
// load is best-effort: a failure is logged and the turn continues without it.
// Intent classification runs in parallel with all of it.
const softly = (what) => (e) => { console.error(`[agent] ${what} failed (continuing without it):`, e && e.message ? e.message : e); return null }

async function prepareTurn({ userId, question, subject, gradeLevel, lessonId, slideIndex }) {
  const quick = quickIntent(question)
  const intentP = quick
    ? Promise.resolve({ intent: quick.intent, language: quick.language, confidence: 0.9, via: 'rules' })
    : config.ai.mockMode
      ? Promise.resolve({ intent: 'concept_explanation', language: 'en', confidence: 0.5, via: 'mock' })
      : providers.getAIProvider().classifyIntent(question).then((r) => ({ ...r, via: 'llm' }))

  let lesson = null
  let slides = []
  if (lessonId) {
    const [byId, withSlides] = await Promise.all([
      lessonService.getLessonById(lessonId, userId).catch(softly('lesson read')),
      lessonService.getLessonWithSlides(lessonId, userId).catch(softly('slides read')),
    ])
    lesson = byId
    slides = (lesson && withSlides && Array.isArray(withSlides.slides)) ? withSlides.slides : []
    // STU-032: a question asked while the rest of the lesson is still being written.
    if (lesson && !slides.length) slides = lessonBuildProgress.slidesFor(userId, lessonId) || []
    if (lesson && !subject) subject = lesson.subject
    // A textbook lesson is taught at the BOOK's class (as when it was generated), so
    // its doubts — and their retrieval — use that class, not the profile's.
    if (lesson && lesson.bookChapterId && lesson.gradeLevel) gradeLevel = lesson.gradeLevel
    else if (lesson && !gradeLevel) gradeLevel = lesson.gradeLevel
  }

  // Book passages, only for a textbook lesson.
  let bookP = Promise.resolve('')
  if (lesson && lesson.bookChapterId) {
    const ids = (lesson.bookTopicIds || []).map(Number)
    const cur = slides[Number.isInteger(slideIndex) ? slideIndex : -1]
    bookP = Promise.resolve()
      .then(() => booksService.loadSource({ chapterId: Number(lesson.bookChapterId), kind: ids.length ? 'topics' : 'summary', topicIds: ids }))
      .then((src) => pickBookPassages((src && src.topics) || [], `${question} ${cur ? cur.slideTitle || '' : ''}`))
      .catch(softly('book passages'))
  }

  const retrieveP = Promise.resolve()
    .then(() => retriever.retrieve({ query: question, subject, gradeLevel, minSimilarity: GROUND_FLOOR }))
    .catch(() => ({ chunks: [], grounded: false, topSimilarity: 0 }))
  const [intentRaw, retrieval, bookText] = await Promise.all([intentP, retrieveP, bookP])

  // The reply language comes from the lesson's subject (owner decision 1a), not
  // from the language the question happens to be in.
  const intentRes = { ...intentRaw, detectedLanguage: intentRaw.language, language: replyLanguageFor((lesson && lesson.subject) || subject) }
  const lessonContext = buildLessonContext({ lesson, slides, slideIndex, bookText: bookText || '' })
  return { lesson, subject, gradeLevel, intentRes, retrieval, lessonContext }
}

function teachingResponse({ intent, language, level, via, retrieval, contexts, guarded, lessonId, slideIndex, question, subject }) {
  const wantsCheck = CHECK_INTENTS.has(intent)
  const concept = retrieval.concept || null
  return {
    intent, language, level, intentVia: via, mode: 'teach',
    grounded: retrieval.grounded,
    source: retrieval.grounded ? 'curriculum' : 'model_knowledge',
    confidence: retrieval.topSimilarity, confidenceTier: retrieval.confidenceTier,
    concept: concept ? { name: concept.name, chapter: concept.chapter } : null,
    prereqConcepts: retrieval.prereqConcepts || [],
    sources: buildSources(contexts),
    answer: guarded.text, guard: guarded.flags,
    // Understanding-check loop: ask "Clear?" and wait for the student's signal.
    expecting: wantsCheck ? 'understanding' : null,
    pending: wantsCheck
      ? { kind: 'understanding', topic: question, subject: canonicalSubject(subject), language, attempts: 0, strategy: 'direct', conceptId: concept ? concept.id : null, conceptName: concept ? concept.name : null, chapter: concept ? concept.chapter : null }
      : null,
    resumeCue: lessonId ? line('resume', language) : null, resumeSlideIndex: slideIndex ?? null,
  }
}

// ── Quiz grading loop ─────────────────────────────────────────────────────────
// Pick difficulty from the student's record on this chapter: struggling → easier,
// strong → harder. Falls back to the requested level when there's no history.
function pickQuizLevel(stat, requested = 'intermediate') {
  if (!stat || (stat.quizTotal === 0 && stat.mistakes === 0)) return requested
  if (stat.mistakes >= 2 || (stat.accuracy != null && stat.accuracy < 0.5)) return 'beginner'
  if (stat.accuracy != null && stat.accuracy >= 0.8 && stat.quizTotal >= 2) return 'advanced'
  return requested === 'advanced' ? 'advanced' : 'intermediate'
}

async function startQuiz({ userId, subject, retrieval, level, language, lessonId, slideIndex }) {
  const contexts = retrieval.grounded ? retrieval.chunks : []
  const chapter = (contexts[0] && contexts[0].metadata && contexts[0].metadata.chapter) || null

  let quizLevel = level
  if (userId && subject && chapter) {
    const stat = await memory.getChapterStat(userId, canonicalSubject(subject), chapter).catch(() => null)
    quizLevel = pickQuizLevel(stat, level)
  }

  const concept = retrieval.concept || null
  let quiz
  if (config.ai.mockMode) quiz = { question: `Quick question on ${subject}: state one key idea you remember.`, answer: '(any reasonable key idea)' }
  else quiz = await providers.getAIProvider().generateQuiz({ subject, chapter, contexts, level: quizLevel, language })
  const guarded = applyGuard(quiz.question, { language })
  return {
    intent: 'quiz_request', language, level, quizLevel, mode: 'quiz',
    grounded: retrieval.grounded, source: retrieval.grounded ? 'curriculum' : 'model_knowledge',
    confidence: retrieval.topSimilarity, confidenceTier: retrieval.confidenceTier,
    concept: concept ? { name: concept.name, chapter: concept.chapter } : null,
    sources: buildSources(contexts),
    answer: guarded.text, guard: guarded.flags,
    expecting: 'quiz_answer',
    pending: { kind: 'quiz', question: quiz.question, answer: quiz.answer, subject: canonicalSubject(subject), chapter, language, level: quizLevel, conceptId: concept ? concept.id : null },
    resumeCue: null, resumeSlideIndex: slideIndex ?? null,
  }
}

async function handleQuizAnswer({ userId, studentAnswer, pending, lessonId, slideIndex }) {
  const language = pending.language || 'en'
  let verdict = 'partial'
  let feedback = ''
  if (config.ai.mockMode) { verdict = /correct|right|yes/i.test(studentAnswer) ? 'correct' : 'partial'; feedback = 'Noted.' }
  else {
    // Gentle memory: if this concept has tripped them up before, grade in an
    // extra-warm tone and acknowledge progress when they're close (number-free).
    let studentMemory = null
    if (userId && pending.conceptId) {
      const cm = await conceptMemory({ userId, concept: { id: pending.conceptId, name: pending.chapter || pending.conceptName } }).catch(() => null)
      if (cm && (cm.strugglingBefore || cm.faded)) {
        const area = pending.chapter || pending.conceptName || 'this idea'
        studentMemory = `This student has found ${area} hard before, so be extra warm. If their answer is close, gently acknowledge the progress (e.g. "similar to a small slip earlier, but you're much closer now"). Never discourage.`
      }
    }
    const g = await providers.getAIProvider().gradeAnswer({ question: pending.question, expectedAnswer: pending.answer, studentAnswer, language, studentMemory })
    verdict = g.verdict; feedback = g.feedback
  }
  if (userId && pending.subject) {
    memory.recordEvent({
      userId, type: 'quiz', subject: canonicalSubject(pending.subject), chapter: pending.chapter || '',
      detail: { correct: verdict === 'correct', verdict, question: pending.question },
    }).catch(() => {})
  }
  // Learning loop: quiz result updates concept mastery.
  if (userId && pending.conceptId) {
    mastery.updateMastery({ userId, conceptId: pending.conceptId, signal: verdict === 'correct' ? 'quiz_correct' : 'quiz_wrong' }).catch(() => {})
  }
  const reveal = verdict === 'correct' ? '' : `\nCorrect answer: ${pending.answer}`
  const guarded = applyGuard(`${feedback}${reveal}`, { language })
  return {
    intent: 'quiz_answer', language, mode: 'quiz_grading', verdict,
    grounded: true, source: 'curriculum', confidence: 0, sources: [],
    answer: guarded.text, guard: guarded.flags, expecting: null, pending: null,
    resumeCue: lessonId ? line('resume', language) : null, resumeSlideIndex: slideIndex ?? null,
  }
}

// ── Understanding loop + adaptive re-explanation ──────────────────────────────
function understoodReply(pending, { userId, lessonId, slideIndex }) {
  const language = pending.language || 'en'
  // Learning loop: understanding it lifts concept mastery.
  if (userId && pending.conceptId) {
    mastery.updateMastery({ userId, conceptId: pending.conceptId, signal: 'understood' }).catch(() => {})
  }
  return {
    intent: 'understanding_ok', language, mode: 'understanding',
    grounded: false, source: 'none', confidence: 0, sources: [],
    answer: line('understood', language), expecting: null, pending: null,
    resumeCue: lessonId ? line('resume', language) : null, resumeSlideIndex: slideIndex ?? null,
  }
}

// Re-explains the SAME thing in a new way. It keeps the lesson on screen, the chat
// so far and the class (it used to send lesson: null, history: [] and no grade, so
// "samajh nahi aaya" drifted to a different topic).
async function reExplain({ userId, pending, level, lessonId, slideIndex, history = [], gradeLevel = null, subject = null }) {
  const language = langOf(pending.language)
  const attempts = (pending.attempts || 0) + 1
  // Learning loop: the first "I didn't get it" lowers concept mastery (once).
  if (userId && pending.conceptId && attempts === 1) {
    mastery.updateMastery({ userId, conceptId: pending.conceptId, signal: 'not_understood' }).catch(() => {})
  }
  if (attempts > STRATEGY_ORDER.length) {
    return {
      intent: 'understanding', language, mode: 'understanding',
      grounded: false, source: 'none', confidence: 0, sources: [],
      answer: line('giveUp', language), expecting: null, pending: null,
      resumeCue: lessonId ? line('resume', language) : null, resumeSlideIndex: slideIndex ?? null,
    }
  }
  const strategy = STRATEGY_ORDER[attempts - 1]
  const prep = await prepareTurn({ userId, question: pending.topic, subject: subject || pending.subject, gradeLevel, lessonId, slideIndex })
  const { retrieval, lesson, lessonContext } = prep
  const contexts = retrieval.grounded ? retrieval.chunks : []
  // Re-explanation remembers the student too — same signals as the normal flow, so
  // a stuck student hears "this was tricky last time too, let's try another way",
  // and a since-improved student hears encouragement. Never exposes raw scores.
  const concept = pending.conceptId ? { id: pending.conceptId, name: pending.conceptName, chapter: pending.chapter } : null
  const cm = await conceptMemory({ userId, concept })
  const memoryCues = await gatherMemoryCues({ userId, subject: pending.subject, currentConceptName: pending.conceptName }).catch(() => [])
  const studentContext = buildStudentContext(concept, cm, retrieval, memoryCues)
  let raw
  if (config.ai.mockMode) raw = `Let me try another way (${strategy}). ${pending.topic}. Clear now?`
  else raw = await providers.getAIProvider().generateTeacherResponse({
    intent: 'concept_explanation', language, contexts, lesson, history: (Array.isArray(history) ? history : []).slice(-8),
    question: pending.topic, slideIndex, level, strategy, studentContext, gradeLevel: prep.gradeLevel, lessonContext,
  })
  const guarded = applyGuard(raw, { language })
  return {
    intent: 'concept_explanation', language, level, mode: 're_explain', strategy,
    grounded: retrieval.grounded, source: retrieval.grounded ? 'curriculum' : 'model_knowledge',
    confidence: retrieval.topSimilarity, sources: buildSources(contexts),
    answer: guarded.text, guard: guarded.flags,
    expecting: 'understanding', pending: { ...pending, attempts, strategy },
    resumeCue: null, resumeSlideIndex: slideIndex ?? null,
  }
}

// What the teacher REMEMBERS about this student on the resolved concept. Drives
// BOTH the explanation depth (level) and the natural "I remember you struggled
// with X" references in the reply. Returns null when there's no concept or no
// evidence yet (the teacher then just teaches normally). One indexed read.
async function conceptMemory({ userId, concept }) {
  if (!userId || !concept || !concept.id) return null
  const sc = await mastery.getStudentConcept(userId, concept.id).catch(() => null)
  if (!sc || sc.evidenceCount < 1) return null
  const masteryPct = Math.round((sc.mastery || 0) * 100)
  const level = sc.mastery < 0.4 ? 'beginner' : sc.mastery >= 0.75 ? 'advanced' : 'intermediate'
  const status = sc.mastery < 0.4 ? 'weak' : sc.mastery < 0.75 ? 'developing' : 'strong'
  const strugglingBefore = sc.recentFails > 0 || sc.mastery < 0.4
  // Forgetting curve: has this concept faded since last practice? (lifecycle reuse)
  const lc = lifecycle.deriveLifecycle({ mastery: sc.mastery, confidence: sc.confidence, evidenceCount: sc.evidenceCount, streak: sc.streak, lastSeen: sc.lastSeen })
  const faded = lc.state === 'Needs Revision' || lc.state === 'Forgotten'
  return { level, masteryPct, status, strugglingBefore, lifecycleState: lc.state, daysSince: lc.daysSince, faded, gap: lifecycle.humanGap(lc.daysSince) }
}

const CAT_LABEL = { reasoning: 'reasoning', application: 'application', understanding: 'understanding', fluency: 'fluency' }
const norm = (s) => String(s || '').trim().toLowerCase()

// Gather up to TWO number-free, natural-language memory cues the teacher may weave
// in — drawn from the EXISTING engines (BrainGym skill signals, the revision /
// forgetting calendar, weak concepts, the mistake book). Never exposes raw scores;
// deps are injectable for testing. Prioritised: revision-due → skill trend →
// weak concept → recent mistake. Excludes whatever concept is being taught now.
async function gatherMemoryCues({ userId, subject, currentConceptName }, over = {}) {
  if (!userId) return []
  const M = over.mastery || mastery
  const TB = over.teacherBridge || teacherBridge
  const MB = over.mistakeBook || mistakeBook
  const database = over.db || db
  const subj = subject ? canonicalSubject(subject) : undefined
  const cur = norm(currentConceptName)

  const [skills, revisionC, weak, mistakes] = await Promise.all([
    TB.getBrainGymSkillSummary(database, userId).catch(() => ({ weakCategories: [], strongCategories: [] })),
    M.pickRevisionConcept(userId, { subject: subj }).catch(() => null),
    M.getWeakConcepts(userId, { subject: subj, limit: 3 }).catch(() => []),
    MB.getUnresolved(userId, { subject: subj, limit: 3 }).catch(() => []),
  ])

  const cues = []
  // 1) A concept whose retention has decayed → spaced revision nudge.
  if (revisionC && revisionC.concept && norm(revisionC.concept) !== cur) {
    const gap = revisionC.daysSincePractice != null ? lifecycle.humanGap(revisionC.daysSincePractice) : 'a while'
    cues.push(`It has been ${gap} since this student revised ${revisionC.concept}; you may gently suggest revising it soon.`)
  }
  // 2) BrainGym skill trend (encouragement / gentle flag) — number-free.
  if (skills.strongCategories && skills.strongCategories[0]) {
    cues.push(`This student's ${CAT_LABEL[skills.strongCategories[0]] || skills.strongCategories[0]} has been improving lately — you may acknowledge it warmly.`)
  } else if (skills.weakCategories && skills.weakCategories[0]) {
    cues.push(`This student has been finding ${CAT_LABEL[skills.weakCategories[0]] || skills.weakCategories[0]} questions hard lately.`)
  }
  // 3) A different weak concept they found tricky.
  const otherWeak = (weak || []).map((w) => w.concept).find((c) => c && norm(c) !== cur)
  if (otherWeak) cues.push(`Earlier this student found ${otherWeak} a bit tricky.`)
  // 4) A recent unresolved mistake (when it adds something new).
  const mk = (mistakes || []).map((m) => m.concept || m.chapter || m.category).find((c) => c && norm(c) !== cur)
  if (mk) cues.push(`Recently this student got a question on ${mk} wrong — worth revisiting if it fits.`)

  return cues.slice(0, 2)
}

// Shape the memory + retrieval into the studentContext the teaching prompt uses.
// Built whenever we have mastery memory, prerequisites, OR cross-topic memory cues —
// so personalization fires even on a brand-new topic (where it matters most).
function buildStudentContext(concept, cm, retrieval, memoryCues = []) {
  const prereqs = (retrieval && retrieval.prereqConcepts) || []
  if (!cm && !prereqs.length && !memoryCues.length) return null
  return {
    conceptName: concept ? concept.name : null,
    chapter: concept ? concept.chapter : null,
    masteryPct: cm ? cm.masteryPct : null,
    status: cm ? cm.status : null,
    strugglingBefore: cm ? cm.strugglingBefore : false,
    lifecycleState: cm ? cm.lifecycleState : null,
    faded: cm ? cm.faded : false,
    gap: cm ? cm.gap : null,
    prereqs,
    memoryCues,
  }
}

// ── Main entry (non-streaming) ────────────────────────────────────────────────
async function ask(params) {
  const { userId, text, lessonId, slideIndex, history = [], pending = null } = params
  const pinnedLevel = params.level // only honour an explicit client level; else adapt
  const mode = params.mode || null // optional teaching register (the "how"); null = default
  const question = String(text || '').trim()
  if (!question) {
    return { intent: 'unclear', language: 'en', mode: 'canned', grounded: false, source: 'none', confidence: 0, sources: [], answer: line('unclear', 'en'), expecting: null, pending: null, resumeCue: null }
  }

  // Continuation turns first (carry state via `pending`).
  // A topic that was deferred earlier: if the student now says go ahead, teach the
  // thing they originally asked for instead of treating "ok" as a greeting. If they
  // say anything else, the deferral is dropped and their new message is handled
  // normally — the queue must never trap them.
  if (pending && pending.kind === 'deferred_topic') {
    if (/^(ok(ay)?|yes|yeah|haan|ha|sure|go on|carry on|continue|ab batao|theek hai|thik hai|done|finished|ho gaya)\b/i.test(question)) {
      const dl = deferredNowLine(pending.askedSubject, pending.language || 'en')
      const taught = await ask({
        ...params,
        text: pending.question,
        subject: pending.askedSubject,
        pending: null,
      })
      return { ...taught, answer: `${dl}\n\n${taught.answer}`, resumedFrom: 'deferred_topic' }
    }
    // fall through: a different question wins over the queued one.
  }
  if (pending && pending.kind === 'quiz') {
    return handleQuizAnswer({ userId, studentAnswer: question, pending, lessonId, slideIndex })
  }
  if (pending && pending.kind === 'understanding') {
    const u = classifyUnderstanding(question)
    if (u === 'understood') return understoodReply(pending, { userId, lessonId, slideIndex })
    if (u === 'not_understood') return reExplain({ userId, pending, level: pinnedLevel || 'intermediate', lessonId, slideIndex, history, gradeLevel: params.gradeLevel, subject: params.subject })
    // 'other' → a new question; fall through and drop the understanding loop.
  }

  let { subject, gradeLevel } = params
  const prep = await prepareTurn({ userId, question, subject, gradeLevel, lessonId, slideIndex })
  subject = prep.subject; gradeLevel = prep.gradeLevel
  const { lesson, intentRes, retrieval, lessonContext } = prep
  const { language, via } = intentRes
  // A bare follow-up ("why?", "aur?") right after an answer is a doubt ABOUT that
  // answer: with chat history the model can resolve it, so teach it instead of the
  // "I didn't catch that" line. Without history it stays unclear.
  const intent = intentRes.intent === 'unclear' && Array.isArray(history) && history.length ? 'doubt' : intentRes.intent

  // Remember the language the student uses (rolling) so we can address them in it.
  if (userId) memory.recordLanguage(userId, intentRes.detectedLanguage || language).catch(() => {})

  // A "hi" / "thanks" deserves a warm human reply, not a dismissal — handle it
  // before any retrieval / mastery work.
  if (intent === 'greeting') return greetingReply({ userId, language, lessonId, slideIndex, subject })

  // The student has asked to stop. Answer before any retrieval or mastery work —
  // none of it is wanted — and carry `action: 'end_lesson'` so the client can close
  // the player rather than leaving them sitting in a lesson they just left.
  // No resumeCue: every other early return offers one, and "let's continue" is the
  // one thing this reply must not say.
  if (intent === 'stop_lesson') {
    return {
      intent: 'stop_lesson', language, intentVia: via, mode: 'canned',
      grounded: false, source: 'none', confidence: 0.9, sources: [],
      answer: line('stop_lesson', language),
      expecting: null, pending: null, resumeCue: null, resumeSlideIndex: null,
      action: 'end_lesson',
    }
  }

  // Mid-lesson, and the student has named a DIFFERENT subject: hold the request
  // rather than abandoning the topic in progress. Only on the teaching intents —
  // a quiz request or a greeting that happens to mention "physics" is not a
  // switch — and only when a lesson is actually running, since outside one there
  // is nothing to finish first.
  const askedSubject = namedSubject(question)
  const lessonSubject = canonicalSubject(lesson && lesson.subject) || canonicalSubject(subject)
  if (
    lessonId && lesson && askedSubject && lessonSubject
    && askedSubject.toLowerCase() !== String(lessonSubject).toLowerCase()
    && (intent === 'concept_explanation' || intent === 'doubt' || intent === 'formula' || intent === 'example_request')
  ) {
    return {
      intent: 'defer_topic', language, intentVia: via, mode: 'canned',
      grounded: false, source: 'none', confidence: 0.9, sources: [],
      answer: deferLine(lessonSubject, askedSubject, language),
      expecting: null,
      // Remembered, so it can be taught when this topic ends — the promise in the
      // reply is only honest if the request actually survives the turn.
      pending: { kind: 'deferred_topic', question, askedSubject, language },
      resumeCue: line('resume', language), resumeSlideIndex: slideIndex ?? null,
    }
  }

  // The teacher remembers this student on this concept — drives explanation depth
  // AND the natural "I remember you struggled here" reference in the reply.
  // conceptMemory + memoryCues are independent reads — overlap them. gatherMemoryCues is
  // only needed on the teaching path (the early returns below never used it), so it stays
  // gated on intent: no new queries for off_topic/unclear/quiz_request, just parallel
  // reads for the common teaching turn.
  const isTeaching = intent !== 'off_topic' && intent !== 'unclear' && intent !== 'quiz_request'
  const [cm, memoryCues] = await Promise.all([
    conceptMemory({ userId, concept: retrieval.concept }),
    isTeaching ? gatherMemoryCues({ userId, subject, currentConceptName: retrieval.concept ? retrieval.concept.name : null }).catch(() => []) : Promise.resolve([]),
  ])
  const level = pinnedLevel || (cm && cm.level) || 'intermediate'

  if (intent === 'off_topic' || intent === 'unclear') return cannedReply(intent, language, { lessonId, slideIndex, via })
  if (intent === 'quiz_request') return startQuiz({ userId, subject, retrieval, level, language, lessonId, slideIndex })

  // Personalised teaching — number-free memory cues (BrainGym signals, revision
  // calendar, weak concepts, mistake book) folded into the student context.
  const studentContext = buildStudentContext(retrieval.concept, cm, retrieval, memoryCues)

  const contexts = retrieval.grounded ? retrieval.chunks : []
  const trimmedHistory = Array.isArray(history) ? history.slice(-8) : []
  let rawAnswer
  if (config.ai.mockMode) {
    rawAnswer = contexts.length
      ? `Here is the key idea. ${String(contexts[0].content).split('\n').slice(1).join(' ').slice(0, 160)} Clear?`
      : "This isn't in your material yet. Ask me about your topic and I'll explain it. Clear?"
  } else {
    rawAnswer = await providers.getAIProvider().generateTeacherResponse({ intent, language, contexts, lesson, history: trimmedHistory, question, slideIndex, level, mode, studentContext, gradeLevel, lessonContext })
  }
  const guarded = applyGuard(rawAnswer, { language })
  logEngagement({ userId, subject, intent, contexts })
  // Learning loop: engaging a concept is a (soft) signal on its mastery.
  if (userId && retrieval.concept && ENGAGE_INTENTS.has(intent)) {
    mastery.updateMastery({ userId, conceptId: retrieval.concept.id, signal: 'doubt' }).catch(() => {})
  }
  return teachingResponse({ intent, language, level, via, retrieval, contexts, guarded, lessonId, slideIndex, question, subject })
}

// ── Streaming entry — streams the teaching answer token-by-token ──────────────
async function askStream(params, { onMeta, onDelta, onBoard } = {}) {
  const { userId, text, lessonId, slideIndex, history = [], pending = null } = params
  const pinnedLevel = params.level
  // Opt-in drawing. Only an app that sent `board: true` gets the BOARD prompt block and
  // `board` events; everyone else's stream is byte-for-byte what it was.
  const board = params.board === true
  const mode = params.mode || null // optional teaching register (the "how"); null = default
  const question = String(text || '').trim()
  const emit = (res) => { if (onMeta) onMeta({ intent: res.intent, mode: res.mode, grounded: res.grounded }); if (onDelta) onDelta(res.answer); return res }

  // Non-streamable branches (empty, continuation) → produce via ask(), emit once.
  // `deferred_topic` is here too: resuming it re-enters ask() to teach the held
  // question, and that nested call is not something this function can stream.
  if (!question || (pending && (pending.kind === 'quiz' || pending.kind === 'understanding' || pending.kind === 'deferred_topic'))) {
    return emit(await ask(params))
  }

  let { subject, gradeLevel } = params
  const prep = await prepareTurn({ userId, question, subject, gradeLevel, lessonId, slideIndex })
  subject = prep.subject; gradeLevel = prep.gradeLevel
  const { lesson, intentRes, retrieval, lessonContext } = prep
  const { language, via } = intentRes
  // A bare follow-up ("why?", "aur?") right after an answer is a doubt ABOUT that
  // answer: with chat history the model can resolve it, so teach it instead of the
  // "I didn't catch that" line. Without history it stays unclear.
  const intent = intentRes.intent === 'unclear' && Array.isArray(history) && history.length ? 'doubt' : intentRes.intent

  // Remember the language the student uses (rolling).
  if (userId) memory.recordLanguage(userId, intentRes.detectedLanguage || language).catch(() => {})

  // Greetings get a warm human reply before any retrieval / mastery work.
  if (intent === 'greeting') return emit(await greetingReply({ userId, language, lessonId, slideIndex, subject }))

  // Wanting to stop, and switching subject mid-lesson. Both are canned replies with
  // nothing to stream, and both MUST be repeated here: askStream is a parallel
  // implementation of ask() with its own early returns, so a branch added only to
  // ask() would work on the non-streaming path and silently do nothing on this one.
  if (intent === 'stop_lesson') {
    return emit({
      intent: 'stop_lesson', language, intentVia: via, mode: 'canned',
      grounded: false, source: 'none', confidence: 0.9, sources: [],
      answer: line('stop_lesson', language),
      expecting: null, pending: null, resumeCue: null, resumeSlideIndex: null,
      action: 'end_lesson',
    })
  }
  {
    const askedSubject = namedSubject(question)
    const lessonSubject = canonicalSubject(lesson && lesson.subject) || canonicalSubject(subject)
    if (
      lessonId && lesson && askedSubject && lessonSubject
      && askedSubject.toLowerCase() !== String(lessonSubject).toLowerCase()
      && (intent === 'concept_explanation' || intent === 'doubt' || intent === 'formula' || intent === 'example_request')
    ) {
      return emit({
        intent: 'defer_topic', language, intentVia: via, mode: 'canned',
        grounded: false, source: 'none', confidence: 0.9, sources: [],
        answer: deferLine(lessonSubject, askedSubject, language),
        expecting: null,
        pending: { kind: 'deferred_topic', question, askedSubject, language },
        resumeCue: line('resume', language), resumeSlideIndex: slideIndex ?? null,
      })
    }
  }

  // The teacher remembers this student (see ask()).
  // conceptMemory + memoryCues are independent reads — overlap them (see ask()).
  // gatherMemoryCues stays gated on the teaching path, so the early returns below issue
  // no new queries; the common teaching turn runs the two reads in parallel.
  const isTeaching = intent !== 'off_topic' && intent !== 'unclear' && intent !== 'quiz_request'
  const [cm, memoryCues] = await Promise.all([
    conceptMemory({ userId, concept: retrieval.concept }),
    isTeaching ? gatherMemoryCues({ userId, subject, currentConceptName: retrieval.concept ? retrieval.concept.name : null }).catch(() => []) : Promise.resolve([]),
  ])
  const level = pinnedLevel || (cm && cm.level) || 'intermediate'

  if (intent === 'off_topic' || intent === 'unclear') return emit(cannedReply(intent, language, { lessonId, slideIndex, via }))
  if (intent === 'quiz_request') return emit(await startQuiz({ userId, subject, retrieval, level, language, lessonId, slideIndex }))

  // Personalised teaching — number-free memory cues from the existing engines.
  const studentContext = buildStudentContext(retrieval.concept, cm, retrieval, memoryCues)

  const contexts = retrieval.grounded ? retrieval.chunks : []
  if (onMeta) onMeta({ intent, language, grounded: retrieval.grounded, source: retrieval.grounded ? 'curriculum' : 'model_knowledge', confidence: retrieval.topSimilarity, sources: buildSources(contexts) })

  let raw
  if (config.ai.mockMode) {
    raw = contexts.length ? `Here is the key idea. Clear?` : "This isn't in your material yet. Clear?"
    if (onDelta) onDelta(raw)
    if (board && onBoard) for (const el of MOCK_BOARD_SAMPLE) onBoard(el)
  } else {
    // With a board, the model's text carries [[board:{...}]] markers. The parser hands
    // onDelta clean sentences and onBoard validated elements, and its `text` is what the
    // guard, the `done` payload and therefore the chat history see — never a marker.
    //
    // Spoken text goes through a gate that holds the unfinished tail until the stream
    // ends; on a max_tokens cut that tail is dropped, so the student never HEARS a
    // half word. The wire format is unchanged — the deltas are only re-chunked.
    const spoken = createSpokenGate((t) => { if (onDelta) onDelta(t) })
    const parser = board
      ? createBoardStreamParser({ onText: (t) => spoken.push(t), onElement: (el) => { if (onBoard) onBoard(el) } })
      : null
    const sink = parser ? (t) => parser.push(t) : (t) => spoken.push(t)
    const streamMeta = {}
    raw = await providers.getAIProvider().streamTeacherResponse(
      { intent, language, contexts, lesson, history: history.slice(-8), question, slideIndex, level, mode, studentContext, gradeLevel, board, lessonContext },
      sink,
      streamMeta
    )
    const wasCut = streamMeta.stopReason === 'max_tokens'
    if (parser) parser.end()
    spoken.end(wasCut)
    // The parser's text (built from the streamed pieces) replaces the provider's return
    // value, so a reply cut by max_tokens is trimmed here as well: what is shown and
    // saved ends at a full sentence, matching what was spoken.
    if (parser) raw = wasCut ? trimToLastSentence(parser.text) : parser.text
  }
  const guarded = applyGuard(raw, { language })
  logEngagement({ userId, subject, intent, contexts })
  return teachingResponse({ intent, language, level, via, retrieval, contexts, guarded, lessonId, slideIndex, question, subject })
}

// ── Weak-topic revision mode ──────────────────────────────────────────────────
// Picks the weakest chapter (via the planner), gives a short recap, then opens a
// quiz on it — so revision immediately feeds the quiz-grading + memory loops.
async function startRevision({ userId, subject }) {
  const plan = await planner.recommendNext(userId, subject)
  const focusSubject = plan.subject || (subject ? canonicalSubject(subject) : null)
  const focusChapter = plan.chapter || null
  const focusConcept = plan.concept || null // present when the planner is mastery-driven
  const language = 'en'
  const level = 'intermediate'

  // Target the specific weak concept when the planner found one, else the chapter.
  const query = `${focusConcept || focusChapter || focusSubject || ''} key concepts to revise`.trim()
  const retrieval = await retriever.retrieve({ query, subject: focusSubject, minSimilarity: GROUND_FLOOR })
    .catch(() => ({ chunks: [], grounded: false, topSimilarity: 0 }))
  const contexts = retrieval.grounded ? retrieval.chunks : []

  let recap
  let quiz
  if (config.ai.mockMode) {
    recap = `Quick revision of ${focusChapter || focusSubject}. Remember the key ideas.`
    quiz = { question: `What is one key point of ${focusChapter || focusSubject}?`, answer: '(any key point)' }
  } else {
    recap = await providers.getAIProvider().generateTeacherResponse({
      intent: 'revision', language, contexts, lesson: null, history: [],
      question: `Revise ${focusChapter || focusSubject} — only the key points`, level,
    })
    quiz = await providers.getAIProvider().generateQuiz({ subject: focusSubject, chapter: focusChapter, contexts, level, language })
  }
  const gRecap = applyGuard(recap, { language })
  const gQuiz = applyGuard(quiz.question, { language })

  return {
    mode: 'revision', intent: 'revision', language, level,
    focus: { action: plan.action, subject: focusSubject, chapter: focusChapter, concept: focusConcept, masteryPct: plan.masteryPct ?? null, reason: plan.reason },
    weakChapters: plan.weakChapters,
    weakConcepts: plan.weakConcepts || [],
    grounded: retrieval.grounded, source: retrieval.grounded ? 'curriculum' : 'model_knowledge',
    confidence: retrieval.topSimilarity, sources: buildSources(contexts),
    recap: gRecap.text,
    answer: `${gRecap.text}\n\nQuick check — ${gQuiz.text}`,
    expecting: 'quiz_answer',
    pending: { kind: 'quiz', question: quiz.question, answer: quiz.answer, subject: focusSubject, chapter: focusChapter, language, level },
  }
}

module.exports = { ask, askStream, startRevision, classifyUnderstanding, gatherMemoryCues, buildStudentContext, conceptMemory, GROUND_FLOOR }
// Internals exposed for unit tests only.
module.exports._test = { prepareTurn }
