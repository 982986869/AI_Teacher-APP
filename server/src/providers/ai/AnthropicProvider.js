'use strict'

const Anthropic = require('@anthropic-ai/sdk')
const AIProvider = require('./AIProvider')
const { config } = require('../../config/env')
const { AppError } = require('../../middleware/errorHandler')
const aiUsage = require('../../services/aiUsage.service')
const {
  buildLessonSystemPrompt,
  buildLessonUserPrompt,
  buildSourceBlock,
} = require('../../prompts/lessonGeneration.prompt')
const {
  buildDoubtSystemPrompt,
  buildDoubtMessages,
} = require('../../prompts/doubtResolution.prompt')
const {
  INTENTS,
  buildIntentSystemPrompt,
  buildIntentMessages,
} = require('../../prompts/intentClassify.prompt')
const {
  buildTeacherSystemPrompt,
  buildTeacherMessages,
} = require('../../prompts/teacherResponse.prompt')
const {
  buildQuizSystemPrompt,
  buildGradeSystemPrompt,
  buildGradeMessages,
} = require('../../prompts/quizGrading.prompt')
const {
  buildKnowledgeSystemPrompt,
  buildStructuredKnowledgeSystemPrompt,
  buildExtendedKnowledgeSystemPrompt,
  buildSolvePhotoSystemPrompt,
  buildKnowledgeMessages,
} = require('../../prompts/knowledgeAnswer.prompt')
const { normalizeAnimation } = require('../../utils/slideAnimation')
const { normalizeDiagramSpec } = require('../../services/diagrams/spec')
const { trimToLastSentence } = require('../../utils/responseGuard')

const VISUAL_TYPES = ['DIAGRAM', 'CHART', 'EXAMPLE', 'ANALOGY', 'FORMULA', 'NONE']

// Generous ceiling for a 5–7 slide lesson; well under the ~16K non-streaming
// timeout threshold, so a plain create() call is safe.
const LESSON_MAX_TOKENS = 8000
// When adaptive thinking is on, the budget must cover BOTH the thinking tokens and
// the lesson JSON, so it needs real headroom. A budget this large would risk an
// HTTP timeout on a plain create(), so the thinking path streams and collects the
// final message (see _createLessonMessage).
const LESSON_MAX_TOKENS_THINKING = 32000

// Report live lesson-build milestones from a MessageStream: a thinking block opening,
// and each new slide as its "slideNumber" key is written into the JSON. Only
// observes — the caller still awaits stream.finalMessage(). A throwing reporter must
// not break generation, so every call is guarded.
const SLIDE_KEY = '"slideNumber"'
function watchLessonStream(stream, onProgress, onPartial) {
  if (typeof onPartial === 'function') {
    const feed = partialLessonReader((json) => { try { onPartial(json) } catch (_) { /* best-effort */ } })
    stream.on('text', feed)
  }
  if (typeof onProgress !== 'function') return
  const report = (event, data) => { try { onProgress(event, data) } catch (_) { /* best-effort */ } }
  let slides = 0
  let tail = '' // last few chars of the previous delta, so a key split across deltas still counts
  stream.on('streamEvent', (ev) => {
    if (ev && ev.type === 'content_block_start' && ev.content_block && ev.content_block.type === 'thinking') report('thinking')
  })
  stream.on('text', (delta) => {
    const chunk = tail + delta
    let i = chunk.indexOf(SLIDE_KEY)
    let found = 0
    while (i !== -1) { found += 1; i = chunk.indexOf(SLIDE_KEY, i + SLIDE_KEY.length) }
    // Keep a tail shorter than the key, so a match is never counted twice.
    tail = chunk.slice(-(SLIDE_KEY.length - 1))
    if (found) { slides += found; report('slide', { n: slides }) }
  })
}

// STU-032: hands back the lesson so far, as valid JSON, each time one more slide is
// completely written — so the app can start teaching slide 1 while the rest streams.
// A '}' that returns to depth 2 ({ "slides": [ … ) can only be the end of a slide.
function partialLessonReader(onSlide) {
  let text = ''
  let depth = 0
  let inString = false
  let escaped = false
  return (delta) => {
    for (const ch of delta) {
      if (!depth && ch !== '{') continue // code fence / preamble before the JSON
      text += ch
      if (inString) {
        if (escaped) escaped = false
        else if (ch === '\\') escaped = true
        else if (ch === '"') inString = false
      } else if (ch === '"') inString = true
      else if (ch === '{' || ch === '[') depth += 1
      else if (ch === '}' || ch === ']') {
        depth -= 1
        if (ch === '}' && depth === 2) onSlide(`${text}]}`)
      }
    }
  }
}
const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max']
const DOUBT_MAX_TOKENS = 1024
const INTENT_MAX_TOKENS = 60
// Teacher replies are about 5 short lines, up to 8 for a worked numerical. 450 cut
// worked steps; the prompt, not this ceiling, keeps answers short.
const TEACHER_MAX_TOKENS = 700
// With a board, up to 6 [[board:]] markers (~30 tokens each) share the budget with the
// spoken lines; without the headroom the last sentence gets cut off mid-word.
const TEACHER_MAX_TOKENS_BOARD = 900
// A grounded knowledge answer is capped at ~180 words (plain) or a small JSON lesson.
const KNOWLEDGE_MAX_TOKENS = 900
// Transcribing an uploaded page (PDF/photo) can be dense — allow room for a full page.
const EXTRACT_MAX_TOKENS = 8000

