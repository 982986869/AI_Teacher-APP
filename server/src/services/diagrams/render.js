'use strict'
// Draws a cleaned diagram spec (spec.js) as PNGs, with free open-source tools that
// run inside this server — no API, no cost per drawing:
//   flow / cycle / tree → Graphviz (WASM)     layout, boxes and arrows never overlap
//   molecule            → RDKit (WASM)        the exact structure from its SMILES
//   graph               → Vega-Lite           axes, grid, the curve sampled safely
// Each tool writes SVG; resvg turns it into a PNG with our bundled Inter font, so the
// picture looks the same on every phone and on any server (no system fonts needed).
//
// A diagram is drawn as FRAMES so the board can build it while the teacher speaks:
// planDiagram(spec) splits it into PARTS (a step of a flow, a branch of a tree, one
// molecule of a row, one curve of a graph, a functional group of a molecule), and
// every frame is the same picture with the same layout, showing some parts and
// highlighting one. Frame numbers (see frameIndex):
//   0          the finished picture, nothing highlighted (tap-to-zoom, the end)
//   1..P       "build" frames: parts 1..k shown, part k highlighted (build diagrams only)
//   P+1..2P    the whole picture with part j highlighted (re-pointing at a part)
//
// renderDiagram(spec)        → { png, width, height }            the finished picture
// renderAllFrames(spec)      → { parts, build, frames: [{ index, png }], width, height }

const path = require('path')
const { pathToFileURL } = require('url')
const { compile } = require('./mathExpr')

// Bump when the drawing style changes: it is part of each diagram's key, so a new
// style draws new pictures instead of reusing old ones.
const RENDER_VERSION = 3 // 2: every H on small chains, cycle word room, molecule rows; 3: frames + highlight

const INK = '#1D2433'
const BLUE = '#3B6FD8'
const FILL = '#E8F1FF'
const SOFT = '#44506A'
// The highlighter: the part she is talking about now.
const HI = '#E09A00'
const HI_FILL = '#FFF0C2'
const HI_INK = '#7A4D00'
const FONT = 'Inter'
const FONT_DIR = path.join(__dirname, '..', '..', '..', 'assets', 'fonts')
const FONT_FILES = ['Inter_400Regular.ttf', 'Inter_600SemiBold.ttf'].map((f) => path.join(FONT_DIR, f))
const MAX_PARTS = 10

// ── tools, loaded once on first use (each WASM module is a few MB) ────────────────
let gvP = null
let rdkitP = null
let vegaP = null
const graphviz = () => (gvP ||= import('@hpcc-js/wasm-graphviz').then((m) => m.Graphviz.load()))
const rdkit = () => (rdkitP ||= require('@rdkit/rdkit')())
const esm = (name) => import(pathToFileURL(require.resolve(name)).href)
const vegaLibs = () => (vegaP ||= Promise.all([esm('vega'), esm('vega-lite')]).then(([vega, vl]) => ({ vega, vl })))

// A view of the picture: how many parts are drawn, and which one is highlighted.
const FULL = { shown: Infinity, hi: -1 }

// ── matching words for a part (what the narration will say) ───────────────────────
const STOP = new Set(['the', 'and', 'into', 'from', 'with', 'that', 'this', 'then', 'they', 'their', 'into', 'onto', 'over', 'under', 'back', 'water', 'form', 'forms', 'makes', 'make', 'each', 'some', 'more', 'less', 'very', 'step', 'stage'])
// keys[i] = the label itself + its words (4+ letters) that no OTHER part uses, so
// "evaporates" points at one box and a shared word like "water" points at none.
function keysFor(labels) {
  const words = labels.map((l) => String(l).toLowerCase().match(/[a-z0-9₀-₉]+/g) || [])
  const count = new Map()
  for (const ws of words) for (const w of new Set(ws)) count.set(w, (count.get(w) || 0) + 1)
  return labels.map((l, i) => {
    const own = [...new Set(words[i])].filter((w) => w.length >= 4 && !STOP.has(w) && count.get(w) === 1)
    return [...new Set([String(l).toLowerCase().trim(), ...own])].filter(Boolean)
  })
}

