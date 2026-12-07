'use client'

/**
 * One book, in one place (2026-12-04). Shown at /books/[id] and, for a PDF given from
 * Student Content, at /student-content/book/[id] — the same component, so the teacher
 * stays in the section they started in.
 *
 * Everything a teacher does with an uploaded book happens on this page, in order:
 *   1. the PDF is uploaded (Books page, or Student Content "with AI study material")
 *   2. check the chapters found in it (rename / split / merge)
 *   3. the AI writes Notes, Practice (10), Quiz (10) and Resources for every chapter
 *   4. read each one HERE — rendered the way the student app shows it — edit,
 *      regenerate or publish it
 *   5. choose the students who get the book
 *
 * Before this, review lived in a pop-up per section and sharing in another card, so
 * the AI material felt like a separate place to go. Left: chapters with their state.
 * Right: the chosen chapter's four tabs.
 *
 * Same gates as before, all default closed: the book switch, the chapter switch and each
 * section's published status (books.service visibleContent checks all three), plus
 * book_recipients — only students the book is shared with ever see it.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  ArrowLeft, Sparkles, Eye, EyeOff, Trash2, RefreshCw, Check, Loader2, Pencil, Scissors, Merge,
  UserPlus, Users, Zap, BarChart3, AlertTriangle, CheckCircle2,
} from 'lucide-react'
import { useApi } from '@/components/useApi'
import { Card, ErrorState, Skel } from '@/components/ui'
import { useAuth } from '@/lib/auth'
import { useToast } from '@/lib/toast'
import { api, ApiError } from '@/lib/api'
import { timeAgo } from '@/lib/format'
import {
  SECTIONS, Sw, Kebab, ConceptStrip, SplitDialog, PayloadView, StatusChip, BookStyles,
} from '@/components/books/BookChapters'
import type { Kind, Chapter, Book, ContentRow, FullContent, ReadStat } from '@/components/books/BookChapters'
import { ShareDialog } from '@/components/books/BookCard'

// The order a student meets them in the app's chapter screen: read, practise, test, keep.
const TABS: Kind[] = ['notes', 'practice', 'quiz', 'resource']
const metaOf = (k: Kind) => SECTIONS.find((s) => s.kind === k)!
const tabLabel = (k: Kind) => (k === 'practice' ? 'Practice' : metaOf(k).label)
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`

/** One chapter's state, in a word, for the list on the left. */
function chapterState(c: Chapter, generating: boolean): { label: string; cls: string } {
  const made = c.content.length
  const live = c.content.filter((r) => r.status === 'published').length
  if (!made) return generating ? { label: 'Waiting for AI', cls: 'working' } : { label: 'Not generated', cls: '' }
  if (made < TABS.length) return generating ? { label: `Generating ${made}/4`, cls: 'working' } : { label: `${made} of 4 made`, cls: 'failed' }
  if (live === made) return c.visible ? { label: 'Published', cls: 'live' } : { label: 'Published · chapter hidden', cls: '' }
  return { label: `${made - live} to review`, cls: 'draft' }
}