// Image mime types Claude vision accepts. PDFs use the `document` content block.
const VISION_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif']

// Every reply's token counts go to the student's AI budget (aiUsage.recordUsage
// knows which student from the request context; outside one it does nothing).
// Wrapping the one client means no call site can forget to report.
function meterUsage(client) {
  const { create, stream } = client.messages
  client.messages.create = function (params, opts) {
    const p = create.call(this, params, opts)
    // Leave the SDK's own promise to the caller; watch a copy.
    Promise.resolve(p).then(
      (msg) => { if (msg && msg.usage) aiUsage.recordUsage(msg.model || params.model, msg.usage) },
      () => {},
    )
    return p
  }
  client.messages.stream = function (params, opts) {
    const s = stream.call(this, params, opts)
    s.on('finalMessage', (msg) => { if (msg && msg.usage) aiUsage.recordUsage(msg.model || params.model, msg.usage) })
    return s
  }
  return client
}

class AnthropicProvider extends AIProvider {
  constructor() {
    super()
    // Client is created lazily so the server starts without ANTHROPIC_API_KEY set.
    this._client = null
    this.lessonModel = config.ai.lessonModel
    this.doubtModel = config.ai.doubtModel
    // Two different jobs, so two different keys — they used to share
    // AI_KNOWLEDGE_MODEL and pulled it in opposite directions.
    //
    // Cheap, fast model for small deterministic sub-tasks (intent classification,
    // quiz drafting, answer grading) — these do NOT need the tutoring model's depth,
    // so routing them to Haiku cuts latency + cost with no quality loss. answerDoubt
    // runs while the student is waiting mid-lesson, so latency matters most here.
    this.cheapModel = config.ai.cheapModel || config.ai.doubtModel
    // The RAG/knowledge answer + document extraction model. This one wants the
    // OPPOSITE of cheap: extractDocumentText has to hold a whole uploaded PDF, and
    // the answer functions must stay grounded in the retrieved material. Pick a
    // model with a large context window — a 200K one silently truncates a big PDF
    // and the answers are then built from half the material, with no error raised.
    // Falls back to the lesson model (higher quality) if AI_KNOWLEDGE_MODEL is unset.
    this.knowledgeModel = config.ai.knowledgeModel || config.ai.lessonModel
    // Deeper reasoning for lesson planning (adaptive thinking + effort). Off-switch
    // and effort are env-driven; an unsupported model is handled at call time.
    this.lessonThinking = config.ai.lessonThinking === 'adaptive'
    this.lessonEffort = EFFORT_LEVELS.includes(config.ai.lessonEffort) ? config.ai.lessonEffort : 'high'
  }

  _getClient() {
    if (!this._client) {
      if (!config.ai.anthropicApiKey) {
        throw new AppError(
          'ANTHROPIC_API_KEY is not configured. Add it to server/.env to enable AI features.',
          503
        )
      }
      if (!this.lessonModel || !this.doubtModel) {
        throw new AppError(
          'AI_LESSON_MODEL and AI_DOUBT_MODEL must be set in server/.env to enable AI features.',
          503
        )
      }
      this._client = meterUsage(new Anthropic({ apiKey: config.ai.anthropicApiKey }))
    }
    return this._client
  }

  // `source` (optional) is a textbook scope from books.service.loadSource: its text goes
  // in as its own prompt-cached block ahead of the per-student instructions.
  // `onProgress(event, data)` (optional) receives live milestones while the model
  // streams — see services/lessonBuildProgress.js. It must never throw into here.
  async generateLesson(topic, subject, gradeLevel, profile = {}, source = null, { onProgress } = {}) {
    const client = this._getClient()
    const { system, messages } = buildLessonRequestParts({
      systemText: buildLessonSystemPrompt(),
      sourceBlock: source ? buildSourceBlock(source) : null,
      userText: buildLessonUserPrompt(topic, subject, gradeLevel, profile, source),
    })

    const figures = source && source.figures
    // Slides already handed to the student must all come from ONE attempt: a retry
    // writes a different lesson, so once an attempt has shown a slide, later ones are
    // silent and only their finished lesson is returned.
    let shownBy = null
    const onPartial = onProgress && ((stream, json) => {
      if (shownBy && shownBy !== stream) return
      const lesson = parseAndValidateLesson(json, { figures, quiet: true })
      shownBy = stream
      onProgress('partial', lesson)
    })

    const message = await this._createLessonMessage(client, system, messages, onProgress, onPartial)
    try {
      return parseAndValidateLesson(extractText(message), { figures })
    } catch (err) {
      // STU-007: a malformed/incomplete lesson (502) is usually a one-off; regenerate once.
      if (err.statusCode !== 502) throw err
      const retry = await this._createLessonMessage(client, system, messages, onProgress, onPartial)
      return parseAndValidateLesson(extractText(retry), { figures })
    }
  }

