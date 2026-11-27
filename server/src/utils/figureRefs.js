'use strict'
// Which NCERT figures a piece of textbook text refers to ("Fig. 6.1", "Figure 6.2 (a)",
// "Figs. 9.3 and 9.4"). One module, used by the figure seed (to give each figure its
// home topic) and by loadSource (to hand a lesson the figures its topics mention), so
// the two can never disagree.

const REF_RE = /\bFig(?:ure)?s?\.?\s*(\d{1,2}\.\d{1,2})(?!\d)((?:\s*(?:,|and|&)\s*(?:\(?[a-z]\)\s*)?\d{1,2}\.\d{1,2}(?!\d))*)/gi
const NUM_RE = /\d{1,2}\.\d{1,2}(?!\d)/g

// Figure numbers mentioned in `text`, in order of first mention, without repeats.
function figureRefs(text) {
  const out = []
  const seen = new Set()
  if (typeof text !== 'string' || !text) return out
  for (const m of text.matchAll(REF_RE)) {
    const nums = [m[1], ...((m[2] || '').match(NUM_RE) || [])]
    for (const n of nums) {
      if (!seen.has(n)) { seen.add(n); out.push(n) }
    }
  }
  return out
}

// topics: [{ number, text }] in book order. Returns Map(figureNumber → topic number of
// the FIRST topic that mentions it): a figure belongs where the book introduces it.
function homeTopics(topics) {
  const home = new Map()
  for (const t of topics || []) {
    for (const n of figureRefs(t.text)) if (!home.has(n)) home.set(n, t.number)
  }
  return home
}

module.exports = { figureRefs, homeTopics }

// "Figure 9.3" alone → `Figure 9.3 (the book says: "…sentence that mentions it…")`.
// A caption with words of its own is returned unchanged. `texts` are the topic texts in
// book order; the first sentence that refers to the figure wins.
function describeFigure(caption, number, texts) {
  const cap = String(caption || '').replace(/\s+/g, ' ').trim()
  const words = cap.replace(/^Fig(?:ure)?s?\.?\s*\d{1,2}\.\d{1,2}\.?\s*/i, '').replace(/^\(?[a-z]{1,4}\)\s*/i, '').trim()
  if (words.length >= 4 || !number) return cap
  for (const text of texts || []) {
    if (typeof text !== 'string') continue
    // PDF text repeats captions as runs ("Figure 9.4 Figure 9.4 … (b) (a)"): drop them so
    // the sentence found is the book's prose, not caption debris.
    const flat = text.replace(/\s+/g, ' ')
      .replace(/(?:\(?[a-z]{1,4}\)\s*)*(?:\bFig(?:ure)?\.?\s*\d{1,2}\.\d{1,2}\s*(?:\(?[a-z]{1,4}\)\s*)*){2,}/gi, ' ')
      .replace(/\s+/g, ' ')
    for (const m of flat.matchAll(REF_RE)) {
      const nums = [m[1], ...((m[2] || '').match(NUM_RE) || [])]
      if (!nums.includes(number)) continue
      const from = Math.max(flat.lastIndexOf('. ', m.index) + 2, flat.lastIndexOf('? ', m.index) + 2, m.index - 160, 0)
      // The sentence ends at the first full stop AFTER the reference ("Fig." has its own).
      const after = m.index + m[0].length
      const endDot = flat.slice(after).search(/[.?](\s|$)/)
      const to = Math.min(endDot >= 0 ? after + endDot + 1 : flat.length, m.index + 220)
      let start = from
      // "This is illustrated in Fig. 9.3." says nothing alone: take the sentence before too.
      if (to - from < 70) {
        const prev = flat.lastIndexOf('. ', Math.max(0, from - 3))
        start = Math.max(prev >= 0 ? prev + 2 : 0, from - 220)
      }
      const sentence = flat.slice(start, to).trim()
      if (sentence) return `${cap} (the book says: "${sentence}")`
    }
  }
  return cap
}

module.exports.describeFigure = describeFigure
