'use client'

/**
 * Personalized section — the admin side of the PDF pipeline.
 *
 * Upload a PDF, the server extracts it and splits it into chapters, then each
 * chapter generates four kinds of content into its own sub-section: Notes,
 * Resources, Practice Questions and Quiz.
 *
 * A book is shared with chosen STUDENTS (not a class): only they can ever see it
 * ("Shared with" on each book; server table book_recipients).
 *
 * THREE more gates stand between generated content and a shared student, and all
 * three default closed:
 *   1. the book's Global Student Visibility switch
 *   2. the chapter's Chapter Visible switch
 *   3. each section's own Visible to Students switch
 * The server checks all three in one query (books.service visibleContent), so a
 * gate shown here is a gate that actually holds.
 *
 * Publishing is never a single click on a tile: a section is opened, read, and
 * released from inside the review window. Generated material is occasionally
 * wrong, and once students have it, it is the platform's content, not the model's.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  BookUp, FileText, Sparkles, Eye, EyeOff, Trash2, RefreshCw,
  CheckCircle2, CircleDashed, AlertTriangle, ChevronRight, Loader2, Copy, Check,
  NotebookPen, ListChecks, PencilRuler, Library, MoreVertical, Clock, Zap, Tags, Pencil, Scissors, Merge, BarChart3,
  Users, UserPlus, Search, X,
} from 'lucide-react'
import { useApi } from '@/components/useApi'
import { Modal } from '@/components/Modal'
import { Card, PageHero, EmptyState, ErrorState, Badge, Skel } from '@/components/ui'
import { useAuth } from '@/lib/auth'
import { useToast } from '@/lib/toast'
import { api, upload as uploadFile, ApiError } from '@/lib/api'
import { timeAgo } from '@/lib/format'

import {
  SECTIONS, kChars, Sw, LiveTag, StatusChip, Kebab, ConceptStrip, SplitDialog, ChapterBlock, SectionRow, ContentPreview, PayloadView,
  BookStyles,
} from '@/components/books/BookChapters'
import type {
  Kind, SecState, ContentRow, FullContent, SubjectOption, ReadStat, ConceptLink, Chapter, Book, Recipient, StudentRow,
} from '@/components/books/BookChapters'
import Link from 'next/link'
import { useRouter } from 'next/navigation'

/* ═══════════════════════════ page ═══════════════════════════ */

export default function BooksPage() {
  const { can } = useAuth()
  const editable = can('content.edit')
  const { data, loading, error, reload } = useApi<Book[]>('/books')

  return (
    <>
      <PageHero
        eyebrow="Content"
        title="Personalized section"
        subtitle="Upload a PDF, generate notes, resources, practice and quizzes per chapter, then choose exactly what students see."
      />

      {editable && <UploadPanel onDone={reload} />}

      <div style={{ marginTop: 16 }}>
        {loading ? (
          <Card><Skel h={20} /><div style={{ height: 12 }} /><Skel h={16} w="62%" /></Card>
        ) : error ? (
          <ErrorState message={error} onRetry={reload} />
        ) : !data?.length ? (
          <Card>
            <EmptyState
              icon={BookUp}
              title="No books yet"
              message={editable
                ? 'Upload a PDF above and it will be split into chapters automatically.'
                : 'Books will appear here once an admin uploads one.'}
            />
          </Card>
        ) : (
          <div className="bk-list">
            {data.map((b, i) => <BookRow key={b.id} book={b} index={i} />)}
          </div>
        )}
      </div>

      <BookStyles />
    </>
  )
}

/* ═══════════════════════════ upload ═══════════════════════════ */

