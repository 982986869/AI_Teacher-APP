#!/usr/bin/env python
"""Crop the captioned NCERT figures of a chapter into PNGs (offline, developer machine).

    python -I -X utf8 scripts/textbooks/figures.py --book jesc1 [--chapter 6]

Reads data/textbooks/pdf/<code>NN.pdf. Writes
  data/textbooks/figures/<code>/chNN/fig_<num>_p<page>_<idx>.png   (gitignored, like the PDFs)
  data/textbooks/class<N>/<code>/chNN.figures.json                 (committed, reviewed by hand)

NCERT figures are vector drawings, so a figure is a rendered clip of the page: the
region is grown upward from its caption through drawing atoms and short labels, never
through body text. See docs/superpowers/specs/2026-10-31-textbook-figures-design.md.

Review: every entry starts "status": "pending". A reviewer sets it to "approved" or
"rejected", or gives it "handClip": [x0, y0, x1, y1] (PDF points; add "keepText": true if the
clip must keep text the script would paint out) and re-runs the chapter, then sets
"reviewed": true on the file. A re-run keeps status, handClip, keepText and note of the
entries it finds again (matched by number + panel + page). A chapter marked reviewed is
skipped unless --force, so a later change to the rules never silently changes an
approved crop; after applying a review with trims, run the chapter with --force once to
render the hand clips (same rules, same session).
"""
import argparse
import json
import os
import re
import sys
from collections import Counter

import fitz  # PyMuPDF

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER = os.path.abspath(os.path.join(HERE, "..", ".."))
PDF_DIR = os.path.join(SERVER, "data", "textbooks", "pdf")
FIG_DIR = os.path.join(SERVER, "data", "textbooks", "figures")

CAPTION_RE = re.compile(r"^(Fig(?:ure)?\.?)\s*(\d{1,2}\.\d{1,2})\b\s*(.*)$", re.I)  # Class 12 Physics prints "FIGURE 1.1"
TABLE_RE = re.compile(r"^Table\s*\d{1,2}\.\d{1,2}(?!\d)")
PANEL_RE = re.compile(r"^\(?([a-z]{1,4}|[ivx]{1,4})\)$")
STYLED_FACE_RE = re.compile(r"bold|italic|demi|black|heavy|oblique", re.I)
DPI = 200
SEED_BAND = 40      # pt above the caption where the figure's bottom must sit
REACH = 160         # pt sideways beyond the caption (captions are narrower than figures)
GAP = 8             # pt: atoms this close to the region join it
PANEL_GAP = 30      # pt: a sibling panel (a)/(b) stacked or side by side may sit this far away
PAD = 6             # pt around the region


def load_manifest():
    with open(os.path.join(HERE, "books.json"), encoding="utf-8") as f:
        return json.load(f)


def R(b):
    return fitz.Rect(b)


def page_lines(page):
    """Text lines with bbox, size, face; overlapping duplicate copies collapsed."""
    out, seen = [], set()
    for b in page.get_text("dict")["blocks"]:
        for l in b.get("lines", []):
            spans = [s for s in l["spans"] if s["text"].strip()]
            if not spans:
                continue
            text = re.sub(r"[\x00-\x1f\x7f]+", " ", "".join(s["text"] for s in l["spans"]))
            text = re.sub(r"\s+", " ", text).strip()
            r = R(l["bbox"])
            key = (text, round(r.y0 / 3), round(r.x0 / 3))
            if key in seen:
                continue
            seen.add(key)
            out.append({
                "text": text, "rect": r,
                "size": round(max(s["size"] for s in spans), 1),
                "styled": any(STYLED_FACE_RE.search(s["font"]) or (s["flags"] & 18) for s in spans),
            })
    return out


def body_size(doc_lines):
    sizes = Counter()
    for pl in doc_lines:
        for ln in pl:
            sizes[ln["size"]] += len(ln["text"])
    return sizes.most_common(1)[0][0]