// ── Graphviz: flow, cycle, tree ───────────────────────────────────────────────────
const q = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
// Wrap a box label at ~16 characters so long steps make tall boxes, not wide ones.
function wrap(s, max = 16) {
  const words = String(s).split(' ')
  const lines = []
  let cur = ''
  for (const w of words) {
    if (cur && (cur + ' ' + w).length > max) { lines.push(cur); cur = w } else cur = cur ? `${cur} ${w}` : w
  }
  if (cur) lines.push(cur)
  return lines.join('\n')
}

// The tree's parts: the root, then each top-level branch, then each branch's children
// as one group — the order a teacher writes a classification on the board.
function treeParts(root) {
  const parts = [{ label: root.label, nodes: [root] }]
  for (const c of root.children || []) parts.push({ label: c.label, nodes: [c] })
  for (const c of root.children || []) {
    const kids = []
    const walk = (n) => { for (const k of n.children || []) { kids.push(k); walk(k) } }
    walk(c)
    if (kids.length) parts.push({ label: kids.map((k) => k.label).join(' · '), nodes: kids, under: c.label })
  }
  return parts
}

// DOT for the picture under `view`. Everything is always laid out (hidden parts are
// style=invis, which keeps their space), so every frame has exactly the same layout.
function dotFor(spec, view = FULL) {
  const head = [
    `graph [bgcolor="white", pad=0.35, nodesep=0.45, ranksep=0.55, fontname="${FONT}"];`,
    `node [shape=box, style="rounded,filled", fillcolor="${FILL}", color="${BLUE}", penwidth=1.6, fontname="${FONT}", fontsize=15, fontcolor="${INK}", margin="0.22,0.12"];`,
    `edge [color="${BLUE}", penwidth=1.8, arrowsize=0.9, fontname="${FONT}", fontsize=12, fontcolor="${SOFT}"];`,
  ]
  const lines = []
  // Attributes for an element of part p (0-based).
  const lit = (p) => p === view.hi || (view.hiFrom != null && p >= view.hiFrom)
  const nodeAttr = (p) => (p >= view.shown ? ['style=invis'] : lit(p) ? [`fillcolor="${HI_FILL}"`, `color="${HI}"`, 'penwidth=3.2', `fontcolor="${HI_INK}"`] : [])
  const edgeAttr = (p) => (p >= view.shown ? ['style=invis'] : lit(p) ? [`color="${HI}"`, 'penwidth=3', `fontcolor="${HI_INK}"`] : [])
  const textAttr = (p) => (p >= view.shown ? ['style=invis', 'fontcolor="white"'] : lit(p) ? [`fontcolor="${HI_INK}"`] : [])
  const attrs = (list) => (list.length ? ` [${list.join(', ')}]` : '')

  if (spec.kind === 'flow' || spec.kind === 'cycle') {
    const n = spec.steps.length
    const ids = spec.steps.map((_, i) => `s${i}`)
    spec.steps.forEach((s, i) => lines.push(`${ids[i]}${attrs([`label=${q(wrap(s))}`, ...nodeAttr(i)])};`))
    const arrows = spec.arrows || []
    // The arrow from step i to step i+1 belongs to part i+1: it is drawn with the step it leads to.
    const edge = (a, b, i, back = false) => {
      const list = [arrows[i] ? `label=${q(' ' + wrap(arrows[i], 18) + ' ')}` : '', back ? 'dir=back' : '', ...edgeAttr(b)].filter(Boolean)
      lines.push(back ? `${ids[b]} -> ${ids[a]}${attrs(list)};` : `${ids[a]} -> ${ids[b]}${attrs(list)};`)
    }
    if (spec.kind === 'cycle') {
      // circo lays a ring out well but drops edge labels on top of the lines. So an
      // arrow's words become a small borderless node ON the ring between its two steps:
      // the line runs step → words → next step and never crosses the text. The closing
      // arrow (last step → first) arrives with the last step.
      for (let i = 0; i < n; i++) {
        const a = ids[i]; const b = ids[(i + 1) % n]
        const part = i === n - 1 ? n - 1 : i + 1
        if (arrows[i]) {
          const t = `t${i}`
          lines.push(`${t}${attrs([`label=${q(wrap(arrows[i], 14))}`, 'shape=plaintext', 'style=""', 'fontsize=13', `fontcolor="${SOFT}"`, 'margin="0.14,0.08"', ...textAttr(part)])};`)
          lines.push(`${a} -> ${t}${attrs(['arrowhead=none', ...edgeAttr(part)])};`, `${t} -> ${b}${attrs(edgeAttr(part))};`)
        } else lines.push(`${a} -> ${b}${attrs(edgeAttr(part))};`)
      }
      head.unshift('layout=circo; mindist=0.6;')
    } else if (n <= 4) {
      // A short chain reads left → right.
      for (let i = 0; i < n - 1; i++) edge(i, i + 1, i)
      head.unshift('rankdir=LR;')
    } else {
      // A long chain snakes in rows of 3 (→ then ←), so it fits a phone board instead
      // of becoming one tall thin column.
      const ROW = 3
      const rowOf = (i) => Math.floor(i / ROW)
      for (let r = 0; r * ROW < n; r++) {
        lines.push(`{ rank=same; ${ids.slice(r * ROW, r * ROW + ROW).join('; ')}; }`)
      }
      for (let i = 0; i < n - 1; i++) {
        const sameRow = rowOf(i) === rowOf(i + 1)
        edge(i, i + 1, i, sameRow && rowOf(i) % 2 === 1)
      }
      head.unshift('rankdir=TB;')
    }
  } else if (spec.kind === 'tree') {
    const partOf = new Map()
    treeParts(spec.root).forEach((p, i) => p.nodes.forEach((nd) => partOf.set(nd, i)))
    let k = 0
    const walk = (node, parent, depth) => {
      const id = `n${k++}`
      const p = partOf.get(node) ?? 0
      const root = depth === 0
      const base = [`label=${q(wrap(node.label))}`, ...(root ? [`fillcolor="${BLUE}"`, 'fontcolor="white"'] : [])]
      // The root keeps its blue fill when highlighted; it gets the highlighter's border.
      const own = root && lit(p) ? [`color="${HI}"`, 'penwidth=3.2'] : nodeAttr(p)
      lines.push(`${id}${attrs([...base, ...own])};`)
      if (parent) lines.push(`${parent} -> ${id}${attrs(edgeAttr(p))};`)
      for (const c of node.children || []) walk(c, id, depth + 1)
    }
    walk(spec.root, null, 0)
    head.unshift('rankdir=TB;')
  }
  return `digraph D {\n${head.join('\n')}\n${lines.join('\n')}\n}`
}