  // Runs the lesson request, with adaptive thinking + effort when enabled. The
  // thinking path streams (large max_tokens would risk an HTTP timeout on a plain
  // create()) and collects the final message; extractText ignores the thinking
  // blocks and keeps only the JSON text. If the configured model rejects the
  // thinking/effort params (older tier → 400), we fall back once to a plain
  // non-streaming request so a lesson is never lost to a config mismatch.
  async _createLessonMessage(client, system, messages, onProgress, onPartial) {
    const watch = (stream) => watchLessonStream(stream, onProgress, onPartial && ((json) => onPartial(stream, json)))
    if (this.lessonThinking) {
      try {
        const stream = client.messages.stream({
          model: this.lessonModel,
          max_tokens: LESSON_MAX_TOKENS_THINKING,
          thinking: { type: 'adaptive' },
          output_config: { effort: this.lessonEffort },
          system,
          messages,
        })
        watch(stream)
        const msg = await stream.finalMessage()
        if (process.env.LESSON_USAGE_LOG === '1') console.log('[lesson usage]', JSON.stringify(msg && msg.usage))
        // If thinking ate the budget and the JSON was cut off, don't return partial
        // JSON (it would fail parsing with a misleading "invalid format" error) —
        // fall through to the plain path, where the whole budget goes to the lesson.
        if (!msg || msg.stop_reason !== 'max_tokens') return msg
        console.warn('[AnthropicProvider] lesson thinking response truncated (max_tokens); retrying without thinking.')
      } catch (err) {
        // A 400 means "this model can't do adaptive thinking/effort"; a client-side
        // error (no HTTP status — e.g. an older SDK stream parser) is also safe to
        // retry plain. Genuine server errors (401/403/429/5xx) are real failures and
        // must propagate rather than trigger a second doomed request.
        if (err?.status && err.status !== 400) throw translateProviderError(err, 'lesson generation')
        console.warn('[AnthropicProvider] lesson thinking path failed; retrying without thinking. Set AI_LESSON_THINKING=off to silence this.', err?.message || '')
      }
    }

    // Streamed (rather than create()) only so the live progress bar keeps moving on
    // this fallback path too; finalMessage() resolves to the same Message, and
    // rejects with the same typed API errors, as create() did.
    let msg
    try {
      const stream = client.messages.stream({
        model: this.lessonModel,
        max_tokens: LESSON_MAX_TOKENS,
        system,
        messages,
      })
      watch(stream)
      msg = await stream.finalMessage()
    } catch (err) {
      throw translateProviderError(err, 'lesson generation')
    }
    if (process.env.LESSON_USAGE_LOG === '1') console.log('[lesson usage]', JSON.stringify(msg && msg.usage))
    // Distinct, actionable error instead of the downstream "invalid JSON" 502.
    if (msg && msg.stop_reason === 'max_tokens') {
      throw new AppError('The lesson was too long to fit — please try a more specific topic.', 502)
    }
    return msg
  }

  // `sourceText` (optional): the textbook passages a book lesson was built from.
  async answerDoubt(question, lessonContext, history = [], slideIndex, sourceText = null) {
    const client = this._getClient()

    let message
    try {
      message = await client.messages.create({
        model: this.doubtModel,
        max_tokens: DOUBT_MAX_TOKENS,
        system: buildDoubtSystemPrompt(lessonContext, sourceText),
        messages: buildDoubtMessages(history, question, slideIndex),
      })
    } catch (err) {
      throw translateProviderError(err, 'doubt answering')
    }

    const answer = extractText(message).trim()
    if (!answer) {
      throw new AppError('The AI returned an empty answer. Please try again.', 502)
    }
    return answer
  }

  // Classify a student message into one of the 8 intents + detect language.
  // Uses the fast doubt model with a tiny token budget. Falls back gracefully.
  async classifyIntent(text) {
    const client = this._getClient()
    let message
    try {
      message = await client.messages.create({
        model: this.cheapModel,
        max_tokens: INTENT_MAX_TOKENS,
        system: buildIntentSystemPrompt(),
        messages: buildIntentMessages(text),
      })
    } catch (err) {
      throw translateProviderError(err, 'intent classification')
    }
    const parsed = parseJsonObject(extractText(message), 'intent')
    const intent = INTENTS.includes(parsed.intent) ? parsed.intent : 'concept_explanation'
    const language = ['en', 'hi', 'hinglish'].includes(parsed.language) ? parsed.language : 'en'
    const confidence = typeof parsed.confidence === 'number' ? parsed.confidence : 0.5
    return { intent, language, confidence }
  }

  // Generate the grounded, teacher-style answer for a classified turn.
  async generateTeacherResponse({ intent, language, contexts, lesson, history, question, slideIndex, level, mode, strategy, studentContext, gradeLevel, lessonContext = '' }) {
    const client = this._getClient()
    let message
    try {
      message = await client.messages.create({
        model: this.doubtModel,
        max_tokens: TEACHER_MAX_TOKENS,
        system: buildTeacherSystemPrompt({ intent, language, contexts, lesson, level, mode, strategy, studentContext, gradeLevel, lessonContext }),
        messages: buildTeacherMessages(history, question, slideIndex),
      })
    } catch (err) {
      throw translateProviderError(err, 'teacher response')
    }
    let answer = extractText(message).trim()
    // Out of tokens mid-reply → end at the last full sentence, never mid-word.
    if (message && message.stop_reason === 'max_tokens') answer = trimToLastSentence(answer)
    if (!answer) throw new AppError('The AI returned an empty answer. Please try again.', 502)
    return answer
  }

