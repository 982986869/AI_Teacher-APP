'use strict'
// Lesson diagrams: the AI writes a short description on a slide ("diagram": {...}),
// the validator cleans it into visualData.drawSpec (spec.js), and attachDiagrams()
// draws each one ONCE (render.js), stores the PNG in lesson_diagrams under a content
// key, and turns the slide's spec into the same `figure` the board already shows for
// book figures — { diagram: <key>, caption, width, height }.
//
// Best-effort everywhere: a spec that cannot be drawn, a missing table (SQL not run
// yet) or any storage error just removes the spec, and the slide keeps its ordinary
// board. A lesson is never failed or delayed for long because of a diagram.

const crypto = require('crypto')
const realDb = require('../../config/database')
const { renderAllFrames, RENDER_VERSION } = require('./render')

const MAX_PER_LESSON = 4
const KEY_RE = /^[0-9a-f]{32}$/

// Same description (+ same drawing style) → same key → drawn and stored once, shared
// by every lesson that asks for it.
function diagramKey(spec) {
  return crypto.createHash('sha256').update(`${RENDER_VERSION}|${JSON.stringify(spec)}`).digest('hex').slice(0, 32)
}

// `render(spec)` → { width, height, parts, build, frames: [{ index, png }] } (render.js).
// Frame 0 (the finished picture) lives in lesson_diagrams; frames 1.. in
// lesson_diagram_frames. The lesson_diagrams row is written LAST, so it marks a
// complete diagram: a crash half-way just redraws next time.
function createDiagramService(db, render = renderAllFrames) {
  async function stored(key) {
    const rows = await db.$queryRaw`SELECT width, height, parts, build FROM lesson_diagrams WHERE key = ${key}`
    const r = rows && rows[0]
    return r ? { width: Number(r.width), height: Number(r.height), parts: Array.isArray(r.parts) ? r.parts : [], build: r.build !== false } : null
  }

  async function drawAndStore(spec) {
    const key = diagramKey(spec)
    const have = await stored(key)
    if (have) return { key, ...have }
    const { width, height, parts = [], build = true, frames } = await render(spec)
    const first = frames.find((f) => f.index === 0)
    if (!first) throw new Error('renderer returned no finished picture')
    for (const f of frames) {
      if (f.index === 0) continue
      await db.$executeRaw`
        INSERT INTO lesson_diagram_frames (key, idx, png, bytes)
        VALUES (${key}, ${f.index}, ${f.png}, ${f.png.length})
        ON CONFLICT (key, idx) DO NOTHING`
    }
    await db.$executeRaw`
      INSERT INTO lesson_diagrams (key, kind, spec, png, width, height, bytes, parts, build)
      VALUES (${key}, ${spec.kind}, ${JSON.stringify(spec)}::jsonb, ${first.png}, ${width}, ${height}, ${first.png.length}, ${JSON.stringify(parts)}::jsonb, ${build})
      ON CONFLICT (key) DO NOTHING`
    return { key, width, height, parts, build }
  }

  // Mutates and returns `payload` (a parsed lesson). Every drawSpec is either turned
  // into a figure or removed, so none ever reaches the app or the lesson cache.
  async function attachDiagrams(payload) {
    if (!payload || !Array.isArray(payload.slides)) return payload
    let drawn = 0
    let tableMissing = false
    for (const slide of payload.slides) {
      const v = slide && slide.visualData
      if (!v || !v.drawSpec) continue
      const spec = v.drawSpec
      delete v.drawSpec
      // The book's own figure always wins; and a lesson is not a picture book.
      if (v.figure || tableMissing || drawn >= MAX_PER_LESSON) continue
      try {
        const { key, width, height, parts, build } = await drawAndStore(spec)
        v.figure = { diagram: key, kind: spec.kind, caption: spec.title, width, height }
        // What the board builds / highlights in step with her voice (app: FigureBoard).
        if (parts && parts.length) Object.assign(v.figure, { parts, build })
        drawn++
      } catch (e) {
        // 42P01 = relation does not exist: the SQL has not been applied on this database.
        const msg = String((e && e.message) || e)
        if (/42P01|lesson_diagram.*does not exist|column .* does not exist/i.test(msg)) tableMissing = true
        console.error(`[diagrams] slide ${slide.slideNumber} "${spec.title}" (${spec.kind}) not drawn, keeping its normal board:`, msg.slice(0, 300))
      }
    }
    return payload
  }

  // The PNG of one frame (0 = the finished picture), or null.
  async function diagramPng(key, index = 0) {
    if (!KEY_RE.test(String(key))) return null
    const i = Number(index)
    if (!Number.isInteger(i) || i < 0 || i > 64) return null
    const rows = i === 0
      ? await db.$queryRaw`SELECT png FROM lesson_diagrams WHERE key = ${key}`
      : await db.$queryRaw`SELECT png FROM lesson_diagram_frames WHERE key = ${key} AND idx = ${i}`
    return rows && rows[0] ? Buffer.from(rows[0].png) : null
  }

  return { attachDiagrams, diagramPng, drawAndStore }
}

module.exports = { createDiagramService, diagramService: createDiagramService(realDb), diagramKey, MAX_PER_LESSON, KEY_RE }