async function graphvizSvg(spec, view) {
  const gv = await graphviz()
  return gv.dot(dotFor(spec, view))
}

// ── RDKit: molecule ───────────────────────────────────────────────────────────────
// A small open-chain molecule (ethanol, ethanoic acid, propane) is drawn the way the
// Class 10 book draws it: every hydrogen shown (H–C–H). Rings and bigger molecules
// (benzene, glucose) use the usual skeletal drawing, which is how the senior books do it.
const FULL_H_MAX_HEAVY = 8

// Functional groups a teacher points at. Each SMARTS matches only the group's own
// atoms (recursive $(...) supplies the context), so the highlight sits on the group.
const GROUPS = [
  { label: '–COOH group', keys: ['carboxyl', 'carboxylic', 'cooh', '–cooh', '-cooh', 'acid group'], smarts: '[CX3;$(C[#6,#1])](=O)[OX2H1]' },
  { label: 'ester group', keys: ['ester'], smarts: '[CX3;$(C[#6,#1])](=O)[OX2;$(O[#6])]' },
  { label: '–CHO group', keys: ['aldehyde', 'cho', '–cho', '-cho'], smarts: '[CX3H1;$(C[#6,#1])]=O' },
  { label: 'C=O group', keys: ['ketone', 'carbonyl', 'c=o'], smarts: '[CX3;$(C([#6])[#6])]=O' },
  { label: '–OH group', keys: ['hydroxyl', '–oh', '-oh', 'oh group', 'alcohol group', 'phenol'], smarts: '[OX2H1;$(O[#6;!$(C=O)])]' },
  { label: '–NH₂ group', keys: ['amino', 'amine', 'nh2', '–nh2', '-nh2'], smarts: '[NX3;H2,H1;!$(NC=O)]' },
  { label: 'C=C double bond', keys: ['double bond', 'c=c', 'alkene', 'unsaturated'], smarts: 'C=C' },
  { label: 'C≡C triple bond', keys: ['triple bond', 'c≡c', 'alkyne'], smarts: 'C#C' },
  { label: 'benzene ring', keys: ['benzene ring', 'aromatic ring', 'the ring'], smarts: 'c1ccccc1' },
  { label: 'halogen', keys: ['halogen', 'chlorine', 'bromine', 'iodine', 'fluorine', 'chloro', 'bromo'], smarts: '[F,Cl,Br,I]' },
]