export function BookWorkspace({ id, back, allowDelete = true }: {
  id: string
  /** Where "back" goes, and where to land after deleting: the section the teacher came from. */
  back: { href: string; label: string }
  /** Off in Student Content: there the book belongs to an item and goes with the item. */
  allowDelete?: boolean
}) {
  const router = useRouter()
  const toast = useToast()
  const { can } = useAuth()
  const editable = can('content.edit')

  const { data: book, loading, error, reload: reloadBook } = useApi<Book>(`/books/${id}`)
  const { data: chapters, reload: reloadChapters } = useApi<Chapter[]>(`/books/${id}/chapters`)
  const { data: reads, reload: reloadReads } = useApi<ReadStat[]>(`/books/${id}/reads`)
  const readBy = new Map((reads || []).map((r) => [r.content_id, r]))

  const [sel, setSel] = useState<string | null>(null)
  const [tab, setTab] = useState<Kind>('notes')
  const [sharing, setSharing] = useState(false)
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(() => { reloadBook(); reloadChapters(); reloadReads() }, [reloadBook, reloadChapters, reloadReads])

  // While the AI is writing, keep the page fresh so sections appear on their own.
  const tick = useRef(refresh)
  tick.current = refresh
  useEffect(() => {
    if (!book?.generating) return
    const t = setInterval(() => tick.current(), 6000)
    return () => clearInterval(t)
  }, [book?.generating])

  const chapter = (chapters || []).find((c) => c.id === sel) || (chapters || [])[0]

  if (loading && !book) return <Card><Skel h={22} /><div style={{ height: 12 }} /><Skel h={300} /></Card>
  if (error || !book) return <ErrorState message={error || 'Book not found'} onRetry={refresh} />

  const generating = !!book.generating
  const missing = book.content_missing || 0
  const drafts = book.content_draft || 0
  const fresh = book.status === 'ready' && book.content_total === 0 && !generating
  const recipients = book.recipients || 0

  /* ── book actions ── */
  const generateMissing = async () => {
    setBusy(true)
    try {
      const r = await api<{ started: boolean; missing: number }>(`/books/${id}/generate-missing`, { method: 'POST' })
      toast(r.started ? `AI is writing ${plural(r.missing, 'section')} — they appear here as they finish` : 'Already generating', 'ok')
      refresh()
    } catch (e) { toast(e instanceof ApiError ? e.message : 'Could not start', 'err') } finally { setBusy(false) }
  }
  const publishAll = async () => {
    if (!window.confirm(`Publish all ${plural(drafts, 'draft section')} of "${book.title}"? Students it is shared with will see them. Read them first.`)) return
    setBusy(true)
    try {
      const r = await api<{ sections: number }>(`/books/${id}/publish-ready`, { method: 'POST' })
      toast(`Published ${plural(r.sections, 'section')}`, 'ok'); refresh()
    } catch (e) { toast(e instanceof ApiError ? e.message : 'Could not publish', 'err') } finally { setBusy(false) }
  }
  const setPublished = async (published: boolean) => {
    if (published && book.content_published === 0) { toast('Publish at least one chapter first — the book would be empty.', 'err'); return }
    setBusy(true)
    try {
      await api(`/books/${id}/publish`, { method: 'POST', body: { published } })
      toast(published ? (recipients ? `Students can see this book (${plural(recipients, 'student')})` : 'Book is on — now choose students') : 'Book hidden from students', 'ok')
      refresh()
    } catch (e) { toast(e instanceof ApiError ? e.message : 'Could not update', 'err') } finally { setBusy(false) }
  }
  const remove = async () => {
    if (!window.confirm(`Delete "${book.title}" and everything generated from it? This cannot be undone.`)) return
    setBusy(true)
    try { await api(`/books/${id}`, { method: 'DELETE' }); toast('Book deleted', 'ok'); router.push(back.href) }
    catch (e) { toast(e instanceof ApiError ? e.message : 'Could not delete', 'err'); setBusy(false) }
  }

  /* ── the five steps ── */
  const reach = book.published && recipients > 0 && book.content_published > 0
  const steps: { n: number; label: string; state: 'done' | 'now' | 'todo'; note: string }[] = [
    { n: 1, label: 'Upload PDF', state: 'done', note: plural(book.page_count || 0, 'page') },
    { n: 2, label: 'Check chapters', state: fresh ? 'now' : 'done', note: plural(book.chapters, 'chapter') + ' found' },
    { n: 3, label: 'AI writes', state: fresh ? 'todo' : generating || missing > 0 ? 'now' : 'done',
      note: generating ? 'Writing…' : missing ? `${missing} not made` : fresh ? 'Notes · Practice · Quiz · Resources' : 'All made' },
    { n: 4, label: 'Review & publish', state: drafts > 0 ? 'now' : book.content_published > 0 ? 'done' : 'todo',
      note: drafts ? `${drafts} to review` : `${book.content_published} published` },
    { n: 5, label: 'Students see it', state: reach ? 'done' : book.content_published > 0 ? 'now' : 'todo',
      note: recipients ? `${plural(recipients, 'student')}${book.published ? '' : ' · book hidden'}` : 'Not shared yet' },
  ]

  return (
    <div className="ws">
      <BookStyles />
      <WsStyles />

      {/* ── head ── */}
      <div className="ws-head">
        <div style={{ minWidth: 0, flex: '1 1 320px' }}>
          <Link href={back.href} className="ws-back"><ArrowLeft size={14} /> {back.label}</Link>
          <h1 className="ws-title">{book.title}</h1>
          <div className="ws-meta">
            {[book.class_level ? `Class ${book.class_level}` : 'All classes', book.subject, book.original_filename, `uploaded ${timeAgo(book.created_at)}`].filter(Boolean).join(' · ')}
          </div>
          {book.error && <div className="ws-meta" style={{ color: 'var(--red)' }}>
            <AlertTriangle size={12} style={{ verticalAlign: -2 }} /> {book.status === 'ready' ? `Last AI run failed: ${book.error}` : book.error}
          </div>}
        </div>
        <div className="ws-actions">
          <button className="btn btn-ghost" onClick={() => setSharing(true)}>
            <UserPlus size={15} /> {recipients ? `Shared with ${recipients}` : 'Give to students'}
          </button>
          {editable && !fresh && !generating && missing > 0 && (
            <button className="btn btn-ghost" onClick={generateMissing} disabled={busy}><Sparkles size={15} /> Generate missing ({missing})</button>
          )}
          {editable && drafts > 0 && (
            <button className="btn btn-primary" onClick={publishAll} disabled={busy}><Check size={15} /> Publish all drafts ({drafts})</button>
          )}
          <div className={`bk-gate${book.published ? ' on' : ''}`}>
            <Sw on={book.published} disabled={!editable || busy || book.status !== 'ready'} onChange={setPublished} label="Students can see this book" />
            <span style={{ fontSize: 12.5, fontWeight: 650 }}>{book.published ? 'Book is on' : 'Book is off'}</span>
          </div>
          <Kebab items={editable && allowDelete ? [{ label: 'Delete book', icon: Trash2, danger: true, onClick: remove, disabled: busy }] : []} />
        </div>
      </div>

      {/* ── steps ── */}
      <div className="ws-steps">
        {steps.map((s) => (
          <div key={s.n} className={`ws-step ${s.state}`}>
            <div className="ws-step-n">{s.state === 'done' ? <><CheckCircle2 size={12} /> DONE</> : s.state === 'now' ? `${s.n} · NOW` : s.n}</div>
            <div className="ws-step-l">{s.label}</div>
            <div className="ws-step-note">{s.note}</div>
          </div>
        ))}
      </div>

      {/* What to do next, in one line, with its button. */}
      {book.status === 'ready' && (fresh || generating || (book.content_published > 0 && !reach)) && (
        <div className={`ws-next${generating ? ' working' : ''}`}>
          {fresh ? (
            <>
              <span><b>{plural(book.chapters, 'chapter')} found.</b> Check the names on the left — rename, split or merge from a chapter&apos;s ⋮ menu — then let the AI write.</span>
              {editable && <button className="btn btn-primary sm" onClick={generateMissing} disabled={busy}>
                <Sparkles size={14} /> Chapters are right — Generate ({book.chapters * 4} sections)
              </button>}
            </>
          ) : generating ? (
            <span><Loader2 size={14} className="bk-spin" style={{ verticalAlign: -2 }} /> <b>AI is writing.</b> Sections appear in each chapter as they finish — you can start reviewing the ones that are ready.</span>
          ) : (
            <>
              <span><b>Almost there.</b> {!recipients ? 'Choose the students who get this book.' : 'Turn the book on so its students can see it.'}</span>
              {editable && (!recipients
                ? <button className="btn btn-primary sm" onClick={() => setSharing(true)}><Users size={14} /> Choose students</button>
                : <button className="btn btn-primary sm" onClick={() => setPublished(true)} disabled={busy}><Eye size={14} /> Turn the book on</button>)}
            </>
          )}
        </div>
      )}

      {book.status !== 'ready' ? (
        <Card><div className="faint">{book.status === 'failed' ? 'This PDF could not be read.' : 'Reading the PDF…'}</div></Card>
      ) : (
        <div className="ws-grid">
          {/* ── chapters ── */}
          <aside className="ws-side">
            <div className="ws-side-h">Chapters</div>
            {!chapters ? <Skel h={180} /> : !chapters.length ? <div className="faint" style={{ padding: 10 }}>No chapters were found in this PDF.</div>
              : chapters.map((c) => {
                const st = chapterState(c, generating)
                const on = chapter?.id === c.id
                return (
                  <button key={c.id} className={`ws-ch${on ? ' on' : ''}`} onClick={() => setSel(c.id)} aria-current={on}>
                    <span className="ws-ch-n">{c.position}</span>
                    <span style={{ minWidth: 0, flex: 1 }}>
                      <span className="ws-ch-t">{c.title}</span>
                      <span className={`bk-chip ${st.cls}`} style={{ marginTop: 5 }}>
                        {st.cls === 'working' && <Loader2 size={11} className="bk-spin" />}{st.label}
                      </span>
                    </span>
                  </button>
                )
              })}
          </aside>

          {/* ── the chosen chapter ── */}
          <main className="ws-main">
            {chapter
              ? <ChapterPane key={chapter.id} chapter={chapter} index={(chapters || []).indexOf(chapter)} editable={editable}
                  bookGenerating={generating} bookOn={book.published} readBy={readBy} tab={tab} setTab={setTab} onChanged={refresh} />
              : <Skel h={320} />}
          </main>
        </div>
      )}

      <ShareDialog open={sharing} book={book} editable={editable} onClose={() => setSharing(false)} onChanged={refresh} />
    </div>
  )
}

