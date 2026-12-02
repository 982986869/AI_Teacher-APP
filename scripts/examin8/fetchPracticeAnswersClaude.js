'use strict'

// ───────────────────────────────────────────────────────────────────────────
// Answer a class's unanswered PRACTICE questions with the Claude API.
//
// WHY THIS EXISTS
// examin8's practice endpoint never returns the answer — the raw payload holds
// only {id, question, question_hindi, options[], difficulty_label}. The only
// examin8 route to an answer is submitting an attempt per question. Computing
// the answer instead keeps the key ours and costs no attempts on their account.
//
// SAFETY: THIS IS A CHILDREN'S ANSWER KEY
// A wrong answer here is worse than a blank one, so:
//   * --validate runs against questions whose answer is ALREADY KNOWN (from the
//     Important Questions / PYQ banks) and reports measured accuracy. Run it
//     before trusting a full pass, and after any prompt or model change.
//   * every answer is stored with its model, effort, confidence and a one-line
//     reason, so a disputed answer can be audited rather than argued about.
//   * nothing here writes to practice.json or the DB. It only fills the key
//     file; applyPracticeAnswers.js does the applying, and can filter by
//     confidence.
//
// Options are presented in the PRACTICE FILE's own order and the model answers
// with that letter, so there is no cross-file letter remapping to get wrong
// (the sibling-backfill script documents why that mattered: 74% of overlapping
// questions have their correct option at a different index in each file).
//
// Resumable: ids already in the key file are skipped, and the file is written
// as results arrive, so an interrupted run loses nothing.
//
//   node scripts/examin8/fetchPracticeAnswersClaude.js --validate --limit 100
//   node scripts/examin8/fetchPracticeAnswersClaude.js --limit 50
//   node scripts/examin8/fetchPracticeAnswersClaude.js            # all of them
//
// Env: ANTHROPIC_API_KEY (read from server/.env), CLASS_DIR, EFFORT, CONCURRENCY
// ───────────────────────────────────────────────────────────────────────────

const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..', '..')
require('dotenv').config({ path: path.join(ROOT, 'server', '.env') })
const Anthropic = require(path.join(ROOT, 'server', 'node_modules', '@anthropic-ai', 'sdk'))

const CLASS_DIR = process.env.CLASS_DIR || 'class4'
const NORM = path.join(ROOT, 'data', 'examin8', CLASS_DIR, 'normalized')
const OUT_DIR = path.join(ROOT, 'data', 'examin8', CLASS_DIR, 'answers')
const MODEL = process.env.MODEL || 'claude-opus-5-5'
const EFFORT = process.env.EFFORT || 'medium'
const CONCURRENCY = parseInt(process.env.CONCURRENCY, 10) || 8
const LETTERS = 'ABCDEFGHIJ'.split('')

const VALIDATE = process.argv.includes('--validate')
const LIMIT = (() => {
  const i = process.argv.indexOf('--limit')
  return i >= 0 ? parseInt(process.argv[i + 1], 10) : 0
})()

const KEY_FILE = path.join(OUT_DIR, VALIDATE ? 'practice-validation.json' : 'practice-answers.json')

const SCHEMA = {
  type: 'object',
  properties: {
    answer: { type: 'string', enum: LETTERS.slice(0, 6) },
    confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
    reason: { type: 'string' },
  },
  required: ['answer', 'confidence', 'reason'],
  additionalProperties: false,
}

const SYSTEM = [
  'You are marking a CBSE Class 4 multiple-choice question bank (ages 9-10).',
  'Exactly one option is correct. Reply with the letter of that option.',
  '',
  'Rules:',
  '- Answer from the options AS LABELLED in this prompt. Do not reorder them.',
  '- Work the problem out before answering. Arithmetic errors are the main risk.',
  '- Some questions are in Hindi; answer those the same way.',
  '- Some questions include images. If an image is essential and you cannot',
  '  read it, set confidence to "low" and say so in reason.',
  '- If two options look equally correct, or the question seems flawed, pick the',
  '  best one and set confidence to "low".',
  '- reason must be ONE short sentence (under 20 words).',
  '',
  'Honest uncertainty is far more useful here than a confident guess: a low',
  'confidence answer gets reviewed by a human, a wrong high confidence one is',
  'taught to a child.',
].join('\n')