  // Streaming variant — calls onText(delta) per chunk, resolves with the full text.
  // `meta` (optional) is filled with { stopReason } so a caller that rebuilds the text
  // from the streamed pieces (the board parser) can apply the same max_tokens trim.
  // `board` adds the drawing instructions (teacherResponse.prompt BOARD_BLOCK); the raw
  // text returned here still contains the [[board:]] markers — the caller strips them.
  async streamTeacherResponse({ intent, language, contexts, lesson, history, question, slideIndex, level, mode, strategy, studentContext, gradeLevel, board = false, lessonContext = '' }, onText, meta = null) {
    const client = this._getClient()
    const stream = client.messages.stream({
      model: this.doubtModel,
      max_tokens: board ? TEACHER_MAX_TOKENS_BOARD : TEACHER_MAX_TOKENS,
      system: buildTeacherSystemPrompt({ intent, language, contexts, lesson, level, mode, strategy, studentContext, gradeLevel, board, lessonContext }),
      messages: buildTeacherMessages(history, question, slideIndex),
    })
    stream.on('text', (t) => { try { if (typeof onText === 'function') onText(t) } catch (e) { /* ignore sink errors */ } })
    let final
    try {
      final = await stream.finalMessage()
    } catch (err) {
      throw translateProviderError(err, 'teacher response (stream)')
    }
    if (meta && final) meta.stopReason = final.stop_reason
    let answer = extractText(final).trim()
    // Text already streamed (and spoken) stays as it was; only the returned — shown
    // and saved — text is trimmed to the last full sentence on a max_tokens cut.
    if (final && final.stop_reason === 'max_tokens') answer = trimToLastSentence(answer)
    if (!answer) throw new AppError('The AI returned an empty answer. Please try again.', 502)
    return answer
  }

  // Generate one quiz question + its model answer (grounded in chapter material).
  async generateQuiz({ subject, chapter, contexts, level, language }) {
    const client = this._getClient()
    let message
    try {
      message = await client.messages.create({
        model: this.cheapModel,
        max_tokens: 400,
        system: buildQuizSystemPrompt({ subject, chapter, contexts, level, language }),
        messages: [{ role: 'user', content: 'Set the quiz question now.' }],
      })
    } catch (err) {
      throw translateProviderError(err, 'quiz generation')
    }
    const parsed = parseJsonObject(extractText(message), 'quiz')
    return { question: String(parsed.question || '').trim(), answer: String(parsed.answer || '').trim() }
  }

  // Grade a student's answer against the expected one. Returns verdict + feedback.
  async gradeAnswer({ question, expectedAnswer, studentAnswer, language, studentMemory }) {
    const client = this._getClient()
    let message
    try {
      message = await client.messages.create({
        model: this.cheapModel,
        max_tokens: 300,
        system: buildGradeSystemPrompt({ question, expectedAnswer, language, studentMemory }),
        messages: buildGradeMessages(studentAnswer),
      })
    } catch (err) {
      throw translateProviderError(err, 'answer grading')
    }
    const parsed = parseJsonObject(extractText(message), 'grade')
    const verdict = ['correct', 'partial', 'incorrect'].includes(parsed.verdict) ? parsed.verdict : 'partial'
    return { verdict, feedback: String(parsed.feedback || '').trim() }
  }

  // ─── Knowledge / RAG ──────────────────────────────────────────────────────
  // Plain-text grounded answer over retrieved chunks. Answers ONLY from the
  // provided contexts, or returns the exact "not covered" refusal sentence.
  async answerFromKnowledge(question, contexts = [], history = []) {
    const client = this._getClient()
    let message
    try {
      message = await client.messages.create({
        model: this.knowledgeModel,
        max_tokens: KNOWLEDGE_MAX_TOKENS,
        system: buildKnowledgeSystemPrompt(contexts),
        messages: buildKnowledgeMessages(history, question),
      })
    } catch (err) {
      throw translateProviderError(err, 'knowledge answering')
    }
    const answer = extractText(message).trim()
    if (!answer) throw new AppError('The AI returned an empty answer. Please try again.', 502)
    return answer
  }

  // Streaming variant of answerFromKnowledge — calls onText(delta) per chunk and
  // resolves with the full text, so the UI can reveal the reply word-by-word.
  async streamAnswerFromKnowledge(question, contexts = [], history = [], onText) {
    const client = this._getClient()
    const stream = client.messages.stream({
      model: this.knowledgeModel,
      max_tokens: KNOWLEDGE_MAX_TOKENS,
      system: buildKnowledgeSystemPrompt(contexts),
      messages: buildKnowledgeMessages(history, question),
    })
    stream.on('text', (t) => { try { if (typeof onText === 'function') onText(t) } catch (e) { /* ignore sink errors */ } })
    let final
    try {
      final = await stream.finalMessage()
    } catch (err) {
      throw translateProviderError(err, 'knowledge answering (stream)')
    }
    const answer = extractText(final).trim()
    if (!answer) throw new AppError('The AI returned an empty answer. Please try again.', 502)
    return answer
  }

