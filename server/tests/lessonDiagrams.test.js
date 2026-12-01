'use strict'
// Drawn lesson diagrams: the safe maths parser, spec cleaning, the validator keeping a
// cleaned spec, attachDiagrams (draw once, store, fall back), and the real renderers.
const test = require('node:test')
const assert = require('node:assert/strict')

const { compile } = require('../src/services/diagrams/mathExpr')
const { normalizeDiagramSpec } = require('../src/services/diagrams/spec')
const { dotFor, renderDiagram } = require('../src/services/diagrams/render')
const { createDiagramService, diagramKey, MAX_PER_LESSON } = require('../src/services/diagrams')
const { parseAndValidateLesson } = require('../src/providers/ai/AnthropicProvider')

// ── maths expressions ─────────────────────────────────────────────────────────────
test('compile evaluates school expressions', () => {
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`)
  near(compile('x^2 - 4')(3), 5)
  near(compile('y = 2x + 1')(2), 5)
  near(compile('f(x) = 3sin(x)')(Math.PI / 2), 3)
  near(compile('-x^2')(2), -4)
  near(compile('2^-x')(1), 0.5)
  near(compile('(x+1)(x-1)')(3), 8)
  near(compile('sqrt(x) + log(100) + ln(e)')(9), 6)
  near(compile('x² − 2·x')(3), 3)
  near(compile('pi')(0), Math.PI)
  assert.ok(Number.isNaN(compile('1/x')(0)))
  assert.ok(Number.isNaN(compile('sqrt(x)')(-1)))
})

test('compile refuses anything that is not plain maths', () => {
  for (const bad of ['process.exit()', 'constructor', 'x;1', 'alert(1)', 'x +', '(x', '', 'a'.repeat(200), 'x[0]', '`x`']) {
    assert.throws(() => compile(bad), undefined, bad)
  }
})

// ── spec cleaning ────────────────────────────────────────────────────────────────
test('normalizeDiagramSpec keeps good specs and trims them', () => {
  assert.deepEqual(
    normalizeDiagramSpec({ kind: 'Cycle', title: ' Water cycle ', steps: ['Evaporation', 'Condensation', 'Rain'], arrows: ['heat'] }),
    { kind: 'cycle', title: 'Water cycle', steps: ['Evaporation', 'Condensation', 'Rain'], arrows: ['heat', '', ''] },
  )
  assert.deepEqual(normalizeDiagramSpec({ kind: 'flow', title: 'T', steps: ['a', 'b'] }), { kind: 'flow', title: 'T', steps: ['a', 'b'] })
  const g = normalizeDiagramSpec({ kind: 'graph', title: 'G', functions: [{ expr: 'x^2' }, { expr: 'evil()' }], xMin: '-3', xMax: 3 })
  assert.deepEqual(g, { kind: 'graph', title: 'G', functions: [{ expr: 'x^2', label: 'y = x^2' }], xMin: -3, xMax: 3 })
  const t = normalizeDiagramSpec({ kind: 'tree', title: 'Matter', root: 'Matter', children: [{ label: 'Pure', children: ['Elements', 'Compounds'] }, 'Mixtures'] })
  assert.deepEqual(t.root, { label: 'Matter', children: [{ label: 'Pure', children: [{ label: 'Elements' }, { label: 'Compounds' }] }, { label: 'Mixtures' }] })
  assert.deepEqual(normalizeDiagramSpec({ kind: 'molecule', title: 'Ethanol', smiles: 'CCO' }), { kind: 'molecule', title: 'Ethanol', smiles: 'CCO' })
})

test('normalizeDiagramSpec drops thin, oversized or malformed specs', () => {
  const bad = [
    null, [], 'flow', { kind: 'map', title: 'India' },
    { kind: 'flow', steps: ['a', 'b'] }, // no title
    { kind: 'flow', title: 'T', steps: ['a'] },
    { kind: 'cycle', title: 'T', steps: ['a', 'b'] },
    { kind: 'flow', title: 'T', steps: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'] },
    { kind: 'flow', title: 'T', steps: ['a', 'A'] }, // repeated box
    { kind: 'tree', title: 'T', root: 'R', children: ['only one'] },
    { kind: 'molecule', title: 'M', smiles: 'C C O' },
    { kind: 'molecule', title: 'M', smiles: '<script>' },
    { kind: 'graph', title: 'G', functions: [{ expr: 'require("fs")' }] },
    { kind: 'graph', title: 'G', functions: [{ expr: 'x' }], xMin: 3, xMax: 1 },
  ]
  for (const b of bad) assert.equal(normalizeDiagramSpec(b), null, JSON.stringify(b))
})

test('a long flow snakes in rows of 3; a short one is one row', () => {
  const long = dotFor({ kind: 'flow', title: 'T', steps: ['a', 'b', 'c', 'd', 'e'] })
  assert.match(long, /rank=same; s0; s1; s2;/)
  assert.match(long, /s4 -> s3 \[dir=back\]/) // second row runs right → left
  assert.match(long, /s2 -> s3;/)
  const short = dotFor({ kind: 'flow', title: 'T', steps: ['a', 'b', 'c'] })
  assert.match(short, /rankdir=LR/)
  assert.doesNotMatch(short, /rank=same/)
  // quotes in labels cannot break out of the DOT string
  assert.match(dotFor({ kind: 'flow', title: 'T', steps: ['say "hi"', 'b'] }), /label="say \\"hi\\""/)
})

// ── validator ────────────────────────────────────────────────────────────────────
const slide = (n, extra = {}) => ({ slideTitle: `S${n}`, explanation: 'e', narrationText: 'n', visualType: 'NONE', visualData: { keyPoints: ['a'] }, ...extra })
const lessonJson = (slides) => JSON.stringify({ lessonTitle: 'L', estimatedDuration: '5 min', summary: 's', keyTerms: ['a', 'b', 'c'], slides })
const cycle = { kind: 'cycle', title: 'Water cycle', steps: ['Evaporation', 'Condensation', 'Rain'] }

test('the validator keeps a cleaned diagram spec as visualData.drawSpec', () => {
  const out = parseAndValidateLesson(lessonJson([
    slide(1, { diagram: cycle }),
    slide(2, { visualData: { keyPoints: ['k'], diagram: { kind: 'flow', title: 'F', steps: ['a', 'b'] } } }),
    slide(3, { diagram: { kind: 'map', title: 'India' } }),
    slide(4, { visualData: { keyPoints: ['k'], drawSpec: { kind: 'flow', title: 'smuggled', steps: ['a', 'b'] } } }),
  ]))
  assert.deepEqual(out.slides[0].visualData.drawSpec, cycle)
  assert.equal(out.slides[1].visualData.drawSpec.title, 'F')
  assert.equal(out.slides[1].visualData.diagram, undefined)
  assert.equal(out.slides[2].visualData.drawSpec, undefined)
  // only the slide-level / visualData "diagram" is read; a pre-made drawSpec is never trusted
  assert.equal(out.slides[3].visualData.drawSpec, undefined)
})

test('a slide with a book figure gets no drawn diagram', () => {
  const figs = [{ id: 7, number: '1.1', caption: 'Figure 1.1 x', width: 10, height: 10 }]
  const out = parseAndValidateLesson(lessonJson([slide(1, { figureId: 7, diagram: cycle })]), { figures: figs })
  assert.equal(out.slides[0].visualData.figure.id, 7)
  assert.equal(out.slides[0].visualData.drawSpec, undefined)
})

// ── attachDiagrams ──────────────────────────────────────────────────────────────
function fakeDb({ missing = false } = {}) {
  const rows = new Map()
  const frames = new Map()
  const sqlText = (strings) => strings.join('?')
  return {
    rows,
    frames,
    async $queryRaw(strings, ...vals) {
      if (missing) throw new Error('Raw query failed. Code: `42P01`. Message: `relation "lesson_diagrams" does not exist`')
      const sql = sqlText(strings)
      if (/FROM lesson_diagram_frames/.test(sql)) {
        const f = frames.get(`${vals[0]}:${vals[1]}`)
        return f ? [{ png: f }] : []
      }
      const r = rows.get(vals[0])
      if (!r) return []
      return /SELECT png/.test(sql) ? [{ png: r.png }] : [{ width: r.width, height: r.height, parts: r.parts, build: r.build }]
    },
    async $executeRaw(strings, ...vals) {
      if (missing) throw new Error('relation "lesson_diagram_frames" does not exist (42P01)')
      if (/INTO lesson_diagram_frames/.test(sqlText(strings))) {
        const [key, idx, png] = vals
        frames.set(`${key}:${idx}`, png)
        return 1
      }
      const [key, kind, spec, png, width, height, , parts, build] = vals
      if (!rows.has(key)) rows.set(key, { kind, spec, png, width, height, parts: JSON.parse(parts), build })
      return 1
    },
  }
}
const lessonWith = (...vds) => ({ slides: vds.map((v, i) => ({ slideNumber: i + 1, visualData: { keyPoints: ['k'], ...v } })) })
const PARTS = [{ label: 'Evaporation', keys: ['evaporation'] }, { label: 'Condensation', keys: ['condensation'] }]
const fakeRender = (extra = {}) => async () => ({
  width: 800, height: 600, parts: PARTS, build: true,
  frames: [{ index: 0, png: Buffer.from('PNG0') }, { index: 1, png: Buffer.from('PNG1') }, { index: 2, png: Buffer.from('PNG2') }, { index: 3, png: Buffer.from('PNG3') }],
  ...extra,
})

test('attachDiagrams draws once, stores every frame, and turns the spec into a figure', async () => {
  const db = fakeDb()
  let calls = 0
  const render = fakeRender()
  const svc = createDiagramService(db, async (s) => { calls++; return render(s) })
  const p = await svc.attachDiagrams(lessonWith({ drawSpec: cycle }, {}, { drawSpec: cycle }))
  const key = diagramKey(cycle)
  assert.deepEqual(p.slides[0].visualData.figure, { diagram: key, kind: 'cycle', caption: 'Water cycle', width: 800, height: 600, parts: PARTS, build: true })
  assert.equal(p.slides[0].visualData.drawSpec, undefined)
  assert.equal(p.slides[1].visualData.figure, undefined)
  assert.deepEqual(p.slides[2].visualData.figure, p.slides[0].visualData.figure) // same picture reused, not redrawn
  assert.equal(calls, 1)
  assert.deepEqual(await svc.diagramPng(key), Buffer.from('PNG0'))
  assert.deepEqual(await svc.diagramPng(key, '2'), Buffer.from('PNG2'))
  assert.equal(await svc.diagramPng(key, 9), null)
  for (const bad of ['-1', '1.5', 'x', '65']) assert.equal(await svc.diagramPng(key, bad), null, bad)
  assert.equal(await svc.diagramPng('../../etc/passwd'), null)
})

test('a diagram with no parts is a plain picture (no parts on the figure)', async () => {
  const svc = createDiagramService(fakeDb(), fakeRender({ parts: [], frames: [{ index: 0, png: Buffer.from('x') }] }))
  const p = await svc.attachDiagrams(lessonWith({ drawSpec: cycle }))
  assert.equal(p.slides[0].visualData.figure.parts, undefined)
})

test('a drawing failure or a missing table leaves the slide its normal board', async () => {
  const bad = createDiagramService(fakeDb(), async () => { throw new Error('RDKit cannot read SMILES') })
  const p = await bad.attachDiagrams(lessonWith({ drawSpec: cycle }))
  assert.equal(p.slides[0].visualData.figure, undefined)
  assert.equal(p.slides[0].visualData.drawSpec, undefined)

  let calls = 0
  const noTable = createDiagramService(fakeDb({ missing: true }), async (s) => { calls++; return fakeRender()(s) })
  const q = await noTable.attachDiagrams(lessonWith({ drawSpec: cycle }, { drawSpec: { ...cycle, title: 'Other' } }))
  assert.ok(q.slides.every((s) => !s.visualData.figure && !s.visualData.drawSpec))
  assert.equal(calls, 0)
})

test('at most MAX_PER_LESSON diagrams per lesson; a book figure is never replaced', async () => {
  const svc = createDiagramService(fakeDb(), fakeRender())
  const specs = Array.from({ length: MAX_PER_LESSON + 2 }, (_, i) => ({ drawSpec: { ...cycle, title: `C${i}` } }))
  const p = await svc.attachDiagrams(lessonWith({ figure: { id: 5 }, drawSpec: cycle }, ...specs))
  assert.deepEqual(p.slides[0].visualData.figure, { id: 5 })
  assert.equal(p.slides.filter((s) => s.visualData.figure && s.visualData.figure.diagram).length, MAX_PER_LESSON)
  assert.ok(p.slides.every((s) => s.visualData.drawSpec === undefined))
})

// ── frames ──────────────────────────────────────────────────────────────────────
const { renderAllFrames, frameIndex, viewFor, keysFor } = require('../src/services/diagrams/render')

test('frame numbers: 0 finished, 1..P build, P+1..2P whole picture with one part lit', () => {
  const P = 4
  assert.equal(frameIndex(P, { shown: Infinity, hi: -1 }), 0)
  assert.equal(frameIndex(P, { shown: 2, hi: 1 }), 2)
  assert.equal(frameIndex(P, { shown: Infinity, hi: 1 }), 6)
  // the last build frame doubles as "whole picture, last part lit"
  assert.equal(frameIndex(P, { shown: Infinity, hi: 3 }), 4)
  assert.equal(frameIndex(P, { shown: Infinity, hi: 3 }, false), 8)
  for (const i of [0, 1, 2, 3, 4, 5, 6, 7]) assert.equal(frameIndex(P, viewFor(P, i)), i)
})

test('matching words: a shared word points at no part; the label always does', () => {
  const k = keysFor(['Water evaporates', 'Water vapour condenses', 'Rain falls'])
  assert.ok(k[0].includes('evaporates') && !k[0].includes('water'))
  assert.ok(k[1].includes('water vapour condenses') && k[1].includes('condenses'))
})

test('every frame of a cycle is drawn at the same size; a single molecule is highlight-only', { timeout: 120000 }, async () => {
  const r = await renderAllFrames({ kind: 'cycle', title: 'T', steps: ['Evaporation', 'Condensation', 'Rain'], arrows: ['heat', 'cools', 'falls'] })
  assert.equal(r.build, true)
  assert.deepEqual(r.parts.map((p) => p.label), ['Evaporation', 'Condensation', 'Rain'])
  assert.deepEqual(r.frames.map((f) => f.index), [0, 1, 2, 3, 4, 5]) // 6 (= last lit) is frame 3
  const sizes = new Set(r.frames.map((f) => f.png.readUInt32BE(16) + 'x' + f.png.readUInt32BE(20)))
  assert.equal(sizes.size, 1, [...sizes].join(' '))
  const m = await renderAllFrames({ kind: 'molecule', title: 'Ethanoic acid', smiles: 'CC(=O)O' })
  assert.equal(m.build, false)
  assert.deepEqual(m.parts.map((p) => p.label), ['–COOH group'])
  assert.deepEqual(m.frames.map((f) => f.index), [0, 2])
  const e = await renderAllFrames({ kind: 'molecule', title: 'Ethanol', smiles: 'CCO' })
  assert.deepEqual(e.parts.map((p) => p.label), ['–OH group'])
  const none = await renderAllFrames({ kind: 'molecule', title: 'Ethane', smiles: 'CC' })
  assert.deepEqual(none.parts, [])
  assert.deepEqual(none.frames.map((f) => f.index), [0])
})

// ── the real tools ───────────────────────────────────────────────────────────────
test('every kind renders to a real PNG; a bad SMILES throws', { timeout: 120000 }, async () => {
  const specs = [
    cycle,
    { kind: 'flow', title: 'F', steps: ['Mouth', 'Stomach', 'Small intestine', 'Large intestine', 'Anus'] },
    { kind: 'tree', title: 'T', root: { label: 'Matter', children: [{ label: 'Pure' }, { label: 'Mixtures' }] } },
    { kind: 'molecule', title: 'Ethanol', smiles: 'CCO' },
    { kind: 'graph', title: 'G', functions: [{ expr: 'x^2', label: 'y = x²' }], xMin: -3, xMax: 3 },
  ]
  for (const s of specs) {
    const { png, width, height } = await renderDiagram(s)
    assert.equal(png.subarray(1, 4).toString(), 'PNG', s.kind)
    assert.ok(width >= 400 && height >= 150, `${s.kind} ${width}x${height}`)
  }
  await assert.rejects(renderDiagram({ kind: 'molecule', title: 'M', smiles: 'C1CC' }))
})

test('a long title is cut at a word boundary, never mid-phrase', () => {
  const s = normalizeDiagramSpec({ kind: 'flow', title: 'Graph of f(x) = x² − 3x + 2 showing zeroes at x = 1 and x = 2 and the vertex between them at 1.5', steps: ['a', 'b'] })
  assert.ok(s.title.endsWith('…') && s.title.length <= 90, s.title)
  assert.doesNotMatch(s.title, /\s…$/)
})

test('cycle arrow words are their own node on the ring (never drawn over a line)', () => {
  const dot = dotFor({ kind: 'cycle', title: 'T', steps: ['a', 'b', 'c'], arrows: ['heat', '', 'rain'] })
  assert.match(dot, /t0 \[label="heat", shape=plaintext/)
  assert.match(dot, /s0 -> t0 \[arrowhead=none\];\nt0 -> s1;/)
  assert.match(dot, /s1 -> s2;/) // no words → a plain arrow
  assert.match(dot, /t2 -> s0;/)  // and the ring closes
})

// ── named molecules ──────────────────────────────────────────────────────────────
const { MOLECULES, lookup } = require('../src/services/diagrams/molecules')

test('a molecule can be named; its structure comes from the checked list', () => {
  assert.deepEqual(normalizeDiagramSpec({ kind: 'molecule', name: 'glucose' }), { kind: 'molecule', title: 'Glucose', smiles: MOLECULES.glucose })
  assert.equal(normalizeDiagramSpec({ kind: 'molecule', title: 'Vinegar', name: ' Ethanoic  Acid ' }).smiles, 'CC(=O)O')
  // a known name beats SMILES the AI wrote itself
  assert.equal(normalizeDiagramSpec({ kind: 'molecule', title: 'Ethanol', smiles: 'CCCO' }).smiles, 'CCO')
  assert.equal(normalizeDiagramSpec({ kind: 'molecule', name: 'unobtainium' }), null)
  assert.equal(lookup('constructor'), null)
})

test('every named molecule is a structure RDKit can read', { timeout: 120000 }, async () => {
  const RDKit = await require('@rdkit/rdkit')()
  for (const [name, smiles] of Object.entries(MOLECULES)) {
    const mol = RDKit.get_mol(smiles)
    assert.ok(mol && mol.is_valid(), `${name}: ${smiles}`)
    mol.delete()
  }
})

test('2 to 4 molecules side by side: names, SMILES or a mix; one bad one drops the picture', async () => {
  const pair = normalizeDiagramSpec({ kind: 'molecule', title: 'Ethanol and ethanoic acid', smiles: ['CCO', 'CC(=O)O'] })
  assert.deepEqual(pair.items, [{ smiles: 'CCO', label: 'Ethanol' }, { smiles: 'CC(=O)O', label: 'Ethanoic acid' }])
  const mix = normalizeDiagramSpec({ kind: 'molecule', title: 'T', names: ['ethane', { smiles: 'CCCC(=O)O', label: 'butanoic acid' }] })
  assert.deepEqual(mix.items.map((i) => i.label), ['Ethane', 'Butanoic acid'])
  assert.equal(normalizeDiagramSpec({ kind: 'molecule', title: 'T', names: ['ethane', 'C C'] }), null)
  // one item → an ordinary single structure; more than 4 → the first 4
  assert.deepEqual(normalizeDiagramSpec({ kind: 'molecule', title: 'T', names: ['ethane'] }), { kind: 'molecule', title: 'T', smiles: 'CC' })
  assert.equal(normalizeDiagramSpec({ kind: 'molecule', title: 'T', names: ['methane', 'ethane', 'propane', 'butane', 'pentane'] }).items.length, 4)
})

test('a side-by-side row renders each structure in its own cell', { timeout: 120000 }, async () => {
  const { diagramSvg } = require('../src/services/diagrams/render')
  const svg = await diagramSvg({ kind: 'molecule', title: 'T', items: [{ smiles: 'CC', label: 'Ethane' }, { smiles: 'C=C', label: 'Ethene' }] })
  assert.match(svg, /translate\(0,0\)/)
  assert.match(svg, /translate\(380,0\)/)
  assert.match(svg, />Ethene</)
  const { png, width } = await renderDiagram({ kind: 'molecule', title: 'T', items: [{ smiles: 'CC', label: 'Ethane' }, { smiles: 'C=C', label: 'Ethene' }] })
  assert.equal(png.subarray(1, 4).toString(), 'PNG')
  assert.ok(width >= 1000)
})