// ── data loading ───────────────────────────────────────────────────────────
const loadJSON = (f) => JSON.parse(fs.readFileSync(f, 'utf8'))

function walk(data) {
  const out = []
  for (const s of data || []) {
    for (const c of s.chapters || []) {
      for (const q of c.questions || []) out.push({ q, subject: s.subject, chapter: c.chapter })
    }
  }
  return out
}

const answeredIdx = (q) => {
  const o = Array.isArray(q.options) ? q.options : []
  const i = o.findIndex((x) => x && x.is_correct === true)
  if (i >= 0) return i
  if (q.correct_option != null && q.correct_option !== '') {
    const j = LETTERS.indexOf(String(q.correct_option).trim().toUpperCase())
    if (j >= 0) return j
  }
  return -1
}

// Cut markup the model does not need, but KEEP tables: 104 of these questions
// are coding/decoding grids where the table IS the question.
function clean(html) {
  return String(html == null ? '' : html)
    .replace(/<img[^>]*>/gi, ' [image] ')
    .replace(/\s(style|class|border|cellpadding|cellspacing|width|height)\s*=\s*"[^"]*"/gi, '')
    .replace(/<\/?(p|span|div|strong|em|b|i|u|br)\b[^>]*>/gi, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const imgsOf = (html) =>
  [...String(html || '').matchAll(/<img[^>]+src\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1].trim())

// Build the user content: the question, its options as labelled text, and any
// images as real image blocks so vision questions are answerable at all.
function contentFor(q) {
  const opts = Array.isArray(q.options) ? q.options : []
  const lines = ['Question: ' + clean(q.question_html), '', 'Options:']
  opts.forEach((o, i) => lines.push(LETTERS[i] + ') ' + clean(o.html)))

  const blocks = []
  const qImgs = imgsOf(q.question_html)
  if (qImgs.length) {
    blocks.push({ type: 'text', text: 'Images for the question:' })
    for (const url of qImgs.slice(0, 6)) blocks.push({ type: 'image', source: { type: 'url', url } })
  }
  opts.forEach((o, i) => {
    const oi = imgsOf(o.html)
    if (!oi.length) return
    blocks.push({ type: 'text', text: 'Image for option ' + LETTERS[i] + ':' })
    for (const url of oi.slice(0, 3)) blocks.push({ type: 'image', source: { type: 'url', url } })
  })

  return [{ type: 'text', text: lines.join('\n') }, ...blocks]
}

// ── the call ───────────────────────────────────────────────────────────────
const client = new Anthropic()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function askOne(q, attempt = 0) {
  try {
    const res = await client.messages.create({
      model: MODEL,
      max_tokens: 8000,
      system: SYSTEM,
      output_config: { effort: EFFORT, format: { type: 'json_schema', schema: SCHEMA } },
      messages: [{ role: 'user', content: contentFor(q) }],
    })

    // A safety decline is not a transport error and must not be retried.
    if (res.stop_reason === 'refusal') {
      return { error: 'refusal', detail: (res.stop_details && res.stop_details.category) || null }
    }
    if (res.stop_reason === 'max_tokens') return { error: 'max_tokens' }

    const text = (res.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('')
    let parsed
    try { parsed = JSON.parse(text) } catch (_) { return { error: 'unparseable', detail: text.slice(0, 120) } }

    const idx = LETTERS.indexOf(String(parsed.answer || '').trim().toUpperCase())
    const nOpts = (q.options || []).length
    if (idx < 0 || idx >= nOpts) return { error: 'out_of_range', detail: parsed.answer }

    return {
      answerIdx: idx,
      answer: LETTERS[idx],
      confidence: parsed.confidence || 'low',
      reason: String(parsed.reason || '').slice(0, 200),
      usage: res.usage,
    }
  } catch (e) {
    const status = e && e.status
    const retryable = status === 429 || status === 408 || status === 409 || (status >= 500 && status < 600) || !status
    if (retryable && attempt < 5) {
      await sleep(Math.min(30000, 1000 * Math.pow(2, attempt)) + Math.random() * 500)
      return askOne(q, attempt + 1)
    }
    const detail = String((e && e.message) || e).slice(0, 200)
    // Some failures are true of EVERY request, not this one: no credit, a bad
    // key, a revoked key. Retrying them per question just burns wall-clock and
    // fills the key file with identical noise — the first run of this script
    // made 4,880 doomed calls that way. Mark it fatal so the pool stops.
    const fatal = /credit balance is too low|invalid x-api-key|authentication_error|permission_error/i.test(detail)
    return { error: 'api_' + (status || 'network'), detail, fatal }
  }
}

// ── main ───────────────────────────────────────────────────────────────────
async function main() {
  if (!process.env.ANTHROPIC_API_KEY) {
    console.error('ANTHROPIC_API_KEY is not set (expected in server/.env)')
    process.exit(1)
  }
  fs.mkdirSync(OUT_DIR, { recursive: true })

  const all = walk(loadJSON(path.join(NORM, 'practice.json')))

  // In validate mode the target is questions we ALREADY know the answer to, so
  // accuracy can be measured rather than assumed.
  let pool = all
    .map((x) => ({ ...x, knownIdx: answeredIdx(x.q) }))
    .filter((x) => (VALIDATE ? x.knownIdx >= 0 : x.knownIdx < 0))

  const key = fs.existsSync(KEY_FILE) ? loadJSON(KEY_FILE) : {}
  const before = Object.values(key).filter((v) => !v.error).length
  const failed = Object.values(key).filter((v) => v.error).length

  // RETRY FAILURES. An error entry records what went wrong; it does NOT mean the
  // question is answered. Treating it as "done" is how a run that died halfway
  // (an exhausted credit balance, say) becomes permanently half-finished.
  pool = pool.filter((x) => {
    const e = key[String(x.q.ext_id)]
    return !e || !!e.error
  })

  // Spread a validation sample across subjects rather than taking the first N
  // of one subject, which would measure Mathematics and call it accuracy.
  if (VALIDATE) {
    const bySub = {}
    for (const x of pool) (bySub[x.subject] = bySub[x.subject] || []).push(x)
    const keys = Object.keys(bySub)
    const out = []
    for (let i = 0; out.length < pool.length; i++) {
      let added = false
      for (const k of keys) if (bySub[k][i]) { out.push(bySub[k][i]); added = true }
      if (!added) break
    }
    pool = out
  }
  if (LIMIT > 0) pool = pool.slice(0, LIMIT)

  console.log((VALIDATE ? 'VALIDATION' : 'FETCH') + ' — ' + CLASS_DIR)
  console.log('  model      : ' + MODEL + '  (effort ' + EFFORT + ')')
  console.log('  key file   : ' + KEY_FILE)
  console.log('  answered   : ' + before + ' (skipped)')
  console.log('  prior fails: ' + failed + ' (will be retried)')
  console.log('  to ask     : ' + pool.length + '  (concurrency ' + CONCURRENCY + ')')
  if (!pool.length) { console.log('\nNothing to do.'); return }
  console.log('')

  const stats = { done: 0, errors: 0, correct: 0, wrong: 0, inTok: 0, outTok: 0 }
  const byConf = {}
  const wrongList = []
  let cursor = 0
  let lastSave = Date.now()
  let fatal = null

  const save = () => { fs.writeFileSync(KEY_FILE, JSON.stringify(key, null, 2)) }

  async function worker() {
    for (;;) {
      if (fatal) return
      const i = cursor++
      if (i >= pool.length) return
      const { q, subject, chapter, knownIdx } = pool[i]
      const r = await askOne(q)
      stats.done++

      if (r.error) {
        stats.errors++
        if (r.fatal && !fatal) fatal = r.detail
        key[String(q.ext_id)] = { error: r.error, detail: r.detail || null, at: new Date().toISOString() }
      } else {
        if (r.usage) { stats.inTok += r.usage.input_tokens || 0; stats.outTok += r.usage.output_tokens || 0 }
        byConf[r.confidence] = (byConf[r.confidence] || 0) + 1
        const rec = {
          answer: r.answer,
          answerIdx: r.answerIdx,
          confidence: r.confidence,
          reason: r.reason,
          model: MODEL,
          effort: EFFORT,
          at: new Date().toISOString(),
          subject,
          chapter,
        }
        if (VALIDATE) {
          rec.expected = LETTERS[knownIdx]
          rec.correct = r.answerIdx === knownIdx
          if (rec.correct) stats.correct++
          else {
            stats.wrong++
            wrongList.push({
              ext_id: q.ext_id, subject, got: r.answer, expected: LETTERS[knownIdx],
              confidence: r.confidence, reason: r.reason,
            })
          }
        }
        key[String(q.ext_id)] = rec
      }

      if (Date.now() - lastSave > 5000) { save(); lastSave = Date.now() }
      if (stats.done % 25 === 0 || stats.done === pool.length) {
        const acc = VALIDATE && (stats.correct + stats.wrong)
          ? '  acc ' + ((stats.correct / (stats.correct + stats.wrong)) * 100).toFixed(1) + '%'
          : ''
        process.stdout.write('\r  ' + stats.done + '/' + pool.length + '  err ' + stats.errors + acc + '   ')
      }
    }
  }

  const t0 = Date.now()
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, pool.length) }, worker))
  save()
  const secs = (Date.now() - t0) / 1000

  // Opus 5.5 list price. Reported so a full run can be costed from a sample
  // rather than from a guess.
  const cost = (stats.inTok / 1e6) * 4 + (stats.outTok / 1e6) * 20

  console.log('\n')
  if (fatal) {
    console.log('  !! STOPPED EARLY — this failure applies to every request, not one question:')
    console.log('     ' + fatal)
    console.log('     Answers already obtained are saved; fix the cause and re-run to resume.\n')
  }
  console.log('  asked            : ' + stats.done)
  console.log('  errors           : ' + stats.errors)
  console.log('  confidence       : ' + JSON.stringify(byConf))
  console.log('  input tokens     : ' + stats.inTok)
  console.log('  output tokens    : ' + stats.outTok)
  console.log('  cost (list)      : $' + cost.toFixed(2))
  console.log('  elapsed          : ' + secs.toFixed(0) + 's')
  const ok = stats.done - stats.errors
  if (ok > 0) {
    console.log('  per question     : $' + (cost / ok).toFixed(4) + '  |  ' + (secs / ok).toFixed(2) + 's')
    console.log('  => 7824 would be : $' + ((cost / ok) * 7824).toFixed(0))
  }

  if (VALIDATE && stats.correct + stats.wrong > 0) {
    const n = stats.correct + stats.wrong
    console.log('')
    console.log('  ── MEASURED ACCURACY ──')
    console.log('  correct          : ' + stats.correct + '/' + n + '  (' + ((stats.correct / n) * 100).toFixed(1) + '%)')
    console.log('  wrong            : ' + stats.wrong)
    // Accuracy among high-confidence answers is the number that matters: those
    // are the ones that would be applied without review.
    const hi = Object.entries(key).filter(([, v]) => v.confidence === 'high' && v.correct != null)
    if (hi.length) {
      const hiOk = hi.filter(([, v]) => v.correct).length
      console.log('  high-conf only   : ' + hiOk + '/' + hi.length + '  (' + ((hiOk / hi.length) * 100).toFixed(1) + '%)')
    }
    if (wrongList.length) {
      console.log('')
      console.log('  first wrong answers:')
      for (const w of wrongList.slice(0, 12)) {
        console.log('    ' + w.ext_id + ' [' + w.subject + '] got ' + w.got + ' expected ' + w.expected +
                    ' (' + w.confidence + ') — ' + w.reason)
      }
    }
  }
  console.log('\n  key written: ' + KEY_FILE)
}

main().catch((e) => { console.error('\nFAILED:', e && e.message ? e.message : e); process.exit(1) })
