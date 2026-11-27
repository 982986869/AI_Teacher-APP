# Textbook figures on the board — design

Date: 2026-10-31. Status: draft for approval. Builds on
`2026-10-14-textbook-lessons-design.md` (NCERT "Learn from your textbook").

## Intent

When the AI teacher teaches a topic from the student's own NCERT book and the book
illustrates that topic ("Fig. 6.3 Human brain"), the real NCERT figure appears on the
board at the moment she teaches that part, with its caption, and she talks about it.
Today 762 of the 1,396 textbook topics refer to a figure the student never sees.

The rule that governs every choice below: **a wrong figure is worse than no figure.**
A figure is shown only when we are sure it is the right one, and the lesson must be
exactly as good as today when no figure is available.

## Goals

- Every approved NCERT figure of a chapter is stored as an image with its caption and
  linked to the topic it belongs to.
- A textbook lesson can put a figure on the board on the slide that teaches it; the
  teacher's narration refers to it.
- The student can tap the figure to see it full screen and zoom.
- Class 10 Science first, then Class 10 Maths, then the remaining books by running
  the same pipeline.

## Non-goals

- Generating or redrawing figures (AI images, re-traced SVGs). Only NCERT's own figures.
- Pointing at parts of a figure ("the dendrite is here"). We have no label coordinates;
  the teacher names parts, she cannot point. Narration is written accordingly.
- Figures in end-of-chapter exercises. Topic texts already exclude exercise blocks, so
  these figures are extracted and stored but have no topic and are never shown.
- Older-edition books. Figure numbers come from the 2026-27 PDFs the pipeline already
  uses; a student with an older printed book may see a different "Fig. 6.3" on paper.
- Figures in doubt answers. The owner does not want them (2026-11-26); the doubt board
  stays chalk-only.
- Changing non-textbook lessons. Lessons without a SOURCE MATERIAL block get no figure
  list; their prompt stays byte-identical.

## Anti-goals (what would make this a failure even if it technically works)

- A figure attached to the wrong topic, or the wrong crop (half a figure, a neighbour
  figure, body text in the image).
- A lesson that waits on an image: a slow or failed image must never stall narration.
- The lesson regressing when a figure is absent (layout, timing, board notes).
- The NCERT watermark or page chrome visible in a shown figure.

## What the spike established (2026-10-31)

A throwaway PyMuPDF script was run on Class 10 Science ch. 6 and ch. 9 and Class 10
Maths ch. 10 (39 figures). After four rounds of fixes every figure of all three chapters
cropped cleanly, and each was mentioned by exactly the right topic text. Findings that
shape the pipeline:

1. NCERT figures are mostly **vector drawings**, not embedded images. Image extraction
   finds nothing; the figure must be rendered as a clip of the page.
2. Every page carries two decorative rasters: a full-page background and a 1894×1894
   "NCERT not to be republished" watermark overlaying the text column. Both must be
   deleted from the page before rendering or they appear inside every crop.
3. Captions: Science uses "Figure 6.3 …" at 9 pt italic under a 10.5 pt body, often
   wrapped onto a second line; Maths uses "Fig. 10.1" bold at body size. Body sentences
   that start with "Fig. 9.2 (b). How are…" look like captions and must be rejected by
   font: a caption line is smaller than body text, or short (≤ 20 chars) in a bold or
   italic face. Headings and captions are drawn as several overlapping copies and must be
   de-duplicated.
4. The figure is found by **growing a region upward from its caption**: seed with the
   drawing/raster atoms in a 40 pt band above the caption (±160 pt sideways, since
   captions are narrower than their figure), then grow through touching drawing atoms,
   short small-font text lines (labels) and panel markers "(a)", "(ii)", never through a
   body-text line. Side-by-side captions on one page split the reach at their midpoint.
   Page header and footer zones (running head, page number, "Reprint" line) are excluded.
   Filled rectangles that contain body text (Activity boxes, "Do You Know?" panels) are
   not figure atoms.
5. Figure labels ("Axon", "Dendrite") are separate text spans, not part of the drawing;
   clip rendering keeps them. Multi-panel figures (6.1 (a)/(b), 9.7 (a)–(f), Maths 10.6
   (i)–(iii)) come out as one image with their panel markers.