function UploadPanel({ onDone }: { onDone: () => void }) {
  const toast = useToast()
  const router = useRouter()
  const inputRef = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const [busy, setBusy] = useState(false)
  const [pct, setPct] = useState(0)
  const [stage, setStage] = useState('')
  const [title, setTitle] = useState('')
  // '' means "not chosen yet" and 'all' means "deliberately every class". The two
  // used to be the same value, which is how a book nobody had thought about
  // reached every student from Class 6 to 12.
  const [klass, setKlass] = useState('')
  const [subject, setSubject] = useState('')
  const { data: meta } = useApi<{ subjects: SubjectOption[] }>('/books/meta')

  const send = useCallback(async (file: File) => {
    if (!/\.pdf$/i.test(file.name)) { toast('Only PDF files can be uploaded.', 'err'); return }
    if (file.size > 40 * 1024 * 1024) { toast('That PDF is over 40 MB. Split it or compress it first.', 'err'); return }
    if (!klass) { toast('Choose a class first — "All classes" is a choice, not a default.', 'err'); return }

    const form = new FormData()
    form.append('file', file)
    form.append('title', (title || file.name.replace(/\.pdf$/i, '')).trim())
    if (klass && klass !== 'all') form.append('classLevel', klass)
    if (subject) form.append('subjectId', subject)

    setBusy(true); setPct(0); setStage('Uploading…')
    try {
      const out: any = await uploadFile('/books', form, (p) => {
        setPct(p)
        // Once the bytes are sent the server is parsing, and no further progress
        // event will arrive. Saying so beats a bar frozen at 100%.
        if (p >= 100) setStage('Reading the PDF and finding chapters…')
      })
      if (out?.duplicate) {
        toast(`Already uploaded as "${out.book.title}" — opening it.`, 'ok')
      } else {
        toast(`Found ${out.chapters} chapter${out.chapters === 1 ? '' : 's'} in ${out.pages} pages — check them, then press Generate.`, 'ok')
      }
      setTitle(''); setKlass(''); setSubject('')
      onDone()
      // Straight into the book's own page: chapters, AI material, review and sharing all live there.
      const bookId = out?.duplicate ? out.book?.id : out?.bookId
      if (bookId) router.push(`/books/${bookId}`)
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'Upload failed.', 'err')
    } finally {
      setBusy(false); setPct(0); setStage('')
    }
  }, [title, klass, subject, toast, onDone, router])

  return (
    <Card>
      <div className="row gap-8" style={{ flexWrap: 'wrap', marginBottom: 12 }}>
        <input
          className="input" placeholder="Title (defaults to the filename)"
          value={title} onChange={(e) => setTitle(e.target.value)} disabled={busy}
          style={{ flex: '1 1 240px' }}
        />
        <select className="select" value={klass} onChange={(e) => setKlass(e.target.value)} disabled={busy}
          style={{ width: 'auto', borderColor: klass ? undefined : 'var(--indigo)' }} aria-label="Class">
          <option value="">Class… (required)</option>
          {/* Primary classes are here because content now exists for them (Class 3
              and 4 were seeded from the examin8 batch). Without them the only way to
              reach a Class 4 student was "All classes", which also handed the book to
              every senior. Keep in step with CLASSES in the in-app admin's
              src/screens/admin/books/UploadBookSheet.js. */}
          {[3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((c) => <option key={c} value={c}>Class {c}</option>)}
          <option value="all">All classes</option>
        </select>

        {/* The subject is not a label: it is the filter the concept matcher
            searches within. Filed under nothing, a chapter is matched against
            every concept in every subject, which is how a maths chapter picks up
            trigonometry it never mentions. The counts say which choices help. */}
        <select className="select" value={subject} onChange={(e) => setSubject(e.target.value)} disabled={busy}
          style={{ width: 'auto' }} aria-label="Subject">
          <option value="">Subject… (recommended)</option>
          {(meta?.subjects || []).map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}{s.concepts ? ` · ${s.concepts} concepts` : ''}
            </option>
          ))}
        </select>
      </div>

      {!subject && (
        <div className="faint" style={{ fontSize: 11.5, marginBottom: 10, display: 'flex', alignItems: 'center', gap: 6 }}>
          <AlertTriangle size={12} style={{ color: '#D97706' }} />
          Without a subject, chapters are matched against every concept in every subject — matching will be noticeably worse.
        </div>
      )}

      <div
        className={`bk-drop${over ? ' over' : ''}${busy ? ' busy' : ''}`}
        onClick={() => !busy && inputRef.current?.click()}
        onDragOver={(e) => { e.preventDefault(); if (!busy) setOver(true) }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault(); setOver(false)
          const f = e.dataTransfer.files?.[0]
          if (f && !busy) send(f)
        }}
        role="button" tabIndex={0} aria-label="Choose a PDF to upload"
        onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && !busy) inputRef.current?.click() }}
      >
        <div className="bk-drop-icon">
          {busy
            ? <Loader2 size={26} className="bk-spin" style={{ color: 'var(--accent-ink)' }} />
            : <FileText size={26} style={{ color: over ? 'var(--accent-ink)' : 'var(--muted)' }} />}
        </div>
        <div style={{ minWidth: 0 }}>
          <div className="strong" style={{ fontSize: 15 }}>
            {busy ? stage : over ? 'Drop it here' : 'Drag a PDF here, or click to choose'}
          </div>
          <div className="faint" style={{ fontSize: 12.5, marginTop: 3 }}>
            PDF up to 40 MB · chapters are detected automatically · the file is not stored after extraction
          </div>
        </div>
        {busy && <div className="bk-bar"><i style={{ width: `${pct}%` }} /></div>}
      </div>

      <input
        ref={inputRef} type="file" accept="application/pdf,.pdf" hidden
        onChange={(e) => { const f = e.target.files?.[0]; if (f) send(f); e.target.value = '' }}
      />
    </Card>
  )
}

