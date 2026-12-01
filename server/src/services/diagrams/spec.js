'use strict'
// The short diagram description the AI may add to a lesson slide ("diagram": {...}),
// cleaned into a spec the renderers can draw — or null. Pure and synchronous, so the
// lesson validator can call it. Anything thin, oversized or malformed is dropped: the
// slide then keeps its ordinary board, and no broken drawing ever reaches a student.
//
// Kinds (v1):
//   flow     { title, steps: string[2..8], arrows?: string[] }      one step leads to the next
//   cycle    { title, steps: string[3..8], arrows?: string[] }      ...and the last back to the first
//   tree     { title, root: string, children: node[] }             a classification / hierarchy
//            node = string | { label, children?: node[] }          (depth ≤ 3, ≤ 24 boxes)
//   molecule { title, name | smiles }                               a structure, drawn by RDKit (a known name → our exact SMILES)
//   graph    { title, functions: [{ expr, label? }] (1..3), xMin, xMax, yMin?, yMax? }

const { compile } = require('./mathExpr')
const { lookup: lookupMolecule, MOLECULES } = require('./molecules')

const KINDS = ['flow', 'cycle', 'tree', 'molecule', 'graph']

// One structure: a known name ("glucose") wins — its SMILES comes from our checked list,
// not from SMILES the AI wrote. Otherwise SMILES characters only; RDKit is the real check
// later (an unparsable one is dropped).
const SMILES_RE = /^[A-Za-z0-9@+\-[\]()=#$%/\\.:*]+$/
function oneSmiles(name, smiles, title) {
  const known = lookupMolecule(name) || lookupMolecule(title)
  const s = known || (typeof smiles === 'string' ? smiles.trim() : '')
  return s && s.length <= 200 && SMILES_RE.test(s) ? s : null
}
// The plain name of a structure from our list ("CCO" → "ethanol"), or ''.
function nameOf(smiles) {
  const hit = Object.entries(MOLECULES).find(([, s]) => s === smiles)
  return hit ? hit[0] : ''
}
const LABEL_MAX = 48
const ARROW_MAX = 28
const TITLE_MAX = 90

// Whitespace collapsed; an over-long text is cut at a word boundary with "…", never
// mid-word ("…zeroes at x = 1 and x = " reads like a bug on the board).
const clean = (v, max) => {
  if (typeof v !== 'string') return ''
  const s = v.replace(/\s+/g, ' ').trim()
  if (s.length <= max) return s
  const cut = s.slice(0, max - 1)
  const sp = cut.lastIndexOf(' ')
  return `${(sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,;:–—-]+$/, '')}…`
}

function normalizeDiagramSpec(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return null
  const kind = clean(d.kind || d.type, 20).toLowerCase()
  if (!KINDS.includes(kind)) return null
  // A molecule may be given by name alone ("molecule: glucose"): the name is its title.
  const title = clean(d.title, TITLE_MAX) || (kind === 'molecule' ? clean(d.name, TITLE_MAX).replace(/^./, (c) => c.toUpperCase()) : '')
  if (!title) return null

  switch (kind) {
    case 'flow':
    case 'cycle': {
      const steps = Array.isArray(d.steps) ? d.steps.map((s) => clean(s, LABEL_MAX)).filter(Boolean) : []
      const min = kind === 'cycle' ? 3 : 2
      if (steps.length < min || steps.length > 8) return null
      if (new Set(steps.map((s) => s.toLowerCase())).size !== steps.length) return null
      const nArrows = kind === 'cycle' ? steps.length : steps.length - 1
      const arrows = Array.isArray(d.arrows) ? d.arrows.slice(0, nArrows).map((a) => clean(a, ARROW_MAX)) : []
      while (arrows.length && arrows.length < nArrows) arrows.push('')
      return { kind, title, steps, ...(arrows.some(Boolean) ? { arrows } : {}) }
    }
    case 'tree': {
      let count = 0
      const node = (n, depth) => {
        if (count >= 24 || depth > 3) return null
        const label = clean(typeof n === 'string' ? n : n && n.label, LABEL_MAX)
        if (!label) return null
        count++
        const kids = n && typeof n === 'object' && Array.isArray(n.children) ? n.children : []
        const children = kids.map((k) => node(k, depth + 1)).filter(Boolean)
        return children.length ? { label, children } : { label }
      }
      const root = node({ label: d.root, children: d.children }, 0)
      if (!root || !root.children || root.children.length < 2) return null
      return { kind, title, root }
    }
    case 'molecule': {
      // 2 to 4 structures side by side ("ethane vs ethene", the isomers of butane): any of
      // names[] / molecules[] / smiles[] given as a list. Each is checked like a single one.
      const list = [d.names, d.molecules, d.smiles].find((v) => Array.isArray(v))
      if (list) {
        const items = []
        for (const m of list.slice(0, 4)) {
          const it = typeof m === 'string'
            ? (lookupMolecule(m) ? { name: m } : { smiles: m })
            : (m && typeof m === 'object' ? m : null)
          const smiles = it && oneSmiles(it.name, it.smiles)
          if (!smiles) return null // one bad structure → no picture rather than a half-right one
          const label = clean(it.label || it.name, 28) || nameOf(smiles)
          items.push({ smiles, label: label.replace(/^./, (c) => c.toUpperCase()) })
        }
        if (items.length < 2) return items.length === 1 ? { kind, title, smiles: items[0].smiles } : null
        return { kind, title, items }
      }
      const smiles = oneSmiles(d.name, d.smiles, d.title)
      return smiles ? { kind, title, smiles } : null
    }
    case 'graph': {
      const fns = Array.isArray(d.functions) ? d.functions : (d.expr ? [{ expr: d.expr, label: d.label }] : [])
      const functions = []
      for (const f of fns.slice(0, 3)) {
        const expr = clean(f && f.expr, 120)
        if (!expr) continue
        try { compile(expr) } catch { continue }
        functions.push({ expr, label: clean(f.label, 44) || `y = ${expr.replace(/^.*=/, '').trim()}` })
      }
      if (!functions.length) return null
      const num = (v) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN)
      let xMin = num(d.xMin); let xMax = num(d.xMax)
      if (!Number.isFinite(xMin) || !Number.isFinite(xMax)) { xMin = -5; xMax = 5 }
      if (xMax <= xMin || xMax - xMin > 1000) return null
      const out = { kind, title, functions, xMin, xMax }
      const yMin = num(d.yMin); const yMax = num(d.yMax)
      if (Number.isFinite(yMin) && Number.isFinite(yMax) && yMax > yMin) { out.yMin = yMin; out.yMax = yMax }
      return out
    }
    default:
      return null
  }
}

module.exports = { normalizeDiagramSpec, KINDS }