  // Structured "animated mini-lesson" grounded answer. Returns a validated
  // teaching object, or throws so the caller can fall back to the plain answer.
  // Generic single-shot completion. Every other method here owns a prompt built
  // from a prompts/ module; this one takes the prompt whole, for callers that
  // compose their own (book content generation) and want JSON back rather than a
  // teacher-voiced reply. Returns { text, model } so the caller can record which
  // model produced content a human will later review.
  async complete({ prompt, maxTokens = 4000, system = null } = {}) {
    const client = this._getClient()
    let message
    try {
      message = await client.messages.create({
        model: this.knowledgeModel,
        max_tokens: maxTokens,
        ...(system ? { system } : {}),
        messages: [{ role: 'user', content: String(prompt || '') }],
      })
    } catch (err) {
      throw translateProviderError(err, 'completion')
    }
    return { text: extractText(message), model: message && message.model }
  }

  async answerFromKnowledgeStructured(question, contexts = [], history = []) {
    const client = this._getClient()
    let message
    try {
      message = await client.messages.create({
        model: this.knowledgeModel,
        max_tokens: KNOWLEDGE_MAX_TOKENS,
        system: buildStructuredKnowledgeSystemPrompt(contexts),
        messages: buildKnowledgeMessages(history, question),
      })
    } catch (err) {
      throw translateProviderError(err, 'knowledge answering (structured)')
    }
    return parseAndValidateTeaching(extractText(message))
  }

  // Extended grounded answer — the ONLY path allowed to use general knowledge,
  // for on-demand gap-filling (worked example / full solution / who-gave-this)
  // when the material itself lacks it. Same structured shape as the grounded
  // answer; the client labels it clearly as "beyond your material".
  async answerExtended(question, contexts = [], history = [], gapKind = '') {
    const client = this._getClient()
    let message
    try {
      message = await client.messages.create({
        model: this.knowledgeModel,
        max_tokens: KNOWLEDGE_MAX_TOKENS,
        system: buildExtendedKnowledgeSystemPrompt(contexts, gapKind),
        messages: buildKnowledgeMessages(history, question),
      })
    } catch (err) {
      throw translateProviderError(err, 'knowledge extending')
    }
    return parseAndValidateTeaching(extractText(message))
  }

  // Read a homework question from a PHOTO and solve it step by step, returning the
  // same structured teaching object (steps, formula, diagram, final answer). Uses
  // Claude vision — general knowledge is expected, so this is NOT grounded.
  async solveFromImage({ buffer, mimeType, filename, hint }) {
    const client = this._getClient()
    if (!VISION_IMAGE_TYPES.includes(mimeType) && !/\.(jpe?g|png|webp|gif)$/i.test(filename || '')) {
      throw new AppError('Please send a photo (JPG, PNG, or WEBP) of the question.', 415)
    }
    const base64 = buffer.toString('base64')
    const mediaType = VISION_IMAGE_TYPES.includes(mimeType) ? mimeType : 'image/jpeg'

    // The student's typed instruction (which question / how they want it), if any.
    const instruction = String(hint || '').trim().slice(0, 500)
    const userText = instruction
      ? `Read the question in this photo and solve it step by step. The student's instruction: "${instruction}"`
      : 'Read the question in this photo and solve it step by step.'

    let message
    try {
      message = await client.messages.create({
        model: this.knowledgeModel,
        max_tokens: KNOWLEDGE_MAX_TOKENS,
        system: buildSolvePhotoSystemPrompt(),
        messages: [{
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: mediaType, data: base64 } },
            { type: 'text', text: userText },
          ],
        }],
      })
    } catch (err) {
      throw translateProviderError(err, 'solving from photo')
    }
    return parseAndValidateTeaching(extractText(message))
  }

  // Best-effort: infer the school subject from a sample of uploaded material, so
  // file uploads (which usually have no subject tag) still become filterable.
  // Returns a short subject name, or '' if it can't tell. NEVER throws.
  async classifySubject(textSample) {
    try {
      const client = this._getClient()
      const message = await client.messages.create({
        model: this.doubtModel,
        max_tokens: 12,
        system:
          'You label study material with its school subject. Reply with ONLY the subject name in 1-2 words ' +
          '(e.g. Physics, Chemistry, Biology, Mathematics, English, History, Geography, Economics, Computer Science). ' +
          'If it is unclear or mixed, reply exactly: General. No other text.',
        messages: [{ role: 'user', content: String(textSample || '').slice(0, 4000) }],
      })
      const raw = extractText(message).trim().replace(/[."']/g, '')
      if (!raw || /^general$/i.test(raw) || raw.length > 40) return ''
      return raw
    } catch (_) {
      return ''
    }
  }

  // ─── Document extraction (upload → text) ──────────────────────────────────
  // Transcribe an uploaded PDF or photo into plain text using Claude vision, so
  // it can be chunked + embedded like any other material. Returns clean text.
  async extractDocumentText({ buffer, mimeType, filename }) {
    const client = this._getClient()
    const base64 = buffer.toString('base64')

    let sourceBlock
    if (mimeType === 'application/pdf' || /\.pdf$/i.test(filename || '')) {
      sourceBlock = { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: base64 } }
    } else if (VISION_IMAGE_TYPES.includes(mimeType)) {
      sourceBlock = { type: 'image', source: { type: 'base64', media_type: mimeType, data: base64 } }
    } else {
      throw new AppError('Unsupported document type for extraction.', 415)
    }

    let message
    try {
      message = await client.messages.create({
        model: this.knowledgeModel,
        max_tokens: EXTRACT_MAX_TOKENS,
        system:
          'You transcribe uploaded learning material into clean plain text so it can be indexed for search. ' +
          'Output ONLY the transcribed content — every heading, paragraph, list, table, formula, and caption, in reading order. ' +
          'Preserve the meaning faithfully; do NOT summarise, add commentary, or invent anything. ' +
          'If a page has no readable text, output nothing for it.',
        messages: [{
          role: 'user',
          content: [
            sourceBlock,
            { type: 'text', text: 'Transcribe all the readable content of this document as plain text.' },
          ],
        }],
      })
    } catch (err) {
      throw translateProviderError(err, 'document extraction')
    }
    return extractText(message).trim()
  }
}