6. Text mapping works: in the three chapters all 39 figures were mentioned by a topic,
   38 by exactly one topic (Maths 10.1 is mentioned by 10.1 and 10.2). Exercise figures
   are the only ones with no topic.
7. **Chemistry is the hard case.** Class 10 Science ch. 4 (Carbon) was run afterwards:
   its "figures" are electron-dot and structural formulas typeset as text at body size,
   sometimes inline in a sentence ("C—C   Step 1"), with the caption beside the figure
   rather than under it, and several figures stacked in one column. The first pass got
   about half of its 17 figures right. Three fixes helped (another caption above acts as
   a barrier; headings are barriers; the crop never includes the caption line, which
   the app draws itself), but some entries stay caption-only. So: automation reaches
   most figures, not all, and the review step must let a person fix a crop by hand
   (section 2), not only accept or reject it.
8. The crops are about 94 KB each at 200 dpi: Class 10 Science is roughly 15 MB, all
   236 chapters roughly 200–300 MB.
9. Full Class 10 run (27 chapters, about 20 s per chapter): 297 captioned figures,
   Science 149 (4 to 17 per chapter), Maths 148 (Triangles alone has 41). Maths ch. 1
   and 13 have no numbered figures in the 2026-27 edition; Maths ch. 5 was a corrupt
   download (zlib errors), so the pipeline must verify a PDF before extracting. Sampled
   sheets: Science ch. 1 and Maths ch. 6 essentially clean (a few crops include the top
   of a caption, a one-line fix); Science ch. 4 about 12 of 16 usable. Working estimate
   for review planning: 85–90 % of crops approved as-is, the rest hand-clipped or
   rejected.

The spike script lives in this session's scratchpad only; its heuristics are recorded in
"Extraction" below and are the starting point for the real script.

## Design

### 1. Extraction (offline, developer machine, like the textbook pipeline)

`server/scripts/textbooks/figures.py --book <code> [--chapter <n>]`, Python + PyMuPDF,
following `extract.py` conventions (reads `data/textbooks/pdf/<code>NN.pdf`; the PDFs
are not in the repo and are re-downloaded with `download.js`).

Per page:

- Delete decor rasters: any image covering > 45 % of the page, and any square image
  wider than 1500 px (the watermark).
- Collect text lines with size and font. Body size = the font size carrying the most
  characters in the chapter.
- Captions: lines matching `^(Fig(?:ure)?\.?)\s*(\d{1,2}\.\d{1,2})` that are either
  smaller than body − 0.3 pt, or ≤ 20 chars in a Bold/Italic/Demi face; not in the
  header/footer zone; de-duplicated by (number, y/6, x/40). A wrapped second caption line
  (small font, directly below, same left edge) joins the caption.
- Body lines: ≥ body − 0.3 pt and > 12 chars, or ≥ 0.8 × body and > 25 chars (exercise
  text is a point smaller than body). Caption lines are never body.
- Labels: < body − 0.3 pt and ≤ 25 chars, or a panel marker `^\(?[a-z]{1,3}\)$`.
- Atoms: drawing rects narrower than 98 % of the page and smaller than 30 % of its area,
  not in the margins, not containing any body line; plus remaining raster rects.
- Region: as in finding 4, figure atoms and labels only, never the caption line itself.
  If nothing sits above the caption, look beside it (±220 pt, ±50 pt vertically) for the
  largest drawing (chemistry). Clip = region + 6 pt, pulled back so it never crosses a
  body line; render at 200 dpi to PNG.
- An entry may carry a hand-set `"clip": [x0, y0, x1, y1]` (PDF points); `--rerender`
  re-renders those entries without re-detecting. This is how a reviewer fixes a crop.
- Output `data/textbooks/figures/<code>/chNN/fig_<num>_p<page>_<idx>.png` (gitignored,
  like the PDFs) and `data/textbooks/class<N>/<code>/chNN.figures.json` (committed):
  one entry per caption with number, panel text if the caption carries one, caption,
  page, clip, pixel size, and `captionOnly: true` when no atom was found above the
  caption (a known failure mode; such entries are never approved automatically).

### 2. Review (a person looks before anything ships)

