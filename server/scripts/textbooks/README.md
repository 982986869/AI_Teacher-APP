# Textbook pipeline (NCERT → textbook_topics)

One-time, per book. Everything before `seed` runs on a developer machine; the server
only ever reads the committed `data/textbooks/class<N>/<code>/chNN.json`.

    node   scripts/textbooks/download.js            # PDFs → data/textbooks/pdf/ (ignored)
    python -I -X utf8 scripts/textbooks/extract.py  # raw text/headings → chNN.raw.json (ignored), covers → public/books/
    node   scripts/textbooks/outline.js             # Claude verifies the outline → chNN.json (committed); prints a review table
    node   scripts/textbooks/seed-textbooks.js      # chNN.json → books / textbook_chapters / textbook_topics
    node   scripts/textbooks/embed-textbooks.js     # topics → knowledge_chunks (needs VOYAGE_API_KEY)

All take `--book <code>` and (except seed/embed) `--chapter <n>`; `outline.js` takes `--force`
to redo a chapter that already has a chNN.json. Python needs `pip install pymupdf`.

Adding a book = one entry in `books.json` (code from the ncert.nic.in URL, e.g.
`jemh1` = Class 10 English Mathematics part 1) and running the five steps.

Manifest fields beyond the obvious: `chapters` is how many chapter PDFs the site serves
(probe `{code}NN.pdf` until a 404); `chapterOffset` numbers a part-2 book after part 1
(Class 9 Maths Part 2 is chapters 9–14, so its sections read "12.1"). A chapter with no
numbered sections (the 2026-27 books open with a narrative "Exploration" chapter) becomes
one topic under the chapter title. A student only ever sees the books of their own class.

What the extractor has learnt from the books so far (extract.py): headings may carry a
trailing dot ("2.4."), start with a symbol ("6.3 π Is Irrational"), hide a control
character after the number, or sit as a bold bare number with the title on the next
line ("3.1" / "WHY DO WE NEED TO CLASSIFY…"); "bold" includes demi/black faces that carry
no bold flag; ligatures arrive with a stray space ("Reﬂ ections"). The outline step gets
the first page's lines so Claude can return the full printed title where the largest-font
heuristic fails (titles wrapped across sizes, "Chapter 3", decorative glyphs).

Books so far (all English, 2026-27): Class 6–8 Curiosity + Ganita Prakash (Maths in two
parts for 7 and 8); Class 9 Science + Mathematics Part 1/2 (new syllabus); Class 10 Science +
Mathematics; Class 11 Physics 1/2, Chemistry 1/2, Biology, Mathematics; Class 12 Physics
1/2, Chemistry 1/2, Biology, Mathematics 1/2.

Design: `docs/superpowers/specs/2026-10-14-textbook-lessons-design.md`.

## Figures (NCERT figures on the lesson board)

    python -I -X utf8 scripts/textbooks/figures.py --book jesc1 [--chapter 6]   # crops → data/textbooks/figures/ (ignored) + chNN.figures.json + chNN.sheet.png
    # look at every sheet; write data/textbooks/reviews/<code>.json:
    #   "reject" (bad crop), "skip" (good crop, not important: activity set-ups, photos),
    #   "trim" (fractions off the auto crop), "done": true
    # Owner's rule (2026-11-26): only figures that explain a concept are shown.
    node scripts/textbooks/review-figures.js data/textbooks/reviews/jesc1.json
    python -I -X utf8 scripts/textbooks/figures.py --book jesc1 --chapter <n> --force  # renders hand clips; check the sheet again
    node scripts/textbooks/seed-figures.js --book jesc1     # local DB (needs prisma/sql/textbook_figures.sql)
    node scripts/textbooks/export-figures.js --book jesc1   # → data/textbooks/figures/jesc1-figures.sql for AWS

Only "approved" entries of a file marked "reviewed": true reach a database. A figure is
shown only in lessons on the topic whose text first mentions it (or that mention it);
figures no topic mentions (exercises) are stored as "unmapped" and never shown.
Design: `docs/superpowers/specs/2026-10-31-textbook-figures-design.md` (see "As built").