// ─── Helpers ───────────────────────────────────────────────────────────────────

// Concatenate the text blocks of a Messages API response (ignores any non-text blocks).
function extractText(message) {
  if (!message || !Array.isArray(message.content)) return ''
  return message.content
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('')
}

// Pull a JSON object out of the model's text, tolerating ```json fences or
// stray prose around it, then parse it. Throws a clean 502 on malformed JSON.
function parseJsonObject(text, context) {
  let cleaned = String(text).trim()

  // Strip a leading/trailing markdown code fence if present.
  const fenceMatch = cleaned.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)
  if (fenceMatch) cleaned = fenceMatch[1].trim()

  // Fall back to the outermost { ... } span if there's surrounding text.
  if (!cleaned.startsWith('{')) {
    const first = cleaned.indexOf('{')
    const last = cleaned.lastIndexOf('}')
    if (first !== -1 && last > first) cleaned = cleaned.slice(first, last + 1)
  }

  try {
    return JSON.parse(cleaned)
  } catch (err) {
    if (process.env.LESSON_USAGE_LOG === '1') console.error(`[${context} json] ${err.message} | len=${cleaned.length} | head=${JSON.stringify(cleaned.slice(0, 200))} | tail=${JSON.stringify(cleaned.slice(-300))}`)
    throw new AppError(`The AI returned an invalid ${context} format. Please try again.`, 502)
  }
}

// Optional per-slide comprehension check. Returns a clean object, or undefined if
// missing/invalid (so the client falls back to its own self-check). Never throws —
// a malformed check must never fail the whole lesson.
function normalizeCheck(c) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) return undefined
  const str = (v) => (typeof v === 'string' ? v.trim() : '')
  const question = str(c.question)
  if (!question) return undefined
  const options = Array.isArray(c.options)
    ? c.options.filter((o) => typeof o === 'string' && o.trim()).map((o) => o.trim()).slice(0, 4)
    : []
  const wantsMcq = c.type === 'mcq' && options.length >= 2
  const out = {
    question,
    type: wantsMcq ? 'mcq' : (['conceptual', 'short'].includes(c.type) ? c.type : 'conceptual'),
    answer: str(c.answer),
    hint: str(c.hint),
    misconception: str(c.misconception),
  }
  if (wantsMcq) out.options = options
  // Optional harder follow-up to stretch a student who gets this right.
  const stretch = str(c.stretch)
  if (stretch) out.stretch = stretch
  return out
}

// Optional per-slide adaptive re-teach — what the teacher says if the student gets
// this slide's check WRONG (a genuinely different explanation, not a repeat). Same
// shape the client (reteach.js / LessonBoards) expects: { ack, gap, intro, steps[],
// easyQ }. Returns a clean object, or undefined if there's nothing usable — a
// malformed re-teach must NEVER fail the lesson; the client falls back to its own
// buildReteach() when this is absent.
function normalizeReteach(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return undefined
  const str = (v) => (typeof v === 'string' ? v.trim() : '')
  const steps = Array.isArray(r.steps)
    ? r.steps.filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim()).slice(0, 5)
    : []
  const out = { ack: str(r.ack), gap: str(r.gap), intro: str(r.intro), steps, easyQ: str(r.easyQ) }
  // Only keep it if it carries a real alternate explanation (steps) or at least a
  // named gap/intro — otherwise it adds nothing over the client fallback.
  if (!out.steps.length && !out.gap && !out.intro) return undefined
  return out
}

