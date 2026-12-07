'use client'

/**
 * One book (a PDF and the AI study material made from it): status, Global Student
 * Visibility, who it is shared with, then every chapter with its Notes, Resources,
 * Practice and Quiz (Draft / Visible to Students / Preview / Regenerate).
 *
 * Shared by the Books page and Student Content, so a PDF given to a student "with AI
 * study material" is managed with exactly the same card in both places — one component,
 * one set of rules. Moved out of app/(portal)/books/page.tsx on 2026-12-04.
 */

import { useEffect, useRef, useState } from 'react'
import {
  BookUp, Eye, EyeOff, Trash2, CheckCircle2, AlertTriangle, Loader2, Copy, Check,
  Users, UserPlus, Search, X, Sparkles,
} from 'lucide-react'
import { useApi } from '@/components/useApi'
import { Modal } from '@/components/Modal'
import { Skel } from '@/components/ui'
import { useToast } from '@/lib/toast'
import { api, ApiError } from '@/lib/api'
import { timeAgo } from '@/lib/format'
import { Sw, LiveTag, Kebab, ChapterBlock } from '@/components/books/BookChapters'
import type { Chapter, Book, Recipient, StudentRow, ReadStat } from '@/components/books/BookChapters'

/* ═══════════════════════════ book ═══════════════════════════ */