def classify(pl, body, W, H):
    """Split a page's lines into captions, barriers (body/headings) and labels."""
    head_y, foot_y = 0.07 * H, 0.905 * H
    captions, barriers, labels = [], [], []
    for ln in pl:
        r, t, sz = ln["rect"], ln["text"], ln["size"]
        if r.y1 < head_y or r.y0 > foot_y:
            continue
        m = CAPTION_RE.match(t)
        if m and (sz < body - 0.3 or (len(t) <= 20 and ln["styled"])) and not continues_paragraph(ln, pl):
            captions.append({**ln, "number": m.group(2)})
            continue
        if (sz >= body - 0.3 and len(t) > 12) or (sz >= 0.8 * body and len(t) > 25) or (sz > body + 0.5 and len(t) > 3):
            barriers.append(ln)
        # Body-size text joins a figure only as a point name ("A", "45°"): longer short
        # lines at body size are formula pieces ("CaCO3(s)"), not labels.
        elif (sz < body - 0.3 and len(t) <= 25) or PANEL_RE.match(t) or len(t) <= 4:
            labels.append(ln)
    captions = dedupe_captions(captions)
    join_wrapped(captions, labels, barriers, body)
    return captions, barriers, labels


def continues_paragraph(ln, pl):
    """'Fig. 1.4.' wrapped to the start of a line inside an Activity box looks like a
    caption: it is one if a longer line of the same size sits directly above it, same
    left edge, and that line is not itself a caption."""
    r = ln["rect"]
    for o in pl:
        q = o["rect"]
        if (0 <= r.y0 - q.y1 < 5 and abs(q.x0 - r.x0) < 3 and abs(o["size"] - ln["size"]) < 0.3
                and len(o["text"]) > 20 and not CAPTION_RE.match(o["text"])):
            return True
    return False


def dedupe_captions(caps):
    """Captions are drawn as several overlapping copies, some cut short: keep the longest
    of each group of same-number captions that overlap on the page."""
    keep = []
    for c in sorted(caps, key=lambda c: -len(c["text"])):
        r = c["rect"]
        if any(k["number"] == c["number"] and abs(k["rect"].y0 - r.y0) < 6
               and k["rect"].x0 - 3 <= r.x0 <= k["rect"].x1 + 3 for k in keep):
            continue
        keep.append(c)
    return sorted(keep, key=lambda c: (c["rect"].y0, c["rect"].x0))


def join_wrapped(caps, labels, barriers, body):
    """A caption wrapped onto following small lines (hanging indent) joins its caption."""
    for c in caps:
        while True:
            nxt = None
            for pool in (labels, barriers):
                for ln in pool:
                    r = ln["rect"]
                    if (0 <= r.y0 - c["rect"].y1 < 4 and c["rect"].x0 - 3 <= r.x0 <= c["rect"].x1
                            and ln["size"] <= c["size"] + 0.2 and ln["size"] < body - 0.3):
                        nxt = (pool, ln)
                        break
                if nxt:
                    break
            if not nxt:
                break
            pool, ln = nxt
            pool.remove(ln)
            c["text"] = c["text"] + " " + ln["text"]
            c["rect"] = c["rect"] | ln["rect"]


def page_atoms(page, barriers, W, H):
    """Drawing/raster atoms of the page, and the text boxes (Activity, 'Do You Know?',
    QUESTIONS panels: filled shapes holding body text). Atoms inside a box are box
    furniture (bullets, rules), not figure art, unless the figure itself sits in the box."""
    head_y, foot_y = 0.07 * H, 0.905 * H
    atoms, boxes = [], []
    centers = [((b["rect"].tl + b["rect"].br) / 2, len(b["text"])) for b in barriers]
    for d in page.get_drawings():
        r = R(d["rect"])
        if r.width >= 0.98 * W or r.width * r.height > 0.3 * W * H:
            continue
        if r.y1 < head_y or r.y0 > foot_y:
            continue
        # Long thin rules (under a running head, between sections) are page furniture.
        if r.height < 2 and r.width > 0.6 * W:
            continue
        # A text box holds prose: two or more real sentences-lines inside it. A graph
        # paper with a label like "y = 2x – 2" on it is figure art, not a box.
        if r.width > 30 and r.height > 30 and sum(1 for p, n in centers if n >= 20 and r.contains(p)) >= 2:
            if d.get("fill") is not None:
                boxes.append(r)
            continue
        if r.is_empty:
            r = fitz.Rect(r.x0 - 0.5, r.y0 - 0.5, r.x1 + 0.5, r.y1 + 0.5)
        atoms.append(r)
    for info in page.get_image_info():
        r = R(info["bbox"])
        if r.width * r.height > 0.45 * W * H:
            continue
        atoms.append(r & page.rect)
    return atoms, boxes


