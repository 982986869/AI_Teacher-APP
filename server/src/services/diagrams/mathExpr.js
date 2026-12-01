'use strict'
// A tiny, safe maths-expression compiler for lesson graphs ("x^2 - 2*x + 1",
// "sin(x)", "2^x", "1/x"). The AI writes the expression; we NEVER eval it. Only
// numbers, x, + - * / ^, parentheses, a fixed list of functions and the constants
// pi and e are accepted; anything else throws, and the slide simply has no graph.
//
// compile(expr) → (x) => number (NaN where undefined, e.g. 1/0 or sqrt(-1)).

const FUNCS = {
  sin: Math.sin, cos: Math.cos, tan: Math.tan,
  asin: Math.asin, acos: Math.acos, atan: Math.atan,
  sqrt: Math.sqrt, abs: Math.abs, exp: Math.exp,
  ln: Math.log, log: Math.log10, // school "log" is base 10
  floor: Math.floor, ceil: Math.ceil,
}
const CONSTS = { pi: Math.PI, e: Math.E }
const MAX_LEN = 120

function tokenize(src) {
  const s = String(src)
    .replace(/[−–]/g, '-').replace(/[×·]/g, '*').replace(/÷/g, '/')
    .replace(/π/g, 'pi').replace(/²/g, '^2').replace(/³/g, '^3')
    .replace(/√/g, 'sqrt')
  const out = []
  let i = 0
  while (i < s.length) {
    const c = s[i]
    if (/\s/.test(c)) { i++; continue }
    if (/[0-9.]/.test(c)) {
      const m = /^\d*\.?\d+(?:e[+-]?\d+)?|^\d+\.?/i.exec(s.slice(i))
      if (!m) throw new Error(`bad number at ${i}`)
      out.push({ t: 'num', v: Number(m[0]) }); i += m[0].length; continue
    }
    if (/[a-z]/i.test(c)) {
      const m = /^[a-z]+/i.exec(s.slice(i))[0].toLowerCase()
      out.push({ t: 'id', v: m }); i += m.length; continue
    }
    if ('+-*/^(),'.includes(c)) { out.push({ t: c }); i++; continue }
    throw new Error(`unexpected "${c}"`)
  }
  return out
}

// Recursive descent. Grammar (lowest → highest):
//   sum   := prod (('+'|'-') prod)*
//   prod  := unary (('*'|'/') unary | implicit-multiply unary)*
//   unary := '-' unary | '+' unary | power
//   power := atom ('^' unary)?            (right-assoc, so 2^-x and x^2^3 work)
//   atom  := num | x | const | func '(' sum ')' | '(' sum ')'
function compile(expr) {
  if (typeof expr !== 'string' || !expr.trim() || expr.length > MAX_LEN) throw new Error('empty or too long')
  // "y = x^2" / "f(x) = x^2" → the right-hand side.
  const rhs = expr.includes('=') ? expr.slice(expr.lastIndexOf('=') + 1) : expr
  const toks = tokenize(rhs)
  let p = 0
  const peek = () => toks[p]
  const take = (t) => { if (!toks[p] || toks[p].t !== t) throw new Error(`expected ${t}`); return toks[p++] }

  const startsAtom = (tk) => tk && (tk.t === 'num' || tk.t === 'id' || tk.t === '(')

  function sum() {
    let f = prod()
    while (peek() && (peek().t === '+' || peek().t === '-')) {
      const op = toks[p++].t; const a = f; const b = prod()
      f = op === '+' ? (x) => a(x) + b(x) : (x) => a(x) - b(x)
    }
    return f
  }
  function prod() {
    let f = unary()
    for (;;) {
      const tk = peek()
      if (tk && (tk.t === '*' || tk.t === '/')) {
        p++; const a = f; const b = unary()
        f = tk.t === '*' ? (x) => a(x) * b(x) : (x) => a(x) / b(x)
      } else if (startsAtom(tk)) { // 2x, 3sin(x), (x+1)(x-1)
        const a = f; const b = power()
        f = (x) => a(x) * b(x)
      } else return f
    }
  }
  function unary() {
    const tk = peek()
    if (tk && tk.t === '-') { p++; const a = unary(); return (x) => -a(x) }
    if (tk && tk.t === '+') { p++; return unary() }
    return power()
  }
  function power() {
    const base = atom()
    if (peek() && peek().t === '^') { p++; const ex = unary(); return (x) => Math.pow(base(x), ex(x)) }
    return base
  }
  function atom() {
    const tk = toks[p++]
    if (!tk) throw new Error('unexpected end')
    if (tk.t === 'num') { const v = tk.v; return () => v }
    if (tk.t === '(') { const f = sum(); take(')'); return f }
    if (tk.t === 'id') {
      if (tk.v === 'x') return (x) => x
      if (Object.prototype.hasOwnProperty.call(CONSTS, tk.v)) { const v = CONSTS[tk.v]; return () => v }
      if (Object.prototype.hasOwnProperty.call(FUNCS, tk.v)) {
        const fn = FUNCS[tk.v]
        // sin x (no brackets) → sin(x); sin(x)
        if (peek() && peek().t === '(') { p++; const a = sum(); take(')'); return (x) => fn(a(x)) }
        const a = power(); return (x) => fn(a(x))
      }
      throw new Error(`unknown name "${tk.v}"`)
    }
    throw new Error(`unexpected "${tk.t}"`)
  }

  const f = sum()
  if (p !== toks.length) throw new Error('trailing input')
  return (x) => {
    const y = f(x)
    return Number.isFinite(y) ? y : NaN
  }
}

module.exports = { compile }
