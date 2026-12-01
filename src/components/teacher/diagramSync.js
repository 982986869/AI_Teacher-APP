// diagramSync.js — which frame of a drawn diagram the board shows on each spoken beat.
//
// The server draws a diagram as FRAMES (server/src/services/diagrams/render.js):
//   0          the finished picture, nothing highlighted
//   1..P       "build" frames: parts 1..k drawn, part k highlighted (build diagrams only)
//   P+1..2P    the whole picture with part j highlighted
// (In a build diagram the last build frame doubles as "whole picture, last part lit".)
//
// Here we read her lines: when a line names a part (its label, or one of the words
// only that part has), that part is drawn and lit — so the board builds the diagram
// in step with her voice. If her lines hardly name the parts, the parts are drawn
// evenly across the lines instead, so the board never stalls. Pure and RN-free: the
// Teaching Director calls it, and node tests run it.

// Same numbering as the server's frameIndex().
export function frameIndex(P, shown, hi, build = true) {
  if (hi < 0) return 0;
  if (build && (shown === hi + 1 || (hi === P - 1 && shown >= P))) return hi + 1;
  return P + hi + 1;
}

const norm = (s) => ` ${String(s || '').toLowerCase().replace(/[‐-―−]/g, '-').replace(/[^a-z0-9₀-₉+=≡\-\s]/g, ' ').replace(/\s+/g, ' ').trim()} `;

// Parts a line names, in the order she names them. A key matches as whole words, and
// its last word by its stem, so "evaporates", "evaporated" and "evaporation" all name
// the Evaporation box.
const SUFFIX = /(ations?|ions?|ings?|ed|es|s)$/;
const stemOf = (k) => { const cut = k.replace(SUFFIX, ''); return cut.length >= 5 ? cut : k; };

export function partsNamed(text, parts) {
  const t = norm(text);
  const list = (parts || []).map((p) => (p && Array.isArray(p.keys) && p.keys.length ? p.keys : [p && p.label])
    .filter(Boolean).map((k) => norm(k).trim()).filter((k) => k.length >= 3));
  // A one-word key whose stem another part shares ("ocean" / "oceans") names neither.
  const owners = new Map();
  list.forEach((keys, j) => keys.forEach((k) => {
    if (k.includes(' ')) return;
    const st = stemOf(k);
    if (!owners.has(st)) owners.set(st, new Set());
    owners.get(st).add(j);
  }));
  const hits = [];
  list.forEach((keys, j) => {
    let at = -1;
    for (const kk of keys) {
      const stem = stemOf(kk);
      if (!kk.includes(' ') && owners.get(stem) && owners.get(stem).size > 1) continue;
      const re = new RegExp(`\\s${escapeRe(stem)}[a-z]{0,6}\\s`);
      const m = re.exec(t);
      if (m && (at < 0 || m.index < at)) at = m.index;
    }
    if (at >= 0) hits.push({ j, at });
  });
  return hits.sort((a, b) => a.at - b.at).map((h) => h.j);
}

function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

// says: the beat lines in order. figure: { parts, build }. → one frame number per beat.
export function diagramFrames(says, figure) {
  const parts = (figure && Array.isArray(figure.parts)) ? figure.parts : [];
  const P = parts.length;
  const n = (says || []).length;
  if (!P || !n) return (says || []).map(() => 0);
  const build = figure.build !== false;
  const named = says.map((s) => partsNamed(s, parts));
  const covered = new Set(named.flat());

  if (!build) {
    // The picture is whole from the start; a named part lights while she talks about
    // it, and stays lit until she names another one.
    let lit = -1;
    return named.map((js) => {
      if (js.length) lit = js[js.length - 1];
      return frameIndex(P, P, lit, false);
    });
  }

  // Follow her words when they name at least half the parts; otherwise draw evenly.
  const byWords = covered.size >= Math.ceil(P / 2);
  // With words, plan the whole scene first (all her lines are known): the line on
  // which each part appears. Parts appear in the diagram's order; a part appears on
  // the first line that names it AFTER the part before it has appeared (so a box she
  // mentions early, out of order, waits for its turn); a part she never names appears
  // with the next part she does name; the first part is up from the first line.
  const appear = byWords ? planAppear(named, P, n) : null;
  let shown = 0;
  let lit = -1;
  return named.map((js, i) => {
    const last = i === n - 1;
    if (byWords) {
      const before = shown;
      shown = appear.filter((a) => a <= i).length;
      const namedShown = js.filter((j) => j < shown);
      if (namedShown.length) lit = namedShown[namedShown.length - 1]; // the part she is naming
      else if (shown > before) lit = shown - 1;                        // what just appeared
    } else {
      // Evenly from the first part on the first line to the last part on the last
      // line — but a line that does name a later part draws up to it right away.
      const even = n > 1 ? 1 + Math.round((i * (P - 1)) / (n - 1)) : P;
      const fresh = js.filter((j) => j >= shown);
      const target = Math.max(even, fresh.length ? Math.min(...fresh) + 1 : 0);
      if (target > shown) { shown = Math.min(P, target); lit = shown - 1; }
      else if (js.length) lit = Math.min(js[js.length - 1], shown - 1);
    }
    // The scene ends on the whole diagram.
    if (last && shown < P) return 0;
    // Mid-build only the newest part can be lit (that is the frame there is); pointing
    // back at an earlier part shows once the whole diagram is up.
    if (shown < P) return shown;
    return frameIndex(P, P, lit, true);
  });
}

// appear[j] = the line on which part j appears (see diagramFrames). Never decreasing.
function planAppear(named, P, n) {
  const mentions = Array.from({ length: P }, () => []);
  named.forEach((js, i) => js.forEach((j) => { if (!mentions[j].includes(i)) mentions[j].push(i); }));
  const appear = new Array(P).fill(null);
  let prev = 0;
  for (let j = 0; j < P; j += 1) {
    if (j === 0) { appear[0] = 0; continue; }
    const m = mentions[j].find((i) => i >= prev);
    if (m != null) { appear[j] = m; prev = m; }
  }
  // Unnamed parts (or named only before their turn): with the next part that has a line.
  let next = n - 1;
  for (let j = P - 1; j >= 0; j -= 1) {
    if (appear[j] == null) appear[j] = next; else next = appear[j];
  }
  for (let j = 1; j < P; j += 1) appear[j] = Math.max(appear[j], appear[j - 1]);
  return appear;
}

// Every frame a diagram has (for prefetching), in the order they are first needed.
export function diagramFrameList(figure) {
  const P = (figure && Array.isArray(figure.parts)) ? figure.parts.length : 0;
  if (!P) return [0];
  const build = figure.build !== false;
  const out = [];
  if (build) for (let k = 1; k <= P; k += 1) out.push(k);
  out.push(0);
  for (let j = 0; j < P; j += 1) {
    if (build && j === P - 1) continue;
    out.push(P + j + 1);
  }
  return out;
}