// `figures` (optional): the book figures offered in the prompt. A slide's figureId is
// kept only if it is one of them and no earlier slide used it; anything else is dropped
// silently and the slide keeps its ordinary board.
function parseAndValidateLesson(raw, { figures, quiet = false } = {}) {
  const data = parseJsonObject(raw, 'lesson')
  const figById = new Map((Array.isArray(figures) ? figures : []).map((f) => [Number(f.id), f]))
  const usedFigs = new Set()

  const invalid = (msg) => new AppError(`The AI returned an incomplete lesson: ${msg}`, 502)

  const isNonEmptyString = (v) => typeof v === 'string' && v.trim().length > 0

  if (!isNonEmptyString(data.lessonTitle)) throw invalid('missing lessonTitle')
  if (!isNonEmptyString(data.estimatedDuration)) throw invalid('missing estimatedDuration')
  if (!isNonEmptyString(data.summary)) throw invalid('missing summary')

  if (!Array.isArray(data.keyTerms) || data.keyTerms.some((t) => typeof t !== 'string')) {
    throw invalid('keyTerms must be an array of strings')
  }

  if (!Array.isArray(data.slides) || data.slides.length === 0) {
    throw invalid('slides must be a non-empty array')
  }

  // Re-number slides sequentially to guarantee the (lessonId, slideNumber) uniqueness
  // constraint holds regardless of what the model emitted.
  const slides = data.slides.map((slide, i) => {
    if (!slide || typeof slide !== 'object') throw invalid(`slide ${i + 1} is not an object`)
    if (!isNonEmptyString(slide.slideTitle)) throw invalid(`slide ${i + 1} missing slideTitle`)
    if (!isNonEmptyString(slide.explanation)) throw invalid(`slide ${i + 1} missing explanation`)
    if (!isNonEmptyString(slide.narrationText)) throw invalid(`slide ${i + 1} missing narrationText`)
    if (!VISUAL_TYPES.includes(slide.visualType)) {
      throw invalid(`slide ${i + 1} has invalid visualType "${slide.visualType}"`)
    }

    let visualData =
      slide.visualData && typeof slide.visualData === 'object' && !Array.isArray(slide.visualData)
        ? slide.visualData
        : {}
    // What she WRITES on the board while she speaks (short notes, not the narration).
    // Kept inside visualData so it is stored with the slide without a new column.
    const boardNotes = Array.isArray(slide.boardNotes)
      ? slide.boardNotes.filter((n) => typeof n === 'string').map((n) => n.trim()).filter(Boolean).slice(0, 5)
      : []
    if (boardNotes.length) visualData = { ...visualData, boardNotes }

    // The real book figure for this slide (stored with the slide, inside visualData).
    const rawFig = slide.figureId != null ? slide.figureId : visualData.figureId
    if (visualData.figureId !== undefined) { visualData = { ...visualData }; delete visualData.figureId }
    const figId = Number(rawFig)
    if (Number.isInteger(figId) && figById.has(figId) && !usedFigs.has(figId)) {
      usedFigs.add(figId)
      const f = figById.get(figId)
      visualData = { ...visualData, figure: { id: f.id, number: f.number, caption: f.caption, width: f.width, height: f.height } }
    }

    // A diagram the server should draw for this slide (services/diagrams). Only the
    // cleaned spec is kept, under its own key; attachDiagrams() later draws it or
    // removes it. A slide that already shows a book figure never gets one.
    const rawDiagram = slide.diagram !== undefined ? slide.diagram : visualData.diagram
    if (visualData.diagram !== undefined || visualData.drawSpec !== undefined) {
      visualData = { ...visualData }; delete visualData.diagram; delete visualData.drawSpec
    }
    const drawSpec = visualData.figure ? null : normalizeDiagramSpec(rawDiagram)
    if (drawSpec) visualData = { ...visualData, drawSpec }
    else if (rawDiagram != null && !visualData.figure && !quiet) {
      console.warn(`[lesson] slide ${i + 1}: diagram dropped (not a drawable spec):`, JSON.stringify(rawDiagram).slice(0, 300))
    }

    const check = normalizeCheck(slide.check)
    const reteach = normalizeReteach(slide.reteach)

    return {
      slideNumber: i + 1,
      slideTitle: slide.slideTitle,
      explanation: slide.explanation,
      narrationText: slide.narrationText,
      visualType: slide.visualType,
      visualData,
      // Optional LLM-authored comprehension check (concept question). Omitted when
      // absent/invalid so the client falls back to its own self-check.
      ...(check ? { check } : {}),
      // Optional LLM-authored adaptive re-teach for a missed check (a genuinely
      // different explanation). Omitted when absent → client's buildReteach fallback.
      ...(reteach ? { reteach } : {}),
      // Animation metadata — validated/defaulted; safe to ignore on the frontend.
      ...normalizeAnimation(slide),
    }
  })

  return {
    lessonTitle: data.lessonTitle,
    estimatedDuration: data.estimatedDuration,
    summary: data.summary,
    keyTerms: data.keyTerms,
    slides,
  }
}

// The whiteboard shapes the frontend (DiagramRenderer) can actually draw. A
// diagram naming any other shape is dropped, so a bad shape never renders blank.
const DIAGRAM_SHAPES = ['triangle', 'rectangle', 'graph', 'coordinate', 'tree', 'flow']
const GAP_KINDS = ['example', 'solution', 'origin']