// Draw one structure. `hiGroup`: a GROUPS label to highlight. Returns the SVG and,
// for planning, which groups this molecule has.
async function structure(smiles, { size, hiGroup } = {}) {
  const RDKit = await rdkit()
  let mol = null
  let withH = null
  const qmols = []
  try {
    mol = RDKit.get_mol(smiles)
    if (!mol || (typeof mol.is_valid === 'function' && !mol.is_valid())) throw new Error(`RDKit cannot read SMILES "${smiles}"`)
    const heavy = mol.get_num_atoms()
    if (heavy > 80) throw new Error('molecule too large for the board')
    const ringless = !/\d/.test(smiles.replace(/\[[^\]]*\]/g, '')) // ring closures are digits outside [..]
    const full = ringless && heavy <= FULL_H_MAX_HEAVY && !/[@]/.test(smiles)
    let draw = mol
    if (full) {
      withH = RDKit.get_mol(mol.add_hs())
      if (withH && withH.is_valid()) { withH.set_new_coords(); draw = withH }
    }
    // Which groups are in it, with their atoms and bonds (+ the H atoms on them, when drawn).
    const bonds = (JSON.parse(draw.get_json()).molecules?.[0]?.bonds || []).map((b) => b.atoms)
    const groups = []
    for (const g of GROUPS) {
      const qm = RDKit.get_qmol(g.smarts)
      qmols.push(qm)
      const m = JSON.parse(draw.get_substruct_match(qm) || '{}')
      if (!m.atoms || !m.atoms.length) continue
      if (groups.some((x) => x.atoms.some((a) => m.atoms.includes(a)))) continue // first, most specific wins
      const atoms = new Set(m.atoms)
      const bset = new Set(m.bonds || [])
      bonds.forEach(([a, b], bi) => {
        const isH = (x) => x >= heavy
        if (atoms.has(a) && isH(b)) { atoms.add(b); bset.add(bi) }
        if (atoms.has(b) && isH(a)) { atoms.add(a); bset.add(bi) }
      })
      groups.push({ label: g.label, keys: g.keys, atoms: [...atoms], bonds: [...bset] })
    }
    const n = full ? draw.get_num_atoms() : heavy
    const [width, height] = size || (n <= 6 ? [380, 260] : n <= 14 ? [460, 320] : [560, 380])
    const hi = hiGroup ? groups.find((g) => g.label === hiGroup) : null
    const svg = draw.get_svg_with_highlights(JSON.stringify({
      width, height, bondLineWidth: 2, fixedFontSize: 20, padding: 0.12,
      backgroundColour: [1, 1, 1, 1], explicitMethyl: true, addStereoAnnotation: false,
      ...(hi ? { atoms: hi.atoms, bonds: hi.bonds, highlightColour: [1, 0.86, 0.45], highlightRadius: 0.4 } : {}),
    }))
    return { svg, groups }
  } finally {
    for (const qm of qmols) if (qm && typeof qm.delete === 'function') qm.delete()
    if (withH && typeof withH.delete === 'function') withH.delete()
    if (mol && typeof mol.delete === 'function') mol.delete()
  }
}