`figures-sheet.js --book <code>` renders a contact sheet per chapter (every crop with
its number and size) to `data/textbooks/figures/<code>/chNN.sheet.png`. Every entry
starts as `"status": "pending"`; the reviewer sets each to `approved` or `rejected`, or
gives it a hand `clip` and re-renders, then sets `"reviewed": true` on the file. The seed
step skips unreviewed files and seeds only `approved` entries (and `unmapped` ones, see
3). Caption-only entries can only become approved through a hand clip. Expect roughly
2,000–3,000 figures across all 236 chapters; the sheet makes a chapter's review a
one-minute look. Who reviews is an open decision (owner or builder).

### 3. Mapping figure → topic

`figures-map.js` (pure, unit-tested like `outlineLib.js`): for each topic in `chNN.json`
find `Fig(ure)?\.?\s*N\.M` mentions in its text. A figure mentioned by exactly one topic
belongs to it. Mentioned by several: it belongs to the topic whose text mentions it
first in book order (the figure sits where it is introduced); `topic_id` is that home.
A lesson on a later topic that mentions it still gets it: `loadSource` scans the chosen
topics' text with the same regex at load time (the regex lives in one shared module),
so no second column is needed. Mentioned by none: `topicId: null`, stored, never shown.
No page-based
fallback in v1; the full Class 10 run reports the unmapped count, and page mapping is
added only if that number says it is needed.

### 4. Storage and database