// Coerce the model's diagram object into something DiagramRenderer can render, or
// null. Labels are clipped; a shape whose data is too thin to be meaningful (a
// 1-bar graph, a 1-step flow) is dropped rather than drawn misleadingly.
function normalizeDiagram(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return null
  const shape = typeof d.shape === 'string' ? d.shape.trim().toLowerCase() : ''
  if (!DIAGRAM_SHAPES.includes(shape)) return null

  const lbl = (v) => (typeof v === 'string' ? v.trim().slice(0, 24) : '')
  const src = (d.data && typeof d.data === 'object' && !Array.isArray(d.data)) ? d.data : {}
  let data = {}

  switch (shape) {
    case 'triangle':
      data = { a: lbl(src.a), b: lbl(src.b), c: lbl(src.c) }
      break
    case 'rectangle':
      data = { topLabel: lbl(src.topLabel), sideLabel: lbl(src.sideLabel) }
      break
    case 'graph': {
      const values = Array.isArray(src.values)
        ? src.values.map(Number).filter((n) => Number.isFinite(n) && n >= 0).slice(0, 4)
        : []
      if (values.length < 2) return null
      data = { values }
      break
    }
    case 'tree':
      data = { root: lbl(src.root), left: lbl(src.left), right: lbl(src.right) }
      break
    case 'flow': {
      const steps = Array.isArray(src.steps)
        ? src.steps.filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim().slice(0, 14)).slice(0, 3)
        : []
      if (steps.length < 2) return null
      data = { steps }
      break
    }
    case 'coordinate':
    default:
      data = {}
      break
  }

  const caption = typeof d.caption === 'string' ? d.caption.trim().slice(0, 60) : ''
  return { shape, caption, data }
}

// Keep only recognised, de-duplicated gap tokens.
function normalizeGaps(g) {
  if (!Array.isArray(g)) return []
  return [...new Set(
    g.map((x) => String(x).trim().toLowerCase()).filter((x) => GAP_KINDS.includes(x)),
  )]
}

// Validate the structured knowledge/teaching JSON into a clean object. Throws on
// malformed/empty output so the caller falls back to the plain-text answer.
function parseAndValidateTeaching(raw) {
  const data = parseJsonObject(raw, 'knowledge lesson')
  const str = (v) => (typeof v === 'string' ? v.trim() : '')

  const title = str(data.title)
  const intro = str(data.intro)
  // Need at least a title or an intro to render anything meaningful.
  if (!title && !intro) {
    throw new AppError('The AI returned an empty structured answer.', 502)
  }

  const steps = Array.isArray(data.steps)
    ? data.steps.filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim()).slice(0, 5)
    : []

  return {
    title: title || 'Explanation',
    intro,
    steps,
    formula: str(data.formula),
    example: str(data.example),
    quickCheck: str(data.quickCheck),
    diagram: normalizeDiagram(data.diagram),
    gaps: normalizeGaps(data.gaps),
  }
}

// What a student reads when only we can fix it; the real cause goes to the server log.
const AI_DOWN = 'Your AI Teacher is not available right now. Please try again later.'

// Map an Anthropic SDK error into a clean operational AppError. The API key is
// never included in the message, so nothing sensitive leaks to the client.
function translateProviderError(err, context) {
  if (err instanceof AppError) return err

  const status = typeof err?.status === 'number' ? err.status : null
  const apiMessage = String(err?.error?.error?.message || err?.error?.message || err?.message || '')

  if (status === 401 || status === 403) {
    console.error(`[ai] ${context}: key rejected (${status}). Check ANTHROPIC_API_KEY.`)
    return new AppError(AI_DOWN, 503)
  }
  // Billing/credit exhaustion comes back as a 400 invalid_request_error. Retrying
  // will NOT help, so surface it clearly instead of a generic "try again".
  if (/credit balance is too low|billing|purchase credits|insufficient/i.test(apiMessage)) {
    console.error(`[ai] ${context}: Anthropic account is out of credits.`)
    return new AppError(AI_DOWN, 503)
  }
  if (status === 429) {
    return new AppError('AI provider rate limit reached. Please try again shortly.', 503)
  }
  return new AppError(`AI provider request failed during ${context}. Please try again.`, 502)
}

// The lesson request, laid out for prompt caching: the system prompt is one cached
// block; a textbook SOURCE block (shared by every student on that chapter) is its own
// cached block ahead of the per-student text. Order matters — caching is a prefix match.
function buildLessonRequestParts({ systemText, sourceBlock, userText }) {
  const ephemeral = { type: 'ephemeral' }
  const content = []
  if (sourceBlock) content.push({ type: 'text', text: sourceBlock, cache_control: ephemeral })
  content.push({ type: 'text', text: userText })
  return {
    system: [{ type: 'text', text: systemText, cache_control: ephemeral }],
    messages: [{ role: 'user', content }],
  }
}

module.exports = AnthropicProvider
module.exports.buildLessonRequestParts = buildLessonRequestParts
module.exports.parseAndValidateLesson = parseAndValidateLesson
module.exports.watchLessonStream = watchLessonStream