/* ═══════════════════════════ one chapter ═══════════════════════════ */

function ChapterPane({ chapter, index, editable, bookGenerating, bookOn, readBy, tab, setTab, onChanged }: {
  chapter: Chapter; index: number; editable: boolean; bookGenerating: boolean; bookOn: boolean
  readBy: Map<string, ReadStat>; tab: Kind; setTab: (k: Kind) => void; onChanged: () => void
}) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const [working, setWorking] = useState<Partial<Record<Kind, boolean>>>({})
  const [renaming, setRenaming] = useState(false)
  const [newTitle, setNewTitle] = useState(chapter.title)
  const [splitting, setSplitting] = useState(false)

  const byKind = (k: Kind) => chapter.content.find((c) => c.kind === k)
  const drafts = chapter.content.filter((r) => r.status === 'draft')
  const missingKinds = TABS.filter((k) => !byKind(k))

  const chapterOp = async (body: any, okMsg: string) => {
    setBusy(true)
    try { await api(`/books/chapter/${chapter.id}`, { method: 'PATCH', body }); toast(okMsg, 'ok'); setRenaming(false); onChanged() }
    catch (e) { toast(e instanceof ApiError ? e.message : 'Could not update the chapter', 'err') } finally { setBusy(false) }
  }

  // One section, written by the AI now (also "Regenerate": the server replaces it as a draft).
  const generate = async (kinds: Kind[], regenerate = false) => {
    if (regenerate && !window.confirm(`Write ${kinds.length === 1 ? `this chapter's ${tabLabel(kinds[0])}` : 'every section of this chapter'} again? What is there now is replaced, and it goes back to draft.`)) return
    setWorking((w) => ({ ...w, ...Object.fromEntries(kinds.map((k) => [k, true])) }))
    let ok = 0
    for (const kind of kinds) {
      try { await api(`/books/chapter/${chapter.id}/generate`, { method: 'POST', body: { kind } }); ok++ }
      catch (e) { toast(`${tabLabel(kind)}: ${e instanceof ApiError ? e.message : 'failed'}`, 'err') }
      setWorking((w) => ({ ...w, [kind]: false }))
      onChanged()
    }
    if (ok) toast(`${plural(ok, 'section')} written — read ${ok === 1 ? 'it' : 'them'}, then publish`, 'ok')
  }

  const setVisible = async (visible: boolean) => {
    setBusy(true)
    try { await api(`/books/chapter/${chapter.id}/visible`, { method: 'POST', body: { visible } }); toast(visible ? 'Chapter is on' : 'Chapter hidden from students', 'ok'); onChanged() }
    catch (e) { toast(e instanceof ApiError ? e.message : 'Could not update', 'err') } finally { setBusy(false) }
  }

  // Every draft of this chapter goes live, and the chapter switch comes on with them.
  const publishChapter = async () => {
    if (!window.confirm(`Publish ${plural(drafts.length, 'section')} of "${chapter.title}"? Have you read them?`)) return
    setBusy(true)
    try {
      for (const r of drafts) await api(`/books/content/${r.id}/status`, { method: 'POST', body: { status: 'published' } })
      if (!chapter.visible) await api(`/books/chapter/${chapter.id}/visible`, { method: 'POST', body: { visible: true } })
      // The server turns the chapter and the book on with the first published section.
      toast('Chapter published — its students can see it now', 'ok')
      onChanged()
    } catch (e) { toast(e instanceof ApiError ? e.message : 'Could not publish', 'err'); onChanged() } finally { setBusy(false) }
  }

  const pages = chapter.page_from && chapter.page_to ? `pages ${chapter.page_from}–${chapter.page_to}` : ''
  const row = byKind(tab)

  return (
    <div className="ws-pane">
      <div className="ws-pane-head">
        <div style={{ minWidth: 0, flex: '1 1 260px' }}>
          <div className="ws-meta">Chapter {chapter.position}{pages ? ` · ${pages}` : ''} · shown below exactly as students see it</div>
          {renaming ? (
            <div className="row gap-8" style={{ alignItems: 'center', marginTop: 4 }}>
              <input className="input" value={newTitle} autoFocus onChange={(e) => setNewTitle(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') chapterOp({ op: 'rename', title: newTitle }, 'Chapter renamed'); if (e.key === 'Escape') setRenaming(false) }}
                style={{ flex: '1 1 220px' }} aria-label="Chapter title" />
              <button className="btn btn-primary sm" disabled={busy} onClick={() => chapterOp({ op: 'rename', title: newTitle }, 'Chapter renamed')}><Check size={14} /> Save</button>
              <button className="btn btn-ghost sm" onClick={() => setRenaming(false)}>Cancel</button>
            </div>
          ) : <h2 className="ws-ch-title">{chapter.title}</h2>}
        </div>
        <div className="ws-actions">
          {editable && missingKinds.length > 0 && !bookGenerating && (
            <button className="btn btn-ghost sm" onClick={() => generate(missingKinds)} disabled={TABS.some((k) => working[k])}>
              <Sparkles size={14} /> {missingKinds.length === TABS.length ? 'Generate this chapter' : `Generate missing (${missingKinds.length})`}
            </button>
          )}
          <span className="row gap-6" style={{ alignItems: 'center' }}>
            <Sw on={chapter.visible} disabled={!editable || busy} onChange={setVisible} label={`Chapter ${chapter.position} visible to students`} />
            <span style={{ fontSize: 12.5, fontWeight: 650 }}>{chapter.visible ? 'Chapter on' : 'Chapter off'}</span>
          </span>
          {editable && drafts.length > 0 && (
            <button className="btn btn-primary sm" onClick={publishChapter} disabled={busy}><Check size={14} /> Publish chapter ({drafts.length})</button>
          )}
          <Kebab items={editable ? [
            { label: 'Rename chapter', icon: Pencil, onClick: () => { setNewTitle(chapter.title); setRenaming(true) }, disabled: busy },
            { label: 'Split into two…', icon: Scissors, onClick: () => setSplitting(true), disabled: busy },
            { label: 'Merge into previous', icon: Merge, onClick: () => chapterOp({ op: 'merge-up' }, 'Merged into the chapter above'), disabled: busy || index === 0 },
            { label: 'Write all four again', icon: RefreshCw, onClick: () => generate(TABS, true), disabled: !chapter.content.length || TABS.some((k) => working[k]) },
          ] : []} />
        </div>
      </div>

      <ConceptStrip chapterId={chapter.id} editable={editable} loadKey={index} />

      <div className="ws-tabs" role="tablist">
        {TABS.map((k) => {
          const r = byKind(k)
          const on = k === tab
          return (
            <button key={k} role="tab" aria-selected={on} className={`ws-tab${on ? ' on' : ''}`} onClick={() => setTab(k)}>
              {tabLabel(k)}{r?.units ? <span className="ws-tab-n">{r.units}</span> : null}
              <i className={`ws-dot ${working[k] ? 'working' : !r ? '' : r.status === 'published' ? 'live' : 'draft'}`} />
            </button>
          )
        })}
      </div>

      <SectionPanel key={`${chapter.id}-${tab}-${row?.id || 'none'}-${row?.updated_at || ''}`} kind={tab} row={row}
        working={!!working[tab]} bookGenerating={bookGenerating} editable={editable} chapterOn={chapter.visible}
        read={row ? readBy.get(row.id) : undefined}
        onGenerate={(again) => generate([tab], again)} onChanged={onChanged} />

      <SplitDialog chapter={chapter} open={splitting} onClose={() => setSplitting(false)} onDone={onChanged} />
    </div>
  )
}

/* ═══════════════════════════ one section ═══════════════════════════ */

function SectionPanel({ kind, row, working, bookGenerating, editable, chapterOn, read, onGenerate, onChanged }: {
  kind: Kind; row?: ContentRow; working: boolean; bookGenerating: boolean; editable: boolean; chapterOn: boolean
  read?: ReadStat; onGenerate: (again: boolean) => void; onChanged: () => void
}) {
  const toast = useToast()
  const [data, setData] = useState<FullContent | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!row) return
    let alive = true
    api<FullContent>(`/books/content/${row.id}`)
      .then((d) => { if (alive) setData(d) })
      .catch((e) => { if (alive) setErr(e instanceof ApiError ? e.message : 'Could not load this section') })
    return () => { alive = false }
  }, [row])

  if (working) return (
    <div className="ws-empty"><Loader2 size={22} className="bk-spin" style={{ color: 'var(--indigo)' }} />
      <b>AI is writing the {tabLabel(kind)}…</b><span className="faint">Usually under a minute.</span></div>
  )
  if (!row) return (
    <div className="ws-empty">
      {bookGenerating
        ? <><Loader2 size={22} className="bk-spin" style={{ color: 'var(--indigo)' }} /><b>Waiting for the AI</b><span className="faint">This book is being written chapter by chapter.</span></>
        : <><b>No {tabLabel(kind)} for this chapter yet</b>
            <span className="faint">{metaOf(kind).blurb}{kind === 'quiz' || kind === 'practice' ? ' · 10 questions' : ''}</span>
            {editable && <button className="btn btn-primary" onClick={() => onGenerate(false)}><Zap size={15} /> Generate {tabLabel(kind)}</button>}</>}
    </div>
  )

  const live = row.status === 'published'
  const setStatus = async (status: 'draft' | 'published') => {
    setSaving(true)
    try { await api(`/books/content/${row.id}/status`, { method: 'POST', body: { status } }); toast(status === 'published' ? 'Published — students can see it' : 'Back to draft — students no longer see it', 'ok'); onChanged() }
    catch (e) { toast(e instanceof ApiError ? e.message : 'Could not update', 'err') } finally { setSaving(false) }
  }
  // A correction is re-checked by the server and goes back to draft, so nobody gets it unread.
  const save = async () => {
    let parsed: any
    try { parsed = JSON.parse(draft) } catch { toast('That is not valid JSON — check for a missing comma or quote.', 'err'); return }
    setSaving(true)
    try {
      await api(`/books/content/${row.id}`, { method: 'PATCH', body: { payload: parsed } })
      setData(await api<FullContent>(`/books/content/${row.id}`)); setEditing(false)
      toast('Saved as draft — publish it when you are happy', 'ok'); onChanged()
    } catch (e) { toast(e instanceof ApiError ? e.message : 'Could not save', 'err') } finally { setSaving(false) }
  }

  return (
    <div className="ws-sec">
      <div className="ws-sec-bar">
        <StatusChip row={row} />
        {live && !chapterOn && <span className="bk-chip draft"><EyeOff size={12} /> chapter is off</span>}
        <span className="ws-meta" style={{ margin: 0 }}>
          {[row.units ? `${row.units} ${metaOf(kind).unit}` : null, row.source === 'manual' ? 'edited by hand' : 'written by AI', row.updated_at ? timeAgo(row.updated_at) : null].filter(Boolean).join(' · ')}
        </span>
        {live && <span className={`ws-meta${read?.readers ? ' ws-readers' : ''}`} style={{ margin: 0 }}>
          <BarChart3 size={12} style={{ verticalAlign: -2 }} /> {read?.readers ? `${plural(read.readers, 'student')} opened it` : 'nobody opened it yet'}
        </span>}
        {editable && (
          <span className="row gap-6" style={{ marginLeft: 'auto' }}>
            {editing ? (
              <>
                <button className="btn btn-ghost sm" onClick={() => setEditing(false)} disabled={saving}>Cancel</button>
                <button className="btn btn-primary sm" onClick={save} disabled={saving}>{saving ? <Loader2 size={14} className="bk-spin" /> : <Check size={14} />} Save</button>
              </>
            ) : (
              <>
                <button className="btn btn-ghost sm" disabled={!data} onClick={() => { setDraft(JSON.stringify(data!.payload, null, 2)); setEditing(true) }}><Pencil size={14} /> Edit</button>
                <button className="btn btn-ghost sm" onClick={() => onGenerate(true)}><RefreshCw size={14} /> Write again</button>
                {live
                  ? <button className="btn btn-ghost sm" onClick={() => setStatus('draft')} disabled={saving}><EyeOff size={14} /> Unpublish</button>
                  : <button className="btn btn-primary sm" onClick={() => setStatus('published')} disabled={saving || !data}><Eye size={14} /> Publish</button>}
              </>
            )}
          </span>
        )}
      </div>

      {err ? <ErrorState message={err} />
        : !data ? <><Skel h={18} /><Skel h={80} style={{ marginTop: 10 }} /></>
        : editing ? (
          <>
            <div className="faint" style={{ fontSize: 12, margin: '4px 0 8px' }}>Correct the text below. Keep the quotes and commas; the shape is checked when you save.</div>
            <textarea className="input" value={draft} onChange={(e) => setDraft(e.target.value)} spellCheck={false} aria-label="Section content"
              style={{ width: '100%', minHeight: 420, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12.5, lineHeight: 1.55 }} />
          </>
        ) : <div className="ws-preview"><PayloadView kind={kind} payload={data.payload} /></div>}
    </div>
  )
}