export function BookCard({ book, index = 0, editable, onChanged, allowDelete = true }: {
  book: Book; index?: number; editable: boolean; onChanged: () => void
  /** Books page only. Elsewhere (Student Content) the book belongs to an item, so it is
   *  removed with the item, not deleted from under it. */
  allowDelete?: boolean
}) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [sharing, setSharing] = useState(false)
  const { data: chapters, loading, reload } = useApi<Chapter[]>(`/books/${book.id}/chapters`)
  const { data: reads, reload: reloadReads } = useApi<ReadStat[]>(`/books/${book.id}/reads`)

  // content id -> readers, so each section row can say whether anyone opened it
  const readBy = new Map((reads || []).map((r) => [r.content_id, r]))

  const refresh = () => { reload(); reloadReads(); onChanged() }

  // While the server is generating, keep the card fresh so new sections appear on their own.
  // (The callbacks live in a ref: onChanged is a new function on every render, and a
  // dependency on it would restart the timer before it ever fired.)
  const tick = useRef(() => {})
  tick.current = () => { reload(); onChanged() }
  useEffect(() => {
    if (!book.generating) return
    const t = setInterval(() => tick.current(), 8000)
    return () => clearInterval(t)
  }, [book.generating])

  const missing = book.content_missing || 0
  const drafts = book.content_draft || 0

  // Make only what is missing (a run the AI credits or a restart cut short). Finished
  // sections are never redone — "Regenerate All Content" on a chapter is for that.
  const generateMissing = async () => {
    setBusy(true)
    try {
      const r = await api<{ started: boolean; missing: number }>(`/books/${book.id}/generate-missing`, { method: 'POST' })
      toast(r.started ? `Generating ${r.missing} missing section${r.missing === 1 ? '' : 's'}…` : 'Already generating', 'ok'); onChanged()
    } catch (e) { toast(e instanceof ApiError ? e.message : 'Could not start', 'err') } finally { setBusy(false) }
  }

  // Every generated draft goes live at once, with the chapter and book switches turned on.
  // For after the admin has read them (Preview); a section can still be hidden one by one.
  const publishAll = async () => {
    if (!window.confirm(`Publish all ${drafts} generated section${drafts === 1 ? '' : 's'} of "${book.title}"? The students it is shared with will see them. Read them first (Preview).`)) return
    setBusy(true)
    try {
      const r = await api<{ sections: number }>(`/books/${book.id}/publish-ready`, { method: 'POST' })
      toast(`Published ${r.sections} section${r.sections === 1 ? '' : 's'}`, 'ok'); refresh()
    } catch (e) { toast(e instanceof ApiError ? e.message : 'Could not publish', 'err') } finally { setBusy(false) }
  }

  const setPublished = async (published: boolean) => {
    // The master gate. Releasing a book whose sections are all still draft would
    // show students an empty shelf, so say so rather than letting it look broken.
    if (published && book.content_published === 0) {
      toast('Nothing is published inside this book yet — release a section first.', 'err')
      return
    }
    setBusy(true)
    try {
      await api(`/books/${book.id}/publish`, { method: 'POST', body: { published } })
      toast(published
        ? (book.recipients ? `Visible to the ${book.recipients} student${book.recipients === 1 ? '' : 's'} it is shared with` : 'Visible — but shared with nobody yet. Choose students.')
        : 'Book hidden from students', published && !book.recipients ? 'err' : 'ok')
      onChanged()
    } catch (e) { toast(e instanceof ApiError ? e.message : 'Could not update', 'err') } finally { setBusy(false) }
  }

  const remove = async () => {
    if (!window.confirm(`Delete "${book.title}" and everything generated from it? This cannot be undone.`)) return
    setBusy(true)
    try {
      await api(`/books/${book.id}`, { method: 'DELETE' })
      toast('Book deleted', 'ok'); onChanged()
    } catch (e) { toast(e instanceof ApiError ? e.message : 'Could not delete', 'err') } finally { setBusy(false) }
  }

  const copyTitle = () => {
    navigator.clipboard?.writeText(book.title).then(() => {
      setCopied(true); setTimeout(() => setCopied(false), 1400)
    }).catch(() => toast('Could not copy', 'err'))
  }

  const meta = [
    book.class_level ? `Class ${book.class_level}` : 'All classes',
    book.subject,
    book.page_count ? `${book.page_count} pages` : null,
    `${book.chapters} chapter${book.chapters === 1 ? '' : 's'}`,
    `${book.content_published} published`,
    timeAgo(book.created_at),
  ].filter(Boolean).join(' · ')

  return (
    <div className="bk-book" id={`book-${book.id}`} style={{ animationDelay: `${Math.min(index, 8) * 55}ms` }}>
      <div className="bk-book-head">
        <span className="bk-book-ic"><BookUp size={21} /></span>

        <div style={{ minWidth: 0, flex: '1 1 260px' }}>
          <div className="bk-title-row">
            <span className="bk-book-title">{book.title}</span>
            <button className="bk-icon-btn" style={{ width: 26, height: 26 }} onClick={copyTitle}
              aria-label="Copy book title" title="Copy title">
              {copied ? <Check size={13} style={{ color: '#12A06A' }} /> : <Copy size={13} />}
            </button>
            {book.status === 'ready'
              ? <span className="bk-chip live"><CheckCircle2 size={12} /> Ready</span>
              : book.status === 'failed'
                ? <span className="bk-chip failed"><AlertTriangle size={12} /> Failed</span>
                : <span className="bk-chip working"><Loader2 size={12} className="bk-spin" /> {book.status}</span>}
            {book.generating && <span className="bk-chip working"><Loader2 size={12} className="bk-spin" /> Generating…</span>}
            <span className={`bk-chip${book.published ? ' live' : ''}`}>
              {book.published ? <Eye size={12} /> : <EyeOff size={12} />} {book.published ? 'Visible' : 'Hidden'}
            </span>
          </div>
          <div className="bk-meta">{meta}</div>
          {book.error && <div className="bk-meta" style={{ color: '#DC2626' }}>
            {book.status === 'ready' ? `Last generation failed: ${book.error}` : book.error}
          </div>}
        </div>

        <div className={`bk-gate${book.published ? ' on' : ''}`}>
          <Sw on={book.published} disabled={!editable || busy || book.status !== 'ready'}
            onChange={setPublished} label="Global student visibility" />
          <span style={{ fontSize: 12.5, fontWeight: 600 }}>Global Student Visibility:</span>
          <LiveTag on={book.published} offText="Hidden" />
        </div>

        <Kebab items={editable && allowDelete ? [{ label: 'Delete book', icon: Trash2, danger: true, onClick: remove, disabled: busy }] : []} />
      </div>

      {/* The three steps, in order:
            1. Chapters — found on upload; nothing is generated yet. The admin checks how
               many there are and their names (rename / split / merge from each ⋮), then
               presses Generate.
            2. Generate — notes, resources, practice and quiz for every chapter (drafts).
            3. Review & publish — nothing reaches a student until it is published AND the
               book, chapter and section switches are on. */}
      {book.status === 'ready' && (() => {
        const fresh = book.content_total === 0 && !book.generating
        const step = fresh ? 1 : book.generating || missing > 0 ? 2 : 3
        const n = book.chapters
        return (
          <div className="bk-share" style={{ flexWrap: 'wrap', alignItems: 'center' }}>
            <span className="row gap-6" style={{ fontSize: 11.5, fontWeight: 800, letterSpacing: 0.4 }}>
              {['Chapters', 'Generate', 'Review & publish'].map((label, k) => (
                <span key={label} style={{
                  padding: '3px 9px', borderRadius: 999,
                  background: k + 1 === step ? '#4F46E5' : k + 1 < step ? '#E0E7FF' : 'transparent',
                  color: k + 1 === step ? '#fff' : k + 1 < step ? '#3730A3' : 'var(--faint)',
                  border: k + 1 > step ? '1px solid var(--hair)' : '1px solid transparent',
                }}>{k + 1 < step ? '✓' : `${k + 1}.`} {label}</span>
              ))}
            </span>
            <span style={{ fontWeight: 700, fontSize: 13 }}>
              {fresh ? `${n} chapter${n === 1 ? '' : 's'} found — check the names and pages below`
                : book.generating ? 'Generating notes, resources, practice and quiz…'
                : [drafts ? `${drafts} section${drafts === 1 ? '' : 's'} waiting for review` : null,
                   missing ? `${missing} not made yet` : null].filter(Boolean).join(' · ') || 'Everything is reviewed'}
            </span>
            {fresh && <span className="faint" style={{ fontSize: 12.5, flexBasis: '100%' }}>
              Wrong split? Use each chapter&apos;s ⋮ menu to rename, split or merge it — before generating, so no AI work is wasted.
            </span>}
            {!fresh && !book.generating && drafts > 0 && <span className="faint" style={{ fontSize: 12.5 }}>· Students see nothing until you publish</span>}
            {editable && (
              <span className="row gap-6" style={{ marginLeft: 'auto' }}>
                {fresh && (
                  <button className="btn btn-primary sm" onClick={generateMissing} disabled={busy}>
                    <Sparkles size={13} /> Chapters are right — Generate ({n * 4} sections)
                  </button>
                )}
                {!fresh && !book.generating && missing > 0 && (
                  <button className="btn btn-ghost sm" onClick={generateMissing} disabled={busy}>
                    <Sparkles size={13} /> Generate missing ({missing})
                  </button>
                )}
                {drafts > 0 && (
                  <button className="btn btn-primary sm" onClick={publishAll} disabled={busy}>
                    <Check size={13} /> Publish all ready ({drafts})
                  </button>
                )}
              </span>
            )}
          </div>
        )
      })()}

      {/* Who can see it. A book reaches ONLY these students — never a whole class. */}
      <div className="bk-share">
        <Users size={15} />
        <span style={{ fontWeight: 700 }}>
          {book.recipients ? `Shared with ${book.recipients} student${book.recipients === 1 ? '' : 's'}` : 'Not shared with any student yet'}
        </span>
        {book.published && !book.recipients && <span style={{ color: '#B45309', fontSize: 12.5 }}>· Visible, but nobody can see it until you choose students</span>}
        <button className="btn btn-ghost sm" style={{ marginLeft: 'auto' }} onClick={() => setSharing(true)}>
          <UserPlus size={13} /> {editable ? 'Choose students' : 'See students'}
        </button>
      </div>
      <ShareDialog open={sharing} book={book} editable={editable} onClose={() => setSharing(false)} onChanged={onChanged} />

      <div className="bk-chapters">
        {loading
          ? <div style={{ padding: 16 }}><Skel h={44} /><div style={{ height: 8 }} /><Skel h={44} /></div>
          : !chapters?.length
            ? <div style={{ padding: 16 }} className="faint">No chapters were detected in this PDF.</div>
            : chapters.map((c, i) => (
              <ChapterBlock key={c.id} chapter={c} index={i} editable={editable}
                defaultOpen={i === 0 && book.content_total > 0} onChanged={refresh} readBy={readBy} />
            ))}
      </div>
    </div>
  )
}