The PNG bytes live **in Postgres** (owner's decision, 2026-10-31): the same database the
seed scripts already reach from a developer machine, so there is no upload step, no
server-disk access and no bucket credentials, and the images travel with every dump.
`prisma/sql/textbook_figures.sql`, applied by hand like `textbooks.sql` (SQL before code
on AWS, then `prisma generate`):

```
textbook_figures (
  id BIGSERIAL PK, chapter_id → textbook_chapters, topic_id → textbook_topics NULL,
  number TEXT, panel TEXT NULL, caption TEXT, page INT,
  width INT, height INT, bytes INT,
  png BYTEA NOT NULL,   -- the 200 dpi crop; Prisma type Bytes
  status TEXT,          -- 'approved' | 'unmapped'   (rejected/pending rows are never seeded)
  UNIQUE (chapter_id, number, panel, page) )
```

`seed-figures.js` upserts from the reviewed JSON, reading each PNG from disk and
inserting rows one at a time (never the whole book in memory). The API serves
`GET /api/textbooks/figures/:id.png` without auth (NCERT figures are not private),
reading only the `png` column, with `Content-Type: image/png`, an ETag and
`Cache-Control: public, max-age=31536000, immutable`; a figure never changes under its id
(a re-crop is a new row). Lesson payloads carry the figure id, and the URL is built from
`APP_PUBLIC_URL` at serve time, so a later move to a bucket or CDN is a change in one
function and never invalidates cached lessons. List queries (`loadSource`, admin) must
`select` without `png`.

Known costs of this choice: the database grows by about 28 MB for Class 10 and about
280 MB for all books, so dumps and restores get larger; every image request passes
through Node and Postgres with no CDN in front (fine at this traffic, and the cache
headers mean each phone fetches a figure once); and the dev Docker database needs the
same seed run as AWS.

### 5. Lesson generation (server)

- `textbooks.service.loadSource` also returns `figures`: the approved, mapped figures of
  the chosen topics (whole chapter for `summary`), as `{ id, number, caption, width,
  height }`.
- `lessonGeneration.prompt`: when `source.figures` is non-empty, a block after SOURCE
  MATERIAL:

  ```
  FIGURES FROM THE TEXTBOOK (the only pictures you may show) —
  [id 412] Figure 6.1 (a) Structure of neuron, (b) Neuromuscular junction
  [id 413] Figure 6.2 Reflex arc
  Rules: on the ONE slide that teaches what a figure shows, add "figureId": <id>. Use
  each figure at most once, only ids from this list, never more than one per slide, and
  only when the slide is about that figure. On such a slide the narration refers to the
  figure ("look at the figure: the dendrites branch from the cell body") and the slide
  title names what it shows. Do not describe any picture not in this list.
  ```

  `PROMPT_VERSION` goes up by one. Cached textbook lessons regenerate lazily on next
  request (cost accepted; no bulk regeneration).
- `parseAndValidateLesson(raw, { figureIds })`: `figureId` is kept only if it is an
  integer in the allowed set and not used by an earlier slide; otherwise dropped
  silently (the slide keeps its ordinary visual). Stored on the slide as
  `visualData.figure = { id, number, caption, width, height }`. The lesson response
  adds `url` to each figure when serving (cached payloads included).
- `visualType` enum is unchanged. A slide with a figure may carry any visualType; the
  app decides the board (6).

### 6. App

- `teachingScenes.buildScene`: a slide with `visualData.figure` gets
  `boardType: 'figure'`, `scene.figure = {...}`, and `scene.fallbackBoardType` = what
  `boardTypeFor` would have returned. The real figure outranks every chalk board on that
  slide.
- `LessonBoards`: new `FigureBoard`. The image fills the board card with its aspect ratio
  kept (contain, never crop; tall figures letterbox), a 1 px soft border on the light
  grey paper, the kicker "Figure 6.1" and the caption below in the caption style. Board
  notes behave as on every other board. Works in both orientations the board already
  supports. The image loads with `resizeMode="contain"`; on load error the board renders
  `fallbackBoardType` instead, so the lesson never shows a blank card.
- Prefetch: when a lesson's scenes are built, `Image.prefetch` every figure URL so the
  image is on disk before its slide starts.
- Zoom: tapping the figure opens a full-screen viewer (dark backdrop, caption at the
  bottom, close button) with pinch and double-tap zoom. Must work on Android, which is the
  device the owner tests on, in Expo Go. `LiveTeachingPlayer` already has a hand-rolled
  two-finger pinch PanResponder (around line 780) that can be reused; a gesture-handler
  package would add a native module and a new EAS binary (see Open decisions).

### 7. Rollout

1. Pipeline + review on Class 10 Science (13 chapters). Numbers from the full run
   (figures found, caption-only, unmapped) go into the review notes.
2. Server: SQL, seed, upload, prompt + validator, API `url`. Tests: `figures-map.js`,
   validator `figureId` rules, `buildScene` figure case.
3. App: FigureBoard + prefetch + zoom viewer. Owner phone test on Class 10 Science ch. 6
   (neuron, reflex arc, brain) in both orientations.
4. Class 10 Maths, then the other 15 books by running steps 1–2 only.

### Getting the figures onto AWS

The textbooks deploy note runs `seed-textbooks.js` on the server from committed JSON.
Figures follow the same shape, with one extra input, because the PNGs are not in the
repo:

1. On the developer machine, after review: `node scripts/textbooks/pack-figures.js
   --book jesc1` zips the approved PNGs plus the reviewed `chNN.figures.json` files into
   `data/textbooks/figures/jesc1-figures.zip` (about 15 MB for Class 10 Science; the
   seed reads the zip directly, no unpacking).
2. Hand the zip to whoever deploys, with the deploy note. It is not committed.
3. On AWS, in this order: `textbook_figures.sql` by hand → deploy code → `npx prisma
   generate` → copy the zip to the server → `node scripts/textbooks/seed-figures.js
   --zip jesc1-figures.zip`.

`seed-figures.js` resolves `chapter_id` and `topic_id` from natural keys (book code,
chapter number, topic number) at seed time, never from local ids, so the same zip seeds
the Docker database and AWS even though their row ids differ. It is idempotent
(`ON CONFLICT (chapter_id, number, panel, page) DO UPDATE`), so re-running after a re-crop
is safe. Running the same script against the local Docker database is the dev setup,
no zip needed (`--book jesc1` reads the PNG folder).

**Owner's preferred hand-off (2026-10-31): share the database table, not a zip.**
`export-figures.js --book jesc1` writes `jesc1-figures.sql`: one file per book with the
figure rows as inserts that look chapter and topic up by natural key (`textbooks.code`,
`textbook_chapters.number`, `textbook_topics.number`) and carry the PNG as hex bytes.
The deployer runs `textbook_figures.sql` by hand, then `psql -f jesc1-figures.sql`; no
node script, no zip, nothing to copy but one file (about 28 MB for Class 10 Science,
twice the PNG size because of hex). Idempotent like the seed. The zip + seed path above
stays for the local Docker database and as a fallback.

A plain `pg_dump -t textbook_figures` of the Docker database is NOT the hand-off: its
rows carry local `chapter_id`/`topic_id` values that only match AWS while the two
databases' textbook rows have identical ids, and a full-database dump would overwrite
live AWS data (users, lessons) with the 2026-10-28 copy. Only the natural-key export is
safe to run on production.

After this, every AWS dump restored locally carries the figures (the `ailernova_aws`
database grows by the same 28 MB per class).

Deploy order on AWS, as for textbooks: SQL first, then code and `prisma generate`, then
the seed with the zip.

Branch: one new branch from `main` in its own worktree (the main checkout carries
unrelated uncommitted work). There is no doubt-board phase, so nothing waits on another
branch.

## Decisions taken by the owner (2026-10-31)

1. **Where the PNGs live:** in Postgres (section 4), not on disk, in the repo or in a
   bucket.
2. **Pinch-zoom on Android:** hand-rolled, reusing the existing pinch code; no new native
   module, no new EAS binary.
3. **Who reviews the contact sheets:** the builder; the owner spot-checks Class 10
   Science ch. 4 and ch. 6 on the phone.

## Calls made in this design (not discussed with the owner)

- No page-based mapping in v1; unmentioned figures stay hidden.
- Exercise figures are stored but never shown.
- A figure mentioned by two topics belongs to the first; the second still gets it via a
  load-time scan, not a second column.
- The crop never includes the caption line; the app draws the caption as text.
- Reviewers fix crops with a hand clip in the JSON; caption-only entries need one.
- All phases branch from `main`.
- The figure replaces the chalk diagram on its slide instead of sharing the board.
- Cached lessons regenerate lazily after the prompt version bump.
- Figure ids, not URLs, in lesson payloads; the URL is built at serve time.
- The figure route is public and immutable-cached; a re-crop is a new row.
- `visualType` enum unchanged; the figure is a separate field.

## Left to the builder

- Exact FigureBoard layout, caption typography, and the zoom viewer implementation.
- Contact-sheet format and the review workflow details.
- Prompt wording beyond the rules above.
- Whether `figures.py` shares code with `extract.py` or stays separate.

## As built (2026-11-26, branch feat/textbook-figures, worktree figures-wt)

Owner asked for all books, one batch per day. Day 1 done: pipeline + server + Class 10
Science reviewed and seeded locally. Differences from the design above:

- No doubt-board phase (owner: no figures in doubts).
- Contact sheets come from `figures.py` itself (`data/textbooks/figures/<code>/chNN.sheet.png`:
  page with the crop outlined in red, next to the crop), not a separate figures-sheet.js.
- Review is a small JSON per book (`server/data/textbooks/reviews/<code>.json`, committed)
  applied by `review-figures.js`: everything approved except listed rejects; a trim
  `[left, top, right, bottom]` (fractions of the auto crop) becomes `handClip`. The
  entry's `clip` is always the auto crop, so a review is idempotent. Re-run `figures.py`
  for the chapter to render hand clips. `keepText: true` stops text being painted out.
- Text the figure wraps around (Activity boxes, body lines beside a margin figure) is
  painted white inside the crop when cutting it out would lose more than 8 % of the art.
- Rows are written by ONE SQL builder (`figuresSql.js`): `seed-figures.js` runs it
  locally, `export-figures.js` writes the same statements to one .sql for AWS.
- Image route is `GET /api/textbook-figures/:id.png` (public, mounted outside the paid
  block). Slides store `visualData.figure = { id, number, caption, width, height }`; the
  app builds the URL from its own API base (one function), not the server.
- `PROMPT_VERSION` 6. The FIGURES block is appended to the cached SOURCE block.

Class 10 Science result: 153 captions found, every figure the text mentions was found;
142 approved and linked to topics (14 with a hand trim), 1 unmapped (exercise), 5
rejected (2 chemistry formulas with no art found, 1 partial formula, 1 caption-only
3.4, 1 solved-example circuit 11.12). Local DB: 11 MB.
Live check: a 6.1 lesson put Fig 6.1 (neuron), 6.2 (reflex arc), 6.3 (brain) on the
matching slides and narrated them.