/* ═══════════════════════════ styles ═══════════════════════════ */

function WsStyles() {
  return (
    <style jsx global>{`
      .ws { display: flex; flex-direction: column; gap: 14px; }
      .ws-head { display: flex; flex-wrap: wrap; gap: 14px; align-items: flex-start; justify-content: space-between;
        background: var(--card); border: 1px solid var(--border); border-radius: 16px; padding: 16px 18px; }
      .ws-back { display: inline-flex; align-items: center; gap: 5px; font-size: 12.5px; font-weight: 650; color: var(--muted); text-decoration: none; }
      .ws-back:hover { color: var(--ink); }
      .ws-title { margin: 6px 0 2px; font-size: 22px; font-weight: 800; letter-spacing: -.01em; }
      .ws-meta { font-size: 12.5px; color: var(--muted); margin-top: 3px; }
      .ws-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }

      .ws-steps { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 8px; }
      .ws-step { background: var(--card); border: 1px solid var(--border); border-radius: 13px; padding: 10px 12px; min-width: 0; }
      .ws-step-n { font-size: 11px; font-weight: 800; letter-spacing: .05em; color: var(--faint); display: flex; align-items: center; gap: 4px; }
      .ws-step-l { font-size: 13.5px; font-weight: 700; margin-top: 2px; }
      .ws-step-note { font-size: 11.5px; color: var(--muted); margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .ws-step.done .ws-step-n { color: #0E8A5B; }
      .ws-step.now { border-color: var(--indigo); background: rgba(79,109,245,.07); }
      .ws-step.now .ws-step-n { color: var(--indigo); }
      .ws-step.todo { opacity: .7; }

      .ws-next { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: space-between;
        padding: 11px 14px; border-radius: 13px; background: rgba(79,109,245,.08); border: 1px solid rgba(79,109,245,.3); font-size: 13px; }
      .ws-next.working { background: rgba(79,109,245,.05); }

      .ws-grid { display: flex; flex-wrap: wrap; gap: 14px; align-items: flex-start; }
      .ws-side { flex: 1 1 260px; max-width: 330px; background: var(--card); border: 1px solid var(--border); border-radius: 16px;
        padding: 8px; display: flex; flex-direction: column; gap: 3px; position: sticky; top: 12px; max-height: calc(100vh - 24px); overflow-y: auto; }
      .ws-side-h { font-size: 11px; font-weight: 800; letter-spacing: .06em; color: var(--faint); padding: 6px 8px; text-transform: uppercase; }
      .ws-ch { display: flex; gap: 10px; align-items: flex-start; text-align: left; padding: 9px; border-radius: 11px;
        border: 1px solid transparent; background: transparent; cursor: pointer; color: var(--ink); font: inherit; }
      .ws-ch:hover { background: var(--canvas); }
      .ws-ch.on { background: rgba(79,109,245,.08); border-color: var(--indigo); }
      .ws-ch-n { width: 26px; height: 26px; flex: 0 0 26px; border-radius: 8px; display: grid; place-items: center;
        background: rgba(79,109,245,.12); color: var(--indigo); font-size: 12px; font-weight: 800; }
      .ws-ch-t { display: block; font-size: 13.5px; font-weight: 650; line-height: 1.35; }
      .ws-ch .bk-chip { padding: 2px 8px; font-size: 11px; }

      .ws-main { flex: 999 1 560px; min-width: 0; }
      .ws-pane { background: var(--card); border: 1px solid var(--border); border-radius: 16px; padding: 16px 18px; display: flex; flex-direction: column; gap: 4px; }
      .ws-pane-head { display: flex; flex-wrap: wrap; gap: 12px; align-items: flex-start; justify-content: space-between; }
      .ws-ch-title { margin: 3px 0 0; font-size: 19px; font-weight: 800; }

      .ws-tabs { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 12px; padding-bottom: 12px; border-bottom: 1px solid var(--hair); }
      .ws-tab { display: inline-flex; align-items: center; gap: 7px; height: 38px; padding: 0 15px; border-radius: 99px; border: 1px solid var(--border);
        background: var(--canvas); color: var(--sub); font: inherit; font-size: 13.5px; font-weight: 700; cursor: pointer; }
      .ws-tab.on { background: var(--ink); color: var(--card); border-color: var(--ink); }
      .ws-tab-n { font-size: 11.5px; font-weight: 700; opacity: .7; }
      .ws-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--border); }
      .ws-dot.live { background: #12A06A; } .ws-dot.draft { background: #D97706; } .ws-dot.working { background: var(--indigo); animation: bk-breath 1.4s infinite; }

      .ws-sec { display: flex; flex-direction: column; gap: 10px; padding-top: 12px; }
      .ws-sec-bar { display: flex; flex-wrap: wrap; gap: 9px; align-items: center; }
      .ws-readers { color: #0E8A5B; font-weight: 650; }
      .ws-preview .bk-rv { margin: 0; border-radius: 14px; }
      .ws-empty { display: flex; flex-direction: column; align-items: center; gap: 8px; text-align: center; padding: 48px 16px;
        margin-top: 12px; border: 1.5px dashed var(--border); border-radius: 14px; }

      @media (max-width: 860px) {
        .ws-steps { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        .ws-side { position: static; max-width: none; max-height: none; }
      }
    `}</style>
  )
}