/* ═══════════════════════════ share with students ═══════════════════════════ */

const who = (r: { name: string | null; email: string | null }) => r.name || r.email || 'Student'

function useDebounced<T>(value: T, ms: number) {
  const [v, setV] = useState(value)
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t) }, [value, ms])
  return v
}

/**
 * Who this book is shared with: the current students (each removable) and a search to
 * add more — by class (defaults to the book's) and name, email or school. Uses the same
 * student list as Student Content.
 */
export function ShareDialog({ open, book, editable, onClose, onChanged }: {
  open: boolean; book: Book; editable: boolean; onClose: () => void; onChanged: () => void
}) {
  const toast = useToast()
  const meta = useApi<{ classes: { value: number; label: string }[] }>(open ? '/users/meta' : null)
  const { data: current, loading: loadingCur, reload } = useApi<Recipient[]>(open ? `/books/${book.id}/recipients` : null)
  const [klass, setKlass] = useState('')
  const [search, setSearch] = useState('')
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const debounced = useDebounced(search, 300)
  useEffect(() => { if (open) { setKlass(book.class_level ? String(book.class_level) : ''); setSearch(''); setPicked(new Set()) } }, [open, book.class_level])
  const { data, loading } = useApi<{ rows: StudentRow[] }>(open && editable ? '/student-content/students' : null, { class: klass, search: debounced, pageSize: 200 })
  const have = new Set((current || []).map((r) => r.id))
  const rows = (data?.rows || []).filter((r) => !have.has(r.id))
  const flip = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const allOn = rows.length > 0 && rows.every((r) => picked.has(r.id))

  async function add() {
    setBusy(true)
    try {
      await api(`/books/${book.id}/recipients`, { method: 'POST', body: { studentIds: [...picked] } })
      toast(`Shared with ${picked.size} student${picked.size === 1 ? '' : 's'}`, 'ok')
      setPicked(new Set()); reload(); onChanged()
    } catch (e) { toast(e instanceof ApiError ? e.message : 'Could not share', 'err') } finally { setBusy(false) }
  }
  async function removeOne(r: Recipient) {
    if (!window.confirm(`Stop sharing "${book.title}" with ${who(r)}? They will no longer see it.`)) return
    setBusy(true)
    try {
      await api(`/books/${book.id}/recipients/${r.id}`, { method: 'DELETE' })
      toast(`Removed ${who(r)}`, 'ok'); reload(); onChanged()
    } catch (e) { toast(e instanceof ApiError ? e.message : 'Could not remove', 'err') } finally { setBusy(false) }
  }

  return (
    <Modal open={open} onClose={onClose} title={`Share “${book.title}”`} width={600}
      footer={<>
        <button className="btn btn-ghost" onClick={onClose} disabled={busy}>Done</button>
        {editable && <button className="btn btn-primary" onClick={add} disabled={busy || !picked.size}><UserPlus size={14} /> Share with {picked.size || ''}</button>}
      </>}>
      <div className="col gap-12">
        <div className="faint" style={{ fontSize: 12.5 }}>
          Only the students listed here can see this book, its chapters, notes, practice and quizzes — once the book, chapter and section switches are on.
        </div>

        <div>
          <div style={{ fontWeight: 800, fontSize: 13, marginBottom: 6 }}>Shared with ({(current || []).length})</div>
          {loadingCur && !current ? <Skel h={40} />
            : !(current || []).length ? <div className="faint" style={{ fontSize: 12.5 }}>Nobody yet.</div>
            : <div style={{ maxHeight: 160, overflowY: 'auto', border: '1px solid var(--hair)', borderRadius: 10 }}>
                {(current || []).map((r) => (
                  <div key={r.id} className="row gap-10" style={{ padding: '7px 10px', borderBottom: '1px solid var(--hair)', alignItems: 'center' }}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontWeight: 700, fontSize: 13 }}>{who(r)}</div>
                      <div className="faint" style={{ fontSize: 11.5 }}>{[r.grade, r.email].filter(Boolean).join(' · ')}</div>
                    </div>
                    {editable && <button className="btn btn-ghost sm" onClick={() => removeOne(r)} disabled={busy} aria-label={`Remove ${who(r)}`}><X size={13} /> Remove</button>}
                  </div>
                ))}
              </div>}
        </div>

        {editable && (
          <div className="col gap-8">
            <div style={{ fontWeight: 800, fontSize: 13 }}>Add students</div>
            <div className="row gap-8">
              <select className="select" style={{ width: 'auto' }} value={klass} onChange={(e) => { setKlass(e.target.value); setPicked(new Set()) }} aria-label="Class">
                <option value="">All classes</option>
                {(meta.data?.classes || []).map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              </select>
              <div className="search grow"><Search size={16} /><input className="input" placeholder="Search name, email or school…" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
            </div>
            {rows.length > 1 && (
              <label className="row gap-8" style={{ fontSize: 12.5, cursor: 'pointer', alignItems: 'center' }}>
                <input type="checkbox" checked={allOn} onChange={() => setPicked(allOn ? new Set() : new Set(rows.map((r) => r.id)))} />
                Select all {rows.length} shown
              </label>
            )}
            <div style={{ maxHeight: 260, overflowY: 'auto' }}>
              {loading && !data ? <Skel h={100} />
                : !rows.length ? <div className="faint" style={{ fontSize: 12.5, padding: 8 }}>No more students here — try another class or search.</div>
                : rows.map((r) => (
                  <label key={r.id} className="row gap-10" style={{ padding: '7px 4px', borderBottom: '1px solid var(--hair)', alignItems: 'center', cursor: 'pointer' }}>
                    <input type="checkbox" checked={picked.has(r.id)} onChange={() => flip(r.id)} aria-label={`Select ${who(r)}`} />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontWeight: 700, fontSize: 13 }}>{who(r)}</div>
                      <div className="faint" style={{ fontSize: 11.5 }}>{[r.grade, r.school || r.email].filter(Boolean).join(' · ')}</div>
                    </div>
                  </label>
                ))}
            </div>
          </div>
        )}
      </div>
    </Modal>
  )
}