/* ═══════════════════════════ one book in the list ═══════════════════════════ */

/**
 * A book in the list is a door: everything about it — chapters, the AI material, review,
 * publishing, who gets it — is on its own page, /books/[id].
 */
function BookRow({ book, index }: { book: Book; index: number }) {
  const drafts = book.content_draft || 0
  const missing = book.content_missing || 0
  const fresh = book.status === 'ready' && book.content_total === 0 && !book.generating
  const next = book.status === 'failed' ? { t: 'PDF could not be read', c: 'failed' }
    : book.status !== 'ready' ? { t: 'Reading the PDF…', c: 'working' }
    : fresh ? { t: 'Step 2 · check chapters, then generate', c: 'working' }
    : book.generating ? { t: 'AI is writing…', c: 'working' }
    : drafts ? { t: `${drafts} section${drafts === 1 ? '' : 's'} to review`, c: 'draft' }
    : missing ? { t: `${missing} not made — generate missing`, c: 'failed' }
    : !book.recipients ? { t: 'Ready · not given to students yet', c: 'draft' }
    : !book.published ? { t: 'Ready · book is off', c: 'draft' }
    : { t: `Live for ${book.recipients} student${book.recipients === 1 ? '' : 's'}`, c: 'live' }
  return (
    <Link href={`/books/${book.id}`} className="bk-book bk-row" style={{ animationDelay: `${Math.min(index, 8) * 45}ms` }}>
      <span className="bk-book-ic"><BookUp size={21} /></span>
      <div style={{ minWidth: 0, flex: '1 1 260px' }}>
        <div className="bk-book-title">{book.title}</div>
        <div className="bk-meta">
          {[book.class_level ? `Class ${book.class_level}` : 'All classes', book.subject,
            `${book.chapters} chapter${book.chapters === 1 ? '' : 's'}`, `${book.content_published} published`, timeAgo(book.created_at)].filter(Boolean).join(' · ')}
        </div>
      </div>
      <span className={`bk-chip ${next.c}`}>{book.generating ? <Loader2 size={12} className="bk-spin" /> : null}{next.t}</span>
      <span className="btn btn-ghost sm">Open <ChevronRight size={14} /></span>
      <style jsx global>{`
        .bk-row { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; padding: 14px 18px; color: inherit; text-decoration: none; transition: border-color .18s, transform .18s; }
        .bk-row:hover { border-color: var(--indigo); transform: translateY(-1px); }
      `}</style>
    </Link>
  )
}