def outside_boxes(atoms, boxes, captions):
    """Drop atoms inside a text box that holds no caption."""
    live = [b for b in boxes if not any(b.contains(c["rect"]) for c in captions)]
    def inside(a):
        return any((a & b).get_area() > 0.7 * max(a.get_area(), 0.5) for b in live)
    return [a for a in atoms if not inside(a)], live


def merge_atoms(rects, cell=3.0):
    """Union touching atoms into cluster boxes. A dense diagram is thousands of paths, so
    atoms are painted onto a 3 pt occupancy grid and its connected cells become clusters
    (linear in page area, not quadratic in paths)."""
    if not rects:
        return []
    x_max = max(r.x1 for r in rects) + cell
    y_max = max(r.y1 for r in rects) + cell
    cols, rows = int(x_max // cell) + 2, int(y_max // cell) + 2
    occ = bytearray(cols * rows)
    for r in rects:
        c0, c1 = max(int(r.x0 // cell), 0), min(int(r.x1 // cell), cols - 1)
        r0, r1 = max(int(r.y0 // cell), 0), min(int(r.y1 // cell), rows - 1)
        # A drawing that lies off the page (negative coordinates) paints nothing; an empty
        # slice assignment would shrink the grid.
        if c1 < c0 or r1 < r0:
            continue
        for y in range(r0, r1 + 1):
            occ[y * cols + c0: y * cols + c1 + 1] = b"" * (c1 - c0 + 1)
    label = [0] * (cols * rows)
    boxes = []
    for start in range(cols * rows):
        if not occ[start] or label[start]:
            continue
        lab = len(boxes) + 1
        label[start] = lab
        stack = [start]
        x0 = x1 = start % cols
        y0 = y1 = start // cols
        while stack:
            i = stack.pop()
            x, y = i % cols, i // cols
            x0, x1, y0, y1 = min(x0, x), max(x1, x), min(y0, y), max(y1, y)
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    nx, ny = x + dx, y + dy
                    if 0 <= nx < cols and 0 <= ny < rows:
                        j = ny * cols + nx
                        if occ[j] and not label[j]:
                            label[j] = lab
                            stack.append(j)
        boxes.append(fitz.Rect(x0 * cell, y0 * cell, (x1 + 1) * cell, (y1 + 1) * cell))
    # Snap each cluster back to the exact extent of its atoms.
    exact = [None] * len(boxes)
    for r in rects:
        k = label[min(max(int(r.y0 // cell), 0), rows - 1) * cols + min(max(int(r.x0 // cell), 0), cols - 1)] - 1
        if k >= 0:
            exact[k] = exact[k] | r if exact[k] is not None else fitz.Rect(r)
    return [e if e is not None else b for e, b in zip(exact, boxes)]


def remove_decor(page):
    """Delete the full-page background and the 1894×1894 'not to be republished' watermark."""
    W, H = page.rect.width, page.rect.height
    for info in page.get_image_info(xrefs=True):
        r = R(info["bbox"])
        square_big = info["width"] > 1500 and abs(info["width"] - info["height"]) < 20
        if info["xref"] and (r.width * r.height > 0.45 * W * H or square_big):
            try:
                page.delete_image(info["xref"])
            except Exception:
                pass


def _near(c, region):
    """Joins the region: touching (GAP), or a sibling panel stacked above/below it
    (overlapping columns, gap up to PANEL_GAP) or beside it (overlapping rows)."""
    g = fitz.Rect(region.x0 - GAP, region.y0 - GAP, region.x1 + GAP, region.y1 + GAP)
    if c.intersects(g):
        return True
    xo = min(c.x1, region.x1) - max(c.x0, region.x0)
    yo = min(c.y1, region.y1) - max(c.y0, region.y0)
    if xo > 0.3 * min(c.width, region.width) and min(abs(c.y0 - region.y1), abs(region.y0 - c.y1)) <= PANEL_GAP:
        return c.height > 8 or c.width > 8
    if yo > 0.5 * min(c.height, region.height) and min(abs(c.x0 - region.x1), abs(region.x0 - c.x1)) <= PANEL_GAP:
        return c.height > 8 or c.width > 8
    return False


def grow(seeds, cands, box):
    region = fitz.Rect(seeds[0])
    for s in seeds[1:]:
        region |= s
    left = list(cands)
    members = list(seeds)
    changed = True
    while changed:
        changed = False
        rest = []
        for c in left:
            if (box.contains(c) or (c & box).get_area() > 0.6 * max(c.get_area(), 1)) and _near(c, region):
                region |= c & box
                members.append(c)
                changed = True
            else:
                rest.append(c)
        left = rest
    return region, members


def pull_back(clip, region, blockers):
    """Shrink the clip so it never crosses a body line (or the caption)."""
    for _ in range(12):
        hit = next((b for b in blockers if clip.intersects(b) and (clip & b).get_area() > 1), None)
        if not hit:
            break
        opts = []
        if hit.y1 < region.y1:
            opts.append(fitz.Rect(clip.x0, hit.y1 + 1, clip.x1, clip.y1))
        if hit.y0 > region.y0:
            opts.append(fitz.Rect(clip.x0, clip.y0, clip.x1, hit.y0 - 1))
        if hit.x1 < region.x1:
            opts.append(fitz.Rect(hit.x1 + 1, clip.y0, clip.x1, clip.y1))
        if hit.x0 > region.x0:
            opts.append(fitz.Rect(clip.x0, clip.y0, hit.x0 - 1, clip.y1))
        opts = [o for o in opts if not o.is_empty]
        if not opts:
            break
        clip = max(opts, key=lambda o: o.get_area())
    return clip


def find_region(cap, captions, barriers, labels, atoms, W, H, boxes=()):
    """Returns (clip, masks, beside): the rect to render, the text rects inside it to
    paint white (body lines / captions the figure wraps around), and whether the art was
    found beside the caption instead of above it."""
    c = cap["rect"]
    lo, hi = c.x0 - REACH, c.x1 + REACH
    # Side-by-side captions split the reach at their midpoint.
    for o in captions:
        if o is cap or abs(o["rect"].y0 - c.y0) > 15:
            continue
        mid = ((o["rect"].x0 + o["rect"].x1) / 2 + (c.x0 + c.x1) / 2) / 2
        if o["rect"].x0 > c.x0:
            hi = min(hi, mid)
        else:
            lo = max(lo, mid)
    lo, hi = max(lo, 0), min(hi, W)
    # Ceiling: the nearest barrier above that overlaps the caption itself — body text,
    # a heading, or another caption (stacked figures).
    ceil = 0.07 * H
    for b in [x["rect"] for x in barriers] + [o["rect"] for o in captions if o is not cap]:
        if b.y1 <= c.y0 + 1 and b.x1 > c.x0 + 2 and b.x0 < c.x1 - 2:
            ceil = max(ceil, b.y1)

    def framed(a):
        # Graph paper / a framed figure with its caption printed inside the frame.
        return a.contains(c) and a.get_area() > 8 * c.get_area()

    def touches_cap(a):
        # An art cluster may brush the caption's box (side captions): only a real overlap
        # of the caption counts — unless the art frames its caption.
        return (a & c).get_area() > 0.5 * c.get_area() and not framed(a)

    box = fitz.Rect(lo, ceil, hi, c.y0 + 2)
    in_box = lambda r: any((r & b).get_area() > 0.5 * max(r.get_area(), 0.5) for b in boxes)
    pool = [a for a in atoms if not touches_cap(a)] + [l["rect"] for l in labels if not l["rect"].intersects(c) and not in_box(l["rect"])]
    seeds = [a for a in pool if a.intersects(box) and (c.y0 - SEED_BAND <= a.y1 <= c.y1 or framed(a)) and a.x1 > lo and a.x0 < hi]
    if seeds:
        # Art beside a side caption may run below the caption's top line; a frame round
        # its caption runs below the caption altogether.
        box.y1 = max(box.y1, min(max(s.y1 for s in seeds), c.y1))
        fr = [s2 for s2 in seeds if framed(s2)]
        if fr:
            box.y1 = max(box.y1, max(s2.y1 for s2 in fr))
    beside = False
    if not seeds:
        # Chemistry / margin layouts: the art sits beside its caption, not above. Take
        # the nearest sizeable cluster in the caption's rows.
        box = fitz.Rect(0, max(c.y0 - 80, ceil), W, min(c.y1 + 80, 0.905 * H))
        near = [a for a in atoms if a.intersects(box) and not touches_cap(a) and a.get_area() > 150]
        if not near:
            return None, [], False

        def dist(a):
            dx = max(a.x0 - c.x1, c.x0 - a.x1, 0)
            dy = max(a.y0 - c.y1, c.y0 - a.y1, 0)
            return dx + dy
        seeds = [min(near, key=dist)]
        beside = True
    cands = [a for a in pool if a.intersects(box)]
    region, members = grow(seeds, cands, box)
    clip = fitz.Rect(region.x0 - PAD, region.y0 - PAD, region.x1 + PAD, region.y1 + PAD) & fitz.Rect(0, 0, W, H)
    blockers = [b["rect"] for b in barriers] + [c] + [o["rect"] for o in captions if o is not cap]
    pulled = pull_back(clip, region, blockers + [b for b in boxes if not b.intersects(region)])
    masks = []
    if not pulled.is_empty and (pulled & region).get_area() >= 0.92 * region.get_area():
        clip = pulled
    else:
        # Cutting the text out would cut the figure: keep the figure, paint the text white.
        masks = [b & clip for b in blockers if (b & clip).get_area() > 1]
        # Text boxes the figure wraps around are painted out too, unless art sits in them.
        masks += [b & clip for b in boxes if (b & clip).get_area() > 1 and not any(m.intersects(b) for m in members)]
    if clip.is_empty or clip.width < 20 or clip.height < 15:
        return None, [], beside
    return clip, masks, beside


def split_panel(rest):
    # "Fig. 6.3: (a) Pushing a box" — Class 9's captions put a colon before the panel.
    m = re.match(r"^[:.\-–]?\s*(\([a-z]{1,4}\)|\([ivx]{1,4}\))\s*", rest)
    return (m.group(1), rest) if m else (None, rest)


def fig_key(f):
    return (f["number"], f.get("panel"), f["page"])


def render(page, clip, out_path, masks=()):
    for m in masks:
        page.draw_rect(fitz.Rect(m), color=None, fill=(1, 1, 1), overlay=True)
    pix = page.get_pixmap(clip=fitz.Rect(clip), dpi=DPI)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    pix.save(out_path)
    return pix.width, pix.height, os.path.getsize(out_path)


def extract_chapter(book, n):
    code = book["code"]
    chap = n + int(book.get("chapterOffset", 0))
    pdf = os.path.join(PDF_DIR, f"{code}{n:02d}.pdf")
    json_path = os.path.join(SERVER, "data", "textbooks", f"class{book['classLevel']}", code, f"ch{n:02d}.figures.json")
    old = {}
    old_doc = None
    if os.path.exists(json_path):
        with open(json_path, encoding="utf-8") as f:
            old_doc = json.load(f)
        old = {fig_key(x): x for x in old_doc.get("figures", [])}

    doc = fitz.open(pdf)
    if not doc.is_pdf or doc.page_count == 0:
        raise RuntimeError(f"{pdf}: not a readable PDF")
    lines = [page_lines(p) for p in doc]
    body = body_size(lines)
    out_dir = os.path.join(FIG_DIR, code, f"ch{n:02d}")

    figures = []
    used_keys = set()
    for pno, page in enumerate(doc):
        W, H = page.rect.width, page.rect.height
        captions, barriers, labels = classify(lines[pno], body, W, H)
        if not captions:
            continue
        atoms, boxes = page_atoms(page, barriers, W, H)
        atoms, boxes = outside_boxes(atoms, boxes, captions)
        # A frame drawn round figure + caption would swallow the caption: drop atoms
        # that touch any caption before clustering.
        atoms = merge_atoms([a for a in atoms if not any(a.intersects(c["rect"]) for c in captions)])
        # A cluster starting just under a "Table 3.2" title is that table, not figure art.
        tables = [ln["rect"] for ln in lines[pno] if TABLE_RE.match(ln["text"])]
        # Tables join the text boxes: their cell text is not a label, and a crop that
        # cannot avoid one paints it out. A second table stacked under the first (one
        # title, two grids) is a table too.
        tabs = []
        grew = True
        while grew:
            grew = False
            for a in atoms:
                if a in tabs:
                    continue
                under_title = any(-3 <= a.y0 - t.y1 <= 25 and a.x1 > t.x0 - 60 and a.x0 < t.x1 + 60 for t in tables)
                # Stacked under a table: only a grid of (nearly) the same width.
                under_table = any(-3 <= a.y0 - t.y1 <= 25 and (min(a.x1, t.x1) - max(a.x0, t.x0)) >= 0.8 * max(a.width, t.width) for t in tabs)
                if under_title or under_table:
                    tabs.append(a)
                    grew = True
        boxes = boxes + tabs
        atoms = [a for a in atoms if a not in tabs]
        remove_decor(page)
        for idx, cap in enumerate(captions):
            m = CAPTION_RE.match(cap["text"])
            panel, _ = split_panel(m.group(3))
            # Two captions with the same number on one page and no panel letter (a caption
            # line that picked up a point label, "Fig. 2.12 B") still need distinct keys:
            # the database row and the review both name a figure by number+panel+page.
            base = panel
            k = 2
            while (cap["number"], panel, pno) in used_keys:
                panel = f"{base or ''}#{k}"
                k += 1
            used_keys.add((cap["number"], panel, pno))
            entry = {"number": cap["number"], "panel": panel, "caption": cap["text"], "page": pno}
            prev = old.get(fig_key(entry), {})
            hand = prev.get("handClip")
            # "clip" is always what detection found, so a review trims the same base
            # however often it runs; a reviewer's handClip only changes what is rendered.
            auto, masks, beside = find_region(cap, captions, barriers, labels, atoms, W, H, boxes)
            if hand:
                # Text inside a hand clip is still painted out unless keepText.
                blockers = [x["rect"] for x in barriers] + [o["rect"] for o in captions]
                hc = fitz.Rect(hand)
                masks = [] if prev.get("keepText") else [r & hc for r in blockers if (r & hc).get_area() > 1]
            render_clip = hand or auto
            rel = f"{code}/ch{n:02d}/fig_{cap['number'].replace('.', '-')}_p{pno}_{idx}.png"
            entry["file"] = rel
            entry["clip"] = [round(v, 1) for v in fitz.Rect(auto)] if auto is not None else None
            if auto is None:
                entry["captionOnly"] = True
            if render_clip is None:
                entry.update({"width": 0, "height": 0, "bytes": 0})
            else:
                w, h, b = render(page, [round(v, 1) for v in fitz.Rect(render_clip)], os.path.join(FIG_DIR, rel), masks)
                entry.update({"width": w, "height": h, "bytes": b})
                if beside and not hand:
                    entry["beside"] = True
            if masks:
                entry["masked"] = len(masks)
            for k in ("handClip", "keepText", "note"):
                if prev.get(k):
                    entry[k] = prev[k]
            entry["status"] = prev.get("status", "pending")
            figures.append(entry)

    out = {
        "code": code, "chapterNumber": chap, "bodySize": body,
        "reviewed": bool(old_doc and old_doc.get("reviewed")),
        "figures": figures,
    }
    write_json(json_path, out)
    return out


def contact_sheet(book, n, out):
    """One PNG per chapter: each figure's page with the clip outlined in red, then the crop."""
    code = book["code"]
    doc = fitz.open(os.path.join(PDF_DIR, f"{code}{n:02d}.pdf"))
    figs = out["figures"]
    if not figs:
        return None
    cw, ch = 300, 210
    sheet = fitz.open()
    cols = 3
    rows = (len(figs) + cols - 1) // cols
    pg = sheet.new_page(width=cols * cw * 2, height=rows * ch)
    for i, f in enumerate(figs):
        x, y = (i % cols) * cw * 2, (i // cols) * ch
        src = doc[f["page"]]
        thumb = fitz.Rect(x + 4, y + 16, x + cw - 4, y + ch - 4)
        pg.show_pdf_page(thumb, doc, f["page"], keep_proportion=True)
        sx = min(thumb.width / src.rect.width, thumb.height / src.rect.height)
        ox = thumb.x0 + (thumb.width - src.rect.width * sx) / 2
        oy = thumb.y0 + (thumb.height - src.rect.height * sx) / 2
        clip = f.get("handClip") or f.get("clip")
        if clip:
            c = fitz.Rect(clip)
            pg.draw_rect(fitz.Rect(ox + c.x0 * sx, oy + c.y0 * sx, ox + c.x1 * sx, oy + c.y1 * sx), color=(1, 0, 0), width=1.2)
            png = os.path.join(FIG_DIR, f["file"])
            if os.path.exists(png):
                pg.insert_image(fitz.Rect(x + cw + 4, y + 16, x + 2 * cw - 4, y + ch - 4), filename=png, keep_proportion=True)
        tag = f"{i}: Fig {f['number']} p{f['page']} {f['status']}" + (" CAPTION-ONLY" if f.get("captionOnly") else "") + (" beside" if f.get("beside") else "")
        pg.insert_text((x + 6, y + 12), tag, fontsize=9, color=(0.8, 0, 0) if f.get("captionOnly") else (0, 0, 0.6))
        pg.draw_rect(fitz.Rect(x, y, x + 2 * cw, y + ch), color=(0.8, 0.8, 0.8), width=0.5)
    path = os.path.join(FIG_DIR, code, f"ch{n:02d}.sheet.png")
    pg.get_pixmap(dpi=110).save(path)
    return path


def write_json(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
        f.write("\n")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--book", required=True)
    ap.add_argument("--chapter", type=int)
    ap.add_argument("--force", action="store_true", help="re-detect a chapter already marked reviewed")
    a = ap.parse_args()
    book = next((b for b in load_manifest() if b["code"] == a.book), None)
    if not book:
        sys.exit(f"unknown book {a.book}")
    for n in range(1, book["chapters"] + 1):
        if a.chapter and n != a.chapter:
            continue
        jp = os.path.join(SERVER, "data", "textbooks", f"class{book['classLevel']}", book["code"], f"ch{n:02d}.figures.json")
        if not a.force and os.path.exists(jp):
            with open(jp, encoding="utf-8") as f:
                if json.load(f).get("reviewed"):
                    # Better rules must never silently change a crop someone approved.
                    print(f"{book['code']} ch{n:02d} reviewed — skipped (use --force to redo)")
                    continue
        try:
            out = extract_chapter(book, n)
        except Exception as e:  # a corrupt download must not stop the book
            print(f"{book['code']} ch{n:02d} FAILED {e}")
            continue
        figs = out["figures"]
        co = sum(1 for f in figs if f.get("captionOnly"))
        bs = sum(1 for f in figs if f.get("beside"))
        sheet = contact_sheet(book, n, out)
        print(f"{book['code']} ch{n:02d} figures={len(figs):>3} captionOnly={co} beside={bs}  {sheet or ''}")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