// 2 to 4 structures side by side (3 or fewer in one row, 4 as 2 × 2), each with its name
// underneath — "ethane vs ethene", the isomers of butane. Part i = structure i.
const CELL_W = 380
const CELL_H = 280
const LABEL_H = 40
async function moleculeSvg(spec, view = FULL, plan = null) {
  if (!Array.isArray(spec.items)) {
    // One structure: drawn whole; its parts are its functional groups, highlighted in turn.
    const hiGroup = plan && view.hi >= 0 && plan.parts[view.hi] ? plan.parts[view.hi].label : null
    return (await structure(spec.smiles, { hiGroup })).svg
  }
  const n = spec.items.length
  const cols = n === 4 ? 2 : n
  const rows = Math.ceil(n / cols)
  const W = cols * CELL_W
  const H = rows * (CELL_H + LABEL_H)
  const parts = []
  for (let i = 0; i < n; i++) {
    if (i >= view.shown) continue // not drawn yet: its cell stays empty, the layout does not move
    const it = spec.items[i]
    const x = (i % cols) * CELL_W
    const y = Math.floor(i / cols) * (CELL_H + LABEL_H)
    const lit = i === view.hi
    if (lit) parts.push(`<rect x="${x + 8}" y="${y + 8}" width="${CELL_W - 16}" height="${CELL_H + LABEL_H - 16}" rx="14" fill="${HI_FILL}" stroke="${HI}" stroke-width="3"/>`)
    // Each structure is a nested <svg>, moved into its cell by a translate (resvg
    // ignores x/y on a nested <svg>, which stacked every structure in the first cell).
    let inner = (await structure(it.smiles, { size: [CELL_W, CELL_H] })).svg.replace(/^<\?xml[^>]*>\s*/, '')
    // On the lit cell the structure's own white background would hide the highlight.
    if (lit) inner = inner.replace(/(<rect style='opacity:1\.0;fill:)#FFFFFF/, '$1none')
    parts.push(`<g transform="translate(${x},${y})">${inner}</g>`)
    if (it.label) {
      const t = String(it.label).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      parts.push(`<text x="${x + CELL_W / 2}" y="${y + CELL_H + 22}" text-anchor="middle" font-family="${FONT}" font-size="20" font-weight="600" fill="${lit ? HI_INK : INK}">${t}</text>`)
    }
  }
  // Thin dividers between the structures so each reads as its own picture.
  for (let c = 1; c < cols; c++) parts.push(`<line x1="${c * CELL_W}" y1="16" x2="${c * CELL_W}" y2="${H - 16}" stroke="#E1E5EC" stroke-width="2"/>`)
  for (let r = 1; r < rows; r++) parts.push(`<line x1="16" y1="${r * (CELL_H + LABEL_H)}" x2="${W - 16}" y2="${r * (CELL_H + LABEL_H)}" stroke="#E1E5EC" stroke-width="2"/>`)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="white"/>${parts.join('')}</svg>`
}

// ── Vega-Lite: function graph ─────────────────────────────────────────────────────
const N = 241
function sample(spec) {
  const rows = []
  const allY = []
  spec.functions.forEach((f, idx) => {
    const fn = compile(f.expr)
    for (let i = 0; i < N; i++) {
      const x = spec.xMin + ((spec.xMax - spec.xMin) * i) / (N - 1)
      const y = fn(x)
      rows.push({ x: +x.toFixed(6), y: Number.isFinite(y) ? y : null, f: f.label, idx })
      if (Number.isFinite(y)) allY.push(y)
    }
  })
  if (allY.length < N / 4) throw new Error('the function is undefined on most of the range')
  let yMin = spec.yMin; let yMax = spec.yMax
  if (!(Number.isFinite(yMin) && Number.isFinite(yMax))) {
    // Robust range: ignore the far tails (tan x, 1/x shoot to infinity near a pole).
    const ys = allY.slice().sort((a, b) => a - b)
    const lo = ys[Math.floor(ys.length * 0.03)]; const hi = ys[Math.ceil(ys.length * 0.97) - 1]
    const pad = (hi - lo || 1) * 0.12
    yMin = lo - pad; yMax = hi + pad
    if (yMin > 0 && yMin < (yMax - yMin) * 0.5) yMin = 0 // show the x-axis when it is close
    if (yMax < 0 && -yMax < (yMax - yMin) * 0.5) yMax = 0
  }
  // Outside the window → a gap in the line (never a vertical streak across a pole).
  const span = yMax - yMin
  for (const r of rows) if (r.y != null && (r.y < yMin - span || r.y > yMax + span)) r.y = null
  return { rows, yMin, yMax }
}

// The axes, grid and legend never change between frames; only which curves are drawn
// (strokeOpacity) and which is highlighted (thicker) do — so nothing on the graph moves.
async function graphSvg(spec, view = FULL) {
  const { vega, vl } = await vegaLibs()
  const { rows, yMin, yMax } = sample(spec)
  const x = { field: 'x', type: 'quantitative', title: 'x', scale: { domain: [spec.xMin, spec.xMax], nice: false, zero: false } }
  const y = { field: 'y', type: 'quantitative', title: 'y', scale: { domain: [yMin, yMax], nice: false, zero: false } }
  const layers = []
  if (yMin < 0 && yMax > 0) layers.push({ data: { values: [{ y: 0 }] }, mark: { type: 'rule', color: SOFT, strokeWidth: 1.4 }, encoding: { y: { field: 'y', type: 'quantitative' } } })
  if (spec.xMin < 0 && spec.xMax > 0) layers.push({ data: { values: [{ x: 0 }] }, mark: { type: 'rule', color: SOFT, strokeWidth: 1.4 }, encoding: { x: { field: 'x', type: 'quantitative' } } })
  const many = spec.functions.length > 1
  const shown = Number.isFinite(view.shown) ? view.shown : spec.functions.length
  layers.push({
    data: { values: rows },
    mark: { type: 'line', clip: true, invalid: 'break-paths-show-domains', ...(many ? {} : { color: view.hi === 0 ? HI : BLUE }) },
    encoding: {
      x, y,
      detail: { field: 'idx', type: 'nominal' },
      strokeOpacity: { condition: { test: `datum.idx < ${shown}`, value: 1 }, value: 0 },
      strokeWidth: { condition: { test: `datum.idx == ${view.hi}`, value: 5.5 }, value: 3 },
      ...(many ? { color: { field: 'f', type: 'nominal', title: null, scale: { domain: spec.functions.map((f) => f.label), range: [BLUE, '#E0623A', '#2E9E6B'] }, legend: {
        orient: 'top', labelFontSize: 15, symbolStrokeWidth: 3, labelLimit: 600,
        // Long labels ("2 zeroes at x = −1 and x = 1") get a line each instead of "…".
        ...(spec.functions.some((f) => f.label.length > 16) ? { direction: 'vertical' } : {}),
      } } } : {}),
    },
  })
  const vlSpec = {
    width: 460, height: 320, background: 'white', padding: 12,
    config: { font: FONT, axis: { labelFontSize: 13, titleFontSize: 15, gridColor: '#E6E9EF', domainColor: SOFT, tickColor: SOFT, labelColor: INK, titleColor: INK }, view: { stroke: '#D5DAE3' } },
    layer: layers,
  }
  const v = new vega.View(vega.parse(vl.compile(vlSpec).spec), { renderer: 'none' })
  try { return await v.toSVG() } finally { v.finalize() }
}

// ── parts ─────────────────────────────────────────────────────────────────────────
// { parts: [{ label, keys }], build } — `build`: parts appear one by one (flow, cycle,
// tree, a row of molecules, curves); otherwise the picture is whole from the start and
// parts are only highlighted (a single molecule's functional groups).
async function planDiagram(spec) {
  let labels = []
  let build = true
  let extraKeys = []
  switch (spec.kind) {
    case 'flow': case 'cycle': labels = spec.steps.slice(); break
    case 'tree': {
      const tp = treeParts(spec.root)
      labels = tp.map((p) => p.label)
      // A group of children also answers to its parent's name ("the types of mixtures").
      extraKeys = tp.map((p) => (p.under ? [p.under.toLowerCase()] : []))
      break
    }
    case 'graph': labels = spec.functions.map((f) => f.label); extraKeys = spec.functions.map((f) => [f.expr.toLowerCase()]); break
    case 'molecule':
      if (Array.isArray(spec.items)) labels = spec.items.map((i) => i.label || '')
      else {
        build = false
        const { groups } = await structure(spec.smiles)
        return { build, parts: groups.slice(0, MAX_PARTS).map((g) => ({ label: g.label, keys: g.keys })) }
      }
      break
    default: break
  }
  const keys = keysFor(labels)
  const parts = labels.map((label, i) => ({ label, keys: [...new Set([...keys[i], ...(extraKeys[i] || [])])] }))
  if (parts.length > MAX_PARTS) {
    // Too many to build one by one: the rest arrive together as the last part.
    const head = parts.slice(0, MAX_PARTS - 1)
    const rest = parts.slice(MAX_PARTS - 1)
    head.push({ label: rest.map((p) => p.label).join(' · '), keys: rest.flatMap((p) => p.keys) })
    return { build, parts: head, merged: MAX_PARTS - 1 }
  }
  return { build, parts }
}

// Frame number for a view (see the top of the file). In a build diagram the last build
// frame is also "the whole picture with the last part lit", so that one is not stored twice.
function frameIndex(P, { shown, hi }, build = true) {
  if (hi < 0) return 0
  if (build && (shown === hi + 1 || (hi === P - 1 && !Number.isFinite(shown)))) return hi + 1
  return P + hi + 1
}

// The view a frame number stands for.
function viewFor(P, index) {
  if (index === 0) return FULL
  if (index <= P) return { shown: index, hi: index - 1 }
  return { shown: Infinity, hi: index - P - 1 }
}

// ── SVG → PNG ─────────────────────────────────────────────────────────────────────
let Resvg = null
function toPng(svg) {
  Resvg ||= require('@resvg/resvg-js').Resvg
  const m = /<svg[^>]*\bwidth="([\d.]+)(pt|px)?"/.exec(svg) || /<svg[^>]*\bwidth='([\d.]+)(pt|px)?'/.exec(svg)
  const w = m ? Number(m[1]) * (m[2] === 'pt' ? 4 / 3 : 1) : 600
  // About 2× the drawing's own size (sharp on phones, zoomable), within sane bounds.
  const target = Math.round(Math.min(1600, Math.max(800, w * 2)))
  const r = new Resvg(svg, {
    background: 'white',
    fitTo: { mode: 'width', value: target },
    font: { fontFiles: FONT_FILES, loadSystemFonts: false, defaultFontFamily: FONT, sansSerifFamily: FONT, serifFamily: FONT, monospaceFamily: FONT },
  })
  const img = r.render()
  return { png: img.asPng(), width: img.width, height: img.height }
}

// A tree's / flow's hidden part index has to map from the plan back to the spec when
// parts were merged (more than MAX_PARTS): every original part past the cut shares
// the last plan part.
function specView(plan, view) {
  if (!plan.merged) return view
  const cut = plan.merged
  const shown = view.shown > cut ? Infinity : view.shown
  // The merged last part lights every original part from the cut on.
  return view.hi >= cut ? { shown, hi: -1, hiFrom: cut } : { shown, hi: view.hi }
}

async function diagramSvg(spec, view = FULL, plan = null) {
  switch (spec.kind) {
    case 'flow': case 'cycle': case 'tree': return graphvizSvg(spec, plan ? specView(plan, view) : view)
    case 'molecule': return moleculeSvg(spec, view, plan)
    case 'graph': return graphSvg(spec, view)
    default: throw new Error(`unknown diagram kind ${spec.kind}`)
  }
}

async function renderDiagram(spec) {
  return toPng(await diagramSvg(spec))
}

// Every frame of a diagram. Frame 0 first; the build frames only for build diagrams.
async function renderAllFrames(spec) {
  const plan = await planDiagram(spec)
  const P = plan.parts.length
  const indices = [0]
  if (P > 0) {
    if (plan.build) for (let k = 1; k <= P; k++) indices.push(k)
    for (let j = 0; j < P; j++) {
      // In a build diagram the last build frame IS "whole picture, last part lit".
      if (plan.build && j === P - 1) continue
      indices.push(P + j + 1)
    }
  }
  const frames = []
  let size = null
  for (const index of indices) {
    const { png, width, height } = toPng(await diagramSvg(spec, viewFor(P, index), plan))
    if (!size) size = { width, height }
    frames.push({ index, png })
  }
  return { parts: plan.parts, build: plan.build, frames, ...size }
}

module.exports = { renderDiagram, renderAllFrames, planDiagram, diagramSvg, dotFor, sample, frameIndex, viewFor, keysFor, RENDER_VERSION, FULL }
