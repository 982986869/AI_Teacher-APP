'use client'

// Student Content — give a file, a video link or a note to chosen students, picked
// class by class. Nothing here is class-wide: a newly registered student shows up in
// the list with "Nothing given yet" and gets content only when an admin adds it.
// A PDF can also become AI study material (notes, practice, quiz, resources) for the same
// students: it goes through the Books pipeline, the admin generates and REVIEWS it in
// Books, then publishes — nothing AI-made reaches a student before that.
// Server: controllers/admin/studentContent.controller.js.

import { useEffect, useMemo, useState } from 'react'
import {
  Search, FileText, Link2, StickyNote, Plus, PenLine, Trash2, UserMinus, UserPlus,
  RotateCcw, ExternalLink, Check, Send, Inbox, Eye, FolderOpen, Sparkles, BookOpen,
} from 'lucide-react'
import { useApi, useDebounced } from '@/components/useApi'
import { Badge, Card, EmptyState, ErrorState, Skel } from '@/components/ui'
import { Modal, Drawer, ConfirmDialog } from '@/components/Modal'
import { Segmented, Pager } from '@/components/people/parts'
import { useAuth } from '@/lib/auth'
import { useToast } from '@/lib/toast'
import { api, upload } from '@/lib/api'
import { S } from '@/lib/theme'
import { fmtDate, timeAgo } from '@/lib/format'
import type { Book, SubjectOption } from '@/components/books/BookChapters'
import Link from 'next/link'
import { useRouter } from 'next/navigation'

type Kind = 'file' | 'link' | 'note'
interface StudentRow {
  id: string; name: string | null; email: string | null; phone: string | null; grade: string | null
  school: string | null; createdAt: string; isActive: boolean; itemCount: number; lastGivenAt: string | null
}
interface Item {
  id: string; title: string; kind: Kind; subject: string | null; chapter: string | null; note: string | null
  fileUrl: string | null; fileName: string | null; fileSize: number | null; fileMime: string | null
  linkUrl: string | null; classLevel: number | null; createdByName: string | null
  createdAt: string; updatedAt: string; deletedAt: string | null
  recipientCount?: number; openedCount?: number; addedAt?: string; openedAt?: string | null
  bookId?: string | null
  ai?: {
    id: string; status: string; error: string | null; published: boolean; chapters: number
    draft: number; published_sections: number; hidden_live?: number; generating?: boolean
    missing?: number   // sections (notes/quiz/practice/resource × chapters) not made yet
  } | null
}
interface Recipient { id: string; name: string | null; email: string | null; grade: string | null; school: string | null; addedAt: string; openedAt: string | null }

const MAX_MB = 40
const KIND_META: Record<Kind, { label: string; icon: typeof FileText; tone: 'blue' | 'purple' | 'gold' }> = {
  file: { label: 'File', icon: FileText, tone: 'blue' },
  link: { label: 'Video / link', icon: Link2, tone: 'purple' },
  note: { label: 'Note', icon: StickyNote, tone: 'gold' },
}
const nameOf = (s: { name: string | null; email: string | null; phone?: string | null }) => s.name || s.email || s.phone || 'Unnamed student'
const sizeOf = (b: number | null) => (b == null ? '' : b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`)
const openUrl = (it: Item) => (it.kind === 'file' ? it.fileUrl : it.kind === 'link' ? it.linkUrl : null)

function KindBadge({ kind }: { kind: Kind }) {
  const m = KIND_META[kind]; const Icon = m.icon
  return <Badge tone={m.tone} dot={false}><span className="row gap-4"><Icon size={11} /> {m.label}</span></Badge>
}

function Check18({ on, onClick, label }: { on: boolean; onClick: () => void; label: string }) {
  return (
    <button type="button" className={`checkbox ${on ? 'checked' : ''}`} onClick={(e) => { e.stopPropagation(); onClick() }} aria-label={label} aria-pressed={on}>
      {on && <Check size={12} strokeWidth={3} />}
    </button>
  )
}

export default function StudentContentPage() {
  const { can } = useAuth()
  const editable = can('content.edit')
  const [tab, setTab] = useState<'students' | 'sent'>('students')
  const meta = useApi<{ classes: { value: number; label: string }[] }>('/users/meta')
  const classes = meta.data?.classes || []
  // '' = all classes. The page opens on everyone, newest first, so a student who just
  // registered is on top whatever class they chose, and searching an email finds them.
  const [klass, setKlass] = useState('')

  return (
    <div className="col gap-16">
      <div className="page-head">
        <div>
          <h1 className="h1">Student Content</h1>
          <div className="sub">Give files, video links and notes to individual students. Pick a class, tick the students, and send. New students appear here with <b>Nothing given yet</b>.</div>
        </div>
      </div>

      <div className="row gap-12 wrap" style={{ alignItems: 'center' }}>
        <div className="tabs">
          <button className={`tab ${tab === 'students' ? 'active' : ''}`} onClick={() => setTab('students')}>Students</button>
          <button className={`tab ${tab === 'sent' ? 'active' : ''}`} onClick={() => setTab('sent')}>Sent items</button>
        </div>
        <select className="select" style={{ width: 'auto' }} value={klass} onChange={(e) => setKlass(e.target.value)} aria-label="Class">
          <option value="">All classes</option>
          {classes.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
        </select>
      </div>

      {tab === 'students'
        ? <StudentsTab klass={klass} editable={editable} />
        : <SentTab klass={klass} editable={editable} />}
    </div>
  )
}

// ─── Students tab ──────────────────────────────────────────────────────────────
function StudentsTab({ klass, editable }: { klass: string; editable: boolean }) {
  const [search, setSearch] = useState('')
  const [onlyEmpty, setOnlyEmpty] = useState(false)
  const [page, setPage] = useState(1)
  const [picked, setPicked] = useState<Record<string, string>>({}) // id → name
  const [giving, setGiving] = useState(false)
  const [open, setOpen] = useState<StudentRow | null>(null)
  const debounced = useDebounced(search, 300)

  useEffect(() => { setPage(1) }, [debounced, onlyEmpty, klass])
  useEffect(() => { setPicked({}) }, [klass])

  const params = useMemo(() => ({ class: klass, search: debounced, empty: onlyEmpty ? '1' : '', page, pageSize: 50 }), [klass, debounced, onlyEmpty, page])
  const { data, loading, error, reload } = useApi<{ rows: StudentRow[]; total: number; page: number; totalPages: number; emptyCount: number }>('/student-content/students', params)
  const rows = data?.rows || []
  const pickedIds = Object.keys(picked)
  const allOnPage = rows.length > 0 && rows.every((r) => picked[r.id])

  const toggle = (r: StudentRow) => setPicked((p) => { const n = { ...p }; if (n[r.id]) delete n[r.id]; else n[r.id] = nameOf(r); return n })
  const togglePage = () => setPicked((p) => {
    const n = { ...p }
    if (allOnPage) rows.forEach((r) => delete n[r.id]); else rows.forEach((r) => { n[r.id] = nameOf(r) })
    return n
  })

  return (
    <>
      <div className="list-toolbar">
        <div className="search"><Search size={16} /><input className="input" placeholder="Search name, email, phone or school…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search students" /></div>
        <Segmented value={onlyEmpty ? 'empty' : ''} onChange={(v) => setOnlyEmpty(v === 'empty')}
          options={[{ value: '', label: 'All students' }, { value: 'empty', label: `Nothing given yet${data ? ` (${data.emptyCount})` : ''}` }]} />
      </div>

      {editable && pickedIds.length > 0 && (
        <div className="bulk-bar">
          <b>{pickedIds.length} selected</b>
          <button className="btn btn-ghost sm" onClick={() => setPicked({})}>Clear</button>
          <button className="btn btn-primary sm ml-auto" onClick={() => setGiving(true)}><Send size={14} /> Give content</button>
        </div>
      )}

      <Card style={{ padding: 0 }}>
        {loading && !data ? <div style={{ padding: 14 }}>{Array.from({ length: 6 }).map((_, i) => <Skel key={i} h={44} r={10} style={{ marginBottom: 8 }} />)}</div>
          : error ? <ErrorState message={error} onRetry={reload} />
          : !rows.length ? <EmptyState icon={Inbox} title={onlyEmpty ? 'Everyone has content' : 'No students found'} message={onlyEmpty ? 'Every student here has been given something.' : 'No student matches. Try All classes, or check the spelling.'} />
          : (
            <div className="table-wrap">
              <table className="tbl">
                <thead>
                  <tr>
                    {editable && <th className="checkbox-cell"><Check18 on={allOnPage} onClick={togglePage} label="Select all on this page" /></th>}
                    <th>Student</th><th>Class</th><th>School</th><th>Joined</th><th>Content</th><th>Last given</th><th />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} className={picked[r.id] ? 'selected' : ''} style={{ cursor: 'pointer' }} onClick={() => setOpen(r)}>
                      {editable && <td className="checkbox-cell"><Check18 on={!!picked[r.id]} onClick={() => toggle(r)} label={`Select ${nameOf(r)}`} /></td>}
                      <td><div className="strong">{nameOf(r)}</div><div className="faint" style={{ fontSize: 11.5 }}>{r.email || r.phone || '—'}</div></td>
                      <td>{r.grade || '—'}</td>
                      <td>{r.school || '—'}</td>
                      <td title={fmtDate(r.createdAt)}>{timeAgo(r.createdAt)}</td>
                      <td>{r.itemCount ? <Badge tone="emerald" dot={false}>{r.itemCount} item{r.itemCount === 1 ? '' : 's'}</Badge> : <Badge tone="gold">Nothing given yet</Badge>}</td>
                      <td>{r.lastGivenAt ? timeAgo(r.lastGivenAt) : '—'}</td>
                      <td style={{ textAlign: 'right' }}><button className="btn btn-ghost sm" onClick={(e) => { e.stopPropagation(); setOpen(r) }}><FolderOpen size={13} /> Open</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        {data && <Pager page={data.page} totalPages={data.totalPages} total={data.total} onPage={setPage} />}
      </Card>

      <GiveModal open={giving} onClose={() => setGiving(false)} klass={klass} students={picked}
        onSent={() => { setGiving(false); setPicked({}); reload() }} />
      <StudentDrawer student={open} klass={klass} editable={editable} onClose={() => setOpen(null)} onChanged={reload} />
    </>
  )
}

// ─── Give content (create) ───────────────────────────────────────────────────
function GiveModal({ open, onClose, klass, students, onSent }: {
  open: boolean; onClose: () => void; klass: string; students: Record<string, string>; onSent: () => void
}) {
  const toast = useToast()
  const router = useRouter()
  const [kind, setKind] = useState<Kind>('file')
  const [form, setForm] = useState({ title: '', subject: '', subjectId: '', chapter: '', note: '', linkUrl: '' })
  const [file, setFile] = useState<File | null>(null)
  const [pct, setPct] = useState<number | null>(null)
  // 'share' = just the file · 'ai' = the file + AI study material made from it (PDF only)
  const [mode, setMode] = useState<'share' | 'ai'>('share')
  // The same subject list as Books. For AI material the subject is what the concept
  // matcher filters on, so it is picked from the list, not typed.
  const { data: meta } = useApi<{ subjects: SubjectOption[] }>(open ? '/books/meta' : null)
  useEffect(() => { if (open) { setKind('file'); setForm({ title: '', subject: '', subjectId: '', chapter: '', note: '', linkUrl: '' }); setFile(null); setPct(null); setMode('share') } }, [open])
  const isPdf = !!file && (file.type === 'application/pdf' || /\.pdf$/i.test(file.name))
  useEffect(() => { if (!isPdf) setMode('share') }, [isPdf])

  const ids = Object.keys(students)
  const names = Object.values(students)
  const busy = pct != null

  async function send() {
    if (!form.title.trim()) return toast('Give it a title', 'err')
    if (kind === 'file' && !file) return toast('Choose a file', 'err')
    if (kind === 'file' && file && file.size > MAX_MB * 1048576) return toast(`The file is over ${MAX_MB} MB`, 'err')
    if (kind === 'link' && !/^https?:\/\//i.test(form.linkUrl.trim())) return toast('Paste a link starting with https://', 'err')
    if (kind === 'note' && !form.note.trim()) return toast('Write the note', 'err')
    const fd = new FormData()
    fd.append('kind', kind)
    fd.append('title', form.title.trim())
    fd.append('subject', form.subject)
    if (form.subjectId) fd.append('subjectId', form.subjectId)
    fd.append('chapter', form.chapter)
    fd.append('note', form.note)
    if (kind === 'link') fd.append('linkUrl', form.linkUrl.trim())
    if (klass) fd.append('classLevel', klass)
    fd.append('studentIds', JSON.stringify(ids))
    if (kind === 'file' && file) fd.append('file', file)
    if (kind === 'file' && mode === 'ai') fd.append('ai', '1')
    setPct(0)
    try {
      const r = await upload<{ recipientCount: number; ai?: { bookId: string | null; error: string | null; chapters?: number } | null }>('/student-content', fd, setPct)
      if (r.ai && !r.ai.bookId) toast(`Sent to ${r.recipientCount}, but no AI material: ${r.ai.error}`, 'err')
      else if (r.ai) toast(`Sent to ${r.recipientCount}. ${r.ai.chapters ?? 'The'} chapter(s) found — check them, then press Generate.`, 'ok')
      else toast(`Sent to ${r.recipientCount} student${r.recipientCount === 1 ? '' : 's'}`, 'ok')
      onSent()
      if (r.ai?.bookId) router.push(`/student-content/book/${r.ai.bookId}`)
    } catch (e: any) { toast(e?.message || 'Could not send', 'err'); setPct(null) }
  }

  return (
    <Modal open={open} onClose={() => !busy && onClose()} title="Give content" width={600}
      footer={<>
        <button className="btn btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
        <button className="btn btn-primary" onClick={send} disabled={busy || !ids.length}><Send size={14} /> {busy ? `Sending… ${pct}%` : `Send to ${ids.length}`}</button>
      </>}>
      <div className="col gap-14">
        <div style={{ fontSize: 12.5, fontWeight: 600, color: S.muted }}>
          To: <b style={{ color: 'var(--ink)' }}>{names.slice(0, 4).join(', ')}{names.length > 4 ? ` and ${names.length - 4} more` : ''}</b>
        </div>
        <Segmented value={kind} onChange={(v) => setKind(v as Kind)}
          options={[{ value: 'file', label: 'File (PDF / image / Word)' }, { value: 'link', label: 'Video / link' }, { value: 'note', label: 'Note' }]} />
        <ItemFields form={form} setForm={setForm} kind={kind} subjects={meta?.subjects} />
        {kind === 'file' && (
          <div className="field">
            <label>File — PDF, JPG, PNG, WebP, GIF or Word, up to {MAX_MB} MB</label>
            <input className="input" type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,.gif,.doc,.docx,application/pdf,image/*"
              onChange={(e) => setFile(e.target.files?.[0] || null)} disabled={busy} />
            {file && <div className="faint" style={{ fontSize: 11.5, fontWeight: 600 }}>{file.name} · {sizeOf(file.size)}</div>}
          </div>
        )}
        {kind === 'file' && (
          <div className="field">
            <label>What should students get?</label>
            <Segmented value={mode} onChange={(v) => { if (v === 'ai' && !isPdf) { toast(file ? 'AI study material needs a PDF' : 'Choose a PDF first', 'err'); return } setMode(v as 'share' | 'ai') }}
              options={[{ value: 'share', label: 'Just the file' }, { value: 'ai', label: 'File + AI study material' }]} />
            {mode === 'ai' ? (
              <div style={{ fontSize: 12, color: S.muted, lineHeight: 1.5 }}>
                <Sparkles size={12} style={{ verticalAlign: -1 }} /> Same as Books, in 3 steps: <b>1.</b> the PDF is split into chapters — open it and check
                how many were found; <b>2.</b> press Generate for <b>notes, resources, practice and quiz</b>; <b>3.</b> review and publish.
                Students see the AI material only after you publish. They get the file straight away.
                {!form.subjectId && <div style={{ color: '#B45309', marginTop: 4 }}>Pick a subject above — without it, chapters are matched against every subject and results are noticeably worse.</div>}
              </div>
            ) : (
              <div className="faint" style={{ fontSize: 12 }}>
                {file && !isPdf ? 'AI study material can only be made from a PDF.' : 'Students get the file as it is.'}
              </div>
            )}
          </div>
        )}
        {busy && <div style={{ height: 6, borderRadius: 4, background: 'var(--hair)' }}><div style={{ width: `${pct}%`, height: '100%', borderRadius: 4, background: S.indigo, transition: 'width .2s' }} /></div>}
      </div>
    </Modal>
  )
}

function ItemFields({ form, setForm, kind, subjects }: { form: any; setForm: (f: any) => void; kind: Kind; subjects?: SubjectOption[] }) {
  return (
    <>
      <div className="field"><label>Title</label><input className="input" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="e.g. Chapter 3 revision notes" autoFocus /></div>
      <div className="row gap-12 wrap">
        <div className="field grow"><label>Subject <span className="faint">— optional</span></label>
          {subjects
            // Same list as Books: the name is stored on the item, the id goes to the AI pipeline.
            ? <select className="select" value={form.subjectId || ''} aria-label="Subject"
                onChange={(e) => { const o = subjects.find((x) => x.id === e.target.value); setForm({ ...form, subjectId: e.target.value, subject: o ? o.name : '' }) }}>
                <option value="">Subject…</option>
                {subjects.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              </select>
            : <input className="input" value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} placeholder="Science" />}
        </div>
        <div className="field grow"><label>Chapter <span className="faint">— optional</span></label><input className="input" value={form.chapter} onChange={(e) => setForm({ ...form, chapter: e.target.value })} placeholder="Light" /></div>
      </div>
      {kind === 'link' && <div className="field"><label>Link</label><input className="input" value={form.linkUrl} onChange={(e) => setForm({ ...form, linkUrl: e.target.value })} placeholder="https://youtube.com/… or https://drive.google.com/…" /></div>}
      <div className="field"><label>{kind === 'note' ? 'Note' : <>Note for the student <span className="faint">— optional</span></>}</label>
        <textarea className="textarea" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder={kind === 'note' ? 'Write what the student should read…' : 'Anything the student should know about this…'} />
      </div>
    </>
  )
}

// ─── Edit (title / note / link / replace file) ──────────────────────────────────
function EditModal({ item, onClose, onSaved }: { item: Item | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast()
  const [form, setForm] = useState({ title: '', subject: '', chapter: '', note: '', linkUrl: '' })
  const [file, setFile] = useState<File | null>(null)
  const [pct, setPct] = useState<number | null>(null)
  useEffect(() => {
    if (item) { setForm({ title: item.title, subject: item.subject || '', chapter: item.chapter || '', note: item.note || '', linkUrl: item.linkUrl || '' }); setFile(null); setPct(null) }
  }, [item])
  if (!item) return null
  const busy = pct != null

  async function save() {
    if (!item) return
    if (!form.title.trim()) return toast('The title cannot be empty', 'err')
    if (item.kind === 'link' && !/^https?:\/\//i.test(form.linkUrl.trim())) return toast('Paste a link starting with https://', 'err')
    if (item.kind === 'note' && !form.note.trim()) return toast('The note cannot be empty', 'err')
    if (file && file.size > MAX_MB * 1048576) return toast(`The file is over ${MAX_MB} MB`, 'err')
    const fd = new FormData()
    fd.append('title', form.title.trim()); fd.append('subject', form.subject); fd.append('chapter', form.chapter); fd.append('note', form.note)
    if (item.kind === 'link') fd.append('linkUrl', form.linkUrl.trim())
    if (file) fd.append('file', file)
    setPct(0)
    try { await upload(`/student-content/${item.id}`, fd, setPct, 'PATCH'); toast('Saved', 'ok'); onSaved() }
    catch (e: any) { toast(e?.message || 'Could not save', 'err'); setPct(null) }
  }

  return (
    <Modal open onClose={() => !busy && onClose()} title="Edit content" width={600}
      footer={<>
        <button className="btn btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
        <button className="btn btn-primary" onClick={save} disabled={busy}>{busy ? `Saving… ${pct}%` : 'Save changes'}</button>
      </>}>
      <div className="col gap-14">
        <div className="faint" style={{ fontSize: 12, fontWeight: 600 }}>Changes show for every student who has this item.</div>
        <ItemFields form={form} setForm={setForm} kind={item.kind} />
        {item.kind === 'file' && (
          <div className="field">
            <label>Replace file <span className="faint">— optional. Now: {item.fileName} ({sizeOf(item.fileSize)})</span></label>
            <input className="input" type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,.gif,.doc,.docx,application/pdf,image/*" onChange={(e) => setFile(e.target.files?.[0] || null)} disabled={busy} />
          </div>
        )}
      </div>
    </Modal>
  )
}

function ItemLine({ it, right }: { it: Item; right?: React.ReactNode }) {
  const url = openUrl(it)
  return (
    <div className="col" style={{ gap: 6, padding: '12px 0', borderBottom: '1px solid var(--hair)' }}>
      <div className="row between gap-8" style={{ alignItems: 'flex-start' }}>
        <div style={{ minWidth: 0 }}>
          <div className="row gap-8 wrap" style={{ alignItems: 'center' }}>
            <span style={{ fontWeight: 800, fontSize: 14 }}>{it.title}</span>
            <KindBadge kind={it.kind} />
            {it.deletedAt && <Badge tone="red">deleted</Badge>}
          </div>
          <div className="faint" style={{ fontSize: 11.5, fontWeight: 600, marginTop: 3 }}>
            {[it.subject, it.chapter, it.kind === 'file' ? sizeOf(it.fileSize) : null].filter(Boolean).join(' · ') || 'No subject'}
          </div>
        </div>
        {url && <a className="btn btn-ghost sm" href={url} target="_blank" rel="noreferrer"><ExternalLink size={13} /> Open</a>}
      </div>
      {it.note && <div style={{ fontSize: 12.5, color: S.muted, whiteSpace: 'pre-wrap' }}>{it.note}</div>}
      {right}
    </div>
  )
}

// ─── One student's content ────────────────────────────────────────────────────
function StudentDrawer({ student, klass, editable, onClose, onChanged }: {
  student: StudentRow | null; klass: string; editable: boolean; onClose: () => void; onChanged: () => void
}) {
  const toast = useToast()
  const { data, loading, error, reload } = useApi<{ items: Item[] }>(student ? `/student-content/students/${student.id}` : null)
  const [giving, setGiving] = useState(false)
  const [editing, setEditing] = useState<Item | null>(null)
  const [confirm, setConfirm] = useState<{ it: Item; all: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  if (!student) return null
  const items = data?.items || []
  const refresh = () => { reload(); onChanged() }

  async function doConfirm() {
    if (!confirm || !student) return
    setBusy(true)
    try {
      if (confirm.all) await api(`/student-content/${confirm.it.id}`, { method: 'DELETE' })
      else await api(`/student-content/${confirm.it.id}/recipients/${student.id}`, { method: 'DELETE' })
      toast(confirm.all ? 'Deleted for everyone' : 'Removed for this student', 'ok')
      setConfirm(null); refresh()
    } catch (e: any) { toast(e?.message || 'Failed', 'err') } finally { setBusy(false) }
  }

  return (
    <>
      <Drawer open onClose={onClose} title={nameOf(student)}
        footer={editable ? <button className="btn btn-primary" onClick={() => setGiving(true)}><Plus size={14} /> Give content to {student.name || 'this student'}</button> : undefined}>
        <div className="faint" style={{ fontSize: 12, fontWeight: 600, marginBottom: 10 }}>
          {[student.grade, student.school, student.email || student.phone, `joined ${fmtDate(student.createdAt)}`].filter(Boolean).join(' · ')}
        </div>
        {loading && !data ? <Skel h={120} r={12} />
          : error ? <ErrorState message={error} onRetry={reload} />
          : !items.length ? <EmptyState icon={Inbox} title="Nothing given yet" message={editable ? 'Use the button below to give this student a file, link or note.' : 'No content has been given to this student.'} />
          : items.map((it) => (
            <ItemLine key={it.id} it={it} right={
              <div className="row gap-6 wrap" style={{ alignItems: 'center' }}>
                <span className="faint" style={{ fontSize: 11.5, fontWeight: 600 }}>Given {timeAgo(it.addedAt)}</span>
                {it.openedAt ? <Badge tone="emerald" dot={false}><span className="row gap-4"><Eye size={11} /> Opened</span></Badge> : <Badge tone="gold" dot={false}>Not opened</Badge>}
                {(it.recipientCount || 0) > 1 && <Badge tone="indigo" dot={false}>shared with {it.recipientCount}</Badge>}
                {editable && <span className="row gap-6 ml-auto">
                  <button className="btn btn-ghost sm" onClick={() => setEditing(it)}><PenLine size={13} /> Edit</button>
                  <button className="btn btn-ghost sm" onClick={() => setConfirm({ it, all: false })} title="Remove for this student only"><UserMinus size={13} /> Remove</button>
                  <button className="btn btn-danger sm" onClick={() => setConfirm({ it, all: true })} title="Delete for everyone"><Trash2 size={13} /></button>
                </span>}
                {it.bookId && <div style={{ flexBasis: '100%' }}><AiStrip bookId={it.bookId} title={it.title} editable={editable} /></div>}
              </div>
            } />
          ))}
      </Drawer>
      <GiveModal open={giving} onClose={() => setGiving(false)} klass={klass} students={{ [student.id]: nameOf(student) }} onSent={() => { setGiving(false); refresh() }} />
      <EditModal item={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); refresh() }} />
      <ConfirmDialog open={!!confirm} onClose={() => setConfirm(null)} onConfirm={doConfirm} busy={busy} danger
        confirmLabel={confirm?.all ? 'Delete for everyone' : 'Remove'}
        title={confirm?.all ? 'Delete for everyone' : 'Remove for this student'}
        message={confirm?.all
          ? <>Delete <b>{confirm?.it.title}</b> for <b>all {confirm?.it.recipientCount || 1}</b> student(s) who have it? You can restore it later from <b>Sent items → Deleted</b>.</>
          : <>Take <b>{confirm?.it.title}</b> away from <b>{nameOf(student)}</b>? Other students keep it.</>} />
    </>
  )
}

// ─── Sent items ───────────────────────────────────────────────────────────────
function SentTab({ klass, editable }: { klass: string; editable: boolean }) {
  const [search, setSearch] = useState('')
  const [view, setView] = useState('')
  const debounced = useDebounced(search, 300)
  const { data, loading, error, reload } = useApi<{ rows: Item[] }>('/student-content', { class: klass, search: debounced, deleted: view === 'deleted' ? '1' : '' })
  const [open, setOpen] = useState<Item | null>(null)
  const rows = data?.rows || []

  return (
    <>
      <div className="list-toolbar">
        <div className="search"><Search size={16} /><input className="input" placeholder="Search title, subject or chapter…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search sent items" /></div>
        <Segmented value={view} onChange={setView} options={[{ value: '', label: 'Active' }, { value: 'deleted', label: 'Deleted' }]} />
      </div>
      <Card style={{ padding: 0 }}>
        {loading && !data ? <div style={{ padding: 14 }}><Skel h={160} r={12} /></div>
          : error ? <ErrorState message={error} onRetry={reload} />
          : !rows.length ? <EmptyState icon={Inbox} title={view === 'deleted' ? 'Nothing deleted' : 'Nothing sent yet'} message={view === 'deleted' ? 'Items deleted for everyone appear here and can be restored.' : 'Content you give to students appears here.'} />
          : (
            <div className="table-wrap">
              <table className="tbl">
                <thead><tr><th>Title</th><th>Type</th><th>Subject</th><th>Class</th><th>Students</th><th>Opened</th><th>{view === 'deleted' ? 'Deleted' : 'Sent'}</th></tr></thead>
                <tbody>
                  {rows.map((it) => (
                    <tr key={it.id} style={{ cursor: 'pointer' }} onClick={() => setOpen(it)}>
                      <td className="strong">{it.title}</td>
                      <td><KindBadge kind={it.kind} /></td>
                      <td>{it.subject || '—'}</td>
                      <td>{it.classLevel ? `Class ${it.classLevel}` : '—'}</td>
                      <td>{it.recipientCount}</td>
                      <td>{it.openedCount}/{it.recipientCount}</td>
                      <td>{timeAgo(it.deletedAt || it.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </Card>
      <ItemDrawer id={open?.id || null} editable={editable} onClose={() => setOpen(null)} onChanged={reload} />
    </>
  )
}

// ─── One item: who has it, add / remove students, edit, delete, restore ─────────
function ItemDrawer({ id, editable, onClose, onChanged }: { id: string | null; editable: boolean; onClose: () => void; onChanged: () => void }) {
  const toast = useToast()
  const { data, loading, error, reload } = useApi<{ item: Item; recipients: Recipient[] }>(id ? `/student-content/${id}` : null)
  const [editing, setEditing] = useState<Item | null>(null)
  const [adding, setAdding] = useState(false)
  const [confirm, setConfirm] = useState<{ kind: 'delete' } | { kind: 'remove'; r: Recipient } | null>(null)
  const [busy, setBusy] = useState(false)
  if (!id) return null
  const item = data?.item
  const recips = data?.recipients || []
  const refresh = () => { reload(); onChanged() }

  async function doConfirm() {
    if (!confirm || !item) return
    setBusy(true)
    try {
      if (confirm.kind === 'delete') { await api(`/student-content/${item.id}`, { method: 'DELETE' }); toast('Deleted for everyone', 'ok') }
      else { await api(`/student-content/${item.id}/recipients/${confirm.r.id}`, { method: 'DELETE' }); toast('Removed for this student', 'ok') }
      setConfirm(null); refresh()
    } catch (e: any) { toast(e?.message || 'Failed', 'err') } finally { setBusy(false) }
  }
  async function restore() {
    if (!item) return
    try { await api(`/student-content/${item.id}/restore`, { method: 'POST' }); toast('Restored', 'ok'); refresh() }
    catch (e: any) { toast(e?.message || 'Failed', 'err') }
  }

  const live = item && !item.deletedAt
  return (
    <>
      <Drawer open onClose={onClose} title={item?.title || 'Content'}
        footer={editable && item ? (live
          ? <>
              <button className="btn btn-soft" onClick={() => setAdding(true)}><UserPlus size={14} /> Add students</button>
              <button className="btn btn-ghost" onClick={() => setEditing(item)}><PenLine size={14} /> Edit</button>
              <button className="btn btn-danger ml-auto" onClick={() => setConfirm({ kind: 'delete' })}><Trash2 size={14} /> Delete for everyone</button>
            </>
          : <button className="btn btn-primary" onClick={restore}><RotateCcw size={14} /> Restore</button>) : undefined}>
        {loading && !data ? <Skel h={160} r={12} />
          : error ? <ErrorState message={error} onRetry={reload} />
          : item && (
            <>
              <ItemLine it={item} />
              {item.bookId && <AiStrip bookId={item.bookId} title={item.title} editable={editable && !!live} onChanged={refresh} />}
              <div className="faint" style={{ fontSize: 11.5, fontWeight: 600, margin: '8px 0 14px' }}>
                Sent {fmtDate(item.createdAt)}{item.createdByName ? ` by ${item.createdByName}` : ''}{item.updatedAt !== item.createdAt ? ` · edited ${timeAgo(item.updatedAt)}` : ''}
              </div>
              <div style={{ fontSize: 12, fontWeight: 800, color: 'var(--sub)', marginBottom: 4 }}>
                {recips.length} student{recips.length === 1 ? '' : 's'} · {recips.filter((r) => r.openedAt).length} opened
              </div>
              {!recips.length ? <div className="faint" style={{ fontSize: 12.5, padding: '10px 0' }}>No student has this item now.</div>
                : recips.map((r) => (
                  <div key={r.id} className="row gap-8" style={{ padding: '9px 0', borderBottom: '1px solid var(--hair)', alignItems: 'center' }}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontWeight: 700, fontSize: 13 }}>{nameOf(r)}</div>
                      <div className="faint" style={{ fontSize: 11.5 }}>{[r.grade, r.school].filter(Boolean).join(' · ') || r.email || '—'}</div>
                    </div>
                    {r.openedAt ? <Badge tone="emerald" dot={false}>Opened</Badge> : <Badge tone="gold" dot={false}>Not opened</Badge>}
                    {editable && live && <button className="btn btn-ghost sm" onClick={() => setConfirm({ kind: 'remove', r })} title="Remove for this student"><UserMinus size={13} /></button>}
                  </div>
                ))}
            </>
          )}
      </Drawer>
      <EditModal item={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); refresh() }} />
      {item && <AddStudentsModal open={adding} item={item} have={recips.map((r) => r.id)} onClose={() => setAdding(false)} onAdded={() => { setAdding(false); refresh() }} />}
      <ConfirmDialog open={!!confirm} onClose={() => setConfirm(null)} onConfirm={doConfirm} busy={busy} danger
        confirmLabel={confirm?.kind === 'delete' ? 'Delete for everyone' : 'Remove'}
        title={confirm?.kind === 'delete' ? 'Delete for everyone' : 'Remove for this student'}
        message={confirm?.kind === 'delete'
          ? <>Delete <b>{item?.title}</b> for all {recips.length} student(s)? You can restore it later from <b>Deleted</b>.</>
          : confirm?.kind === 'remove' ? <>Take <b>{item?.title}</b> away from <b>{nameOf(confirm.r)}</b>? Other students keep it.</> : null} />
    </>
  )
}

/**
 * The AI study material made from this item's PDF: one line with where it stands, and
 * "Open" to the book's page inside Student Content (/student-content/book/[id]) — the same
 * page Books uses, so chapters are checked, generated, reviewed and published the same way.
 * Students see a section only when it is published and the book + chapter switches are on.
 */
function AiStrip({ bookId }: { bookId: string; title?: string; editable?: boolean; onChanged?: () => void }) {
  const { data: book, loading, error, reload } = useApi<Book>(`/books/${bookId}`)
  // While generating, refresh the line.
  useEffect(() => {
    if (!book?.generating) return
    const t = setInterval(reload, 8000)
    return () => clearInterval(t)
  }, [book?.generating, reload])

  const missing = book?.content_missing || 0
  const drafts = book?.content_draft || 0
  const state = !book ? null
    : book.status === 'failed' ? { label: 'Failed', tone: 'red' as const }
    : book.status !== 'ready' ? { label: 'Reading the PDF…', tone: 'gold' as const }
    : book.content_total === 0 && !book.generating ? { label: `Step 1 · ${book.chapters} chapter${book.chapters === 1 ? '' : 's'} found — check & generate`, tone: 'indigo' as const }
    : book.generating ? { label: 'Generating…', tone: 'gold' as const }
    : drafts > 0 ? { label: `${drafts} waiting for review`, tone: 'gold' as const }
    : book.content_published > 0 && book.published ? { label: 'Live for students', tone: 'emerald' as const }
    : book.content_published > 0 ? { label: 'Published, book hidden', tone: 'gold' as const }
    : missing > 0 ? { label: 'Nothing generated', tone: 'red' as const }
    : { label: 'Not published', tone: 'gold' as const }

  return (
    <div style={{ border: '1px solid var(--hair)', borderRadius: 12, padding: '10px 12px', marginTop: 8, background: '#FAF8FF' }}>
      <div className="row gap-8 wrap" style={{ alignItems: 'center' }}>
        <Sparkles size={15} style={{ color: S.purple }} />
        <b style={{ fontSize: 13 }}>AI study material</b>
        {state && <Badge tone={state.tone} dot={false}>{state.label}</Badge>}
        <Link href={`/student-content/book/${bookId}`} className="btn btn-soft sm ml-auto">
          <BookOpen size={13} /> Open
        </Link>
      </div>
      <div className="faint" style={{ fontSize: 12, marginTop: 4 }}>
        {loading && !book ? 'Loading…' : error ? error : book && [
          `${book.chapters} chapter${book.chapters === 1 ? '' : 's'}`,
          `${book.content_published} published`,
          drafts ? `${drafts} waiting for review` : null,
          missing && !book.generating ? `${missing} not made yet` : null,
        ].filter(Boolean).join(' · ')}
      </div>
      {book?.error && book.status === 'ready' && !book.generating && missing > 0 && (
        <div style={{ fontSize: 12, marginTop: 4, color: S.red }}>Last generation failed: {book.error}</div>
      )}
    </div>
  )
}

function AddStudentsModal({ open, item, have, onClose, onAdded }: { open: boolean; item: Item; have: string[]; onClose: () => void; onAdded: () => void }) {
  const toast = useToast()
  const meta = useApi<{ classes: { value: number; label: string }[] }>(open ? '/users/meta' : null)
  const [klass, setKlass] = useState('')
  const [search, setSearch] = useState('')
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const debounced = useDebounced(search, 300)
  useEffect(() => { if (open) { setKlass(item.classLevel ? String(item.classLevel) : ''); setSearch(''); setPicked(new Set()) } }, [open, item])
  const { data, loading } = useApi<{ rows: StudentRow[] }>(open ? '/student-content/students' : null, { class: klass, search: debounced, pageSize: 200 })
  const haveSet = new Set(have)
  const rows = (data?.rows || []).filter((r) => !haveSet.has(r.id))

  async function add() {
    setBusy(true)
    try {
      await api(`/student-content/${item.id}/recipients`, { method: 'POST', body: { studentIds: [...picked] } })
      toast(`Added ${picked.size} student${picked.size === 1 ? '' : 's'}`, 'ok'); onAdded()
    } catch (e: any) { toast(e?.message || 'Failed', 'err') } finally { setBusy(false) }
  }

  return (
    <Modal open={open} onClose={onClose} title={`Add students — ${item.title}`} width={560}
      footer={<>
        <button className="btn btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
        <button className="btn btn-primary" onClick={add} disabled={busy || !picked.size}><UserPlus size={14} /> Add {picked.size || ''}</button>
      </>}>
      <div className="col gap-12">
        <div className="row gap-8">
          <select className="select" style={{ width: 'auto' }} value={klass} onChange={(e) => { setKlass(e.target.value); setPicked(new Set()) }} aria-label="Class">
            <option value="">All classes</option>
            {(meta.data?.classes || []).map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
          <div className="search grow"><Search size={16} /><input className="input" placeholder="Search…" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
        </div>
        <div style={{ maxHeight: 340, overflowY: 'auto' }}>
          {loading && !data ? <Skel h={120} r={10} />
            : !rows.length ? <div className="faint" style={{ fontSize: 12.5, padding: 10 }}>Every student here already has this item.</div>
            : rows.map((r) => {
              const on = picked.has(r.id)
              const flip = () => setPicked((p) => { const n = new Set(p); if (on) n.delete(r.id); else n.add(r.id); return n })
              return (
                <div key={r.id} className="row gap-10" style={{ padding: '8px 4px', borderBottom: '1px solid var(--hair)', alignItems: 'center', cursor: 'pointer' }} onClick={flip}>
                  <Check18 on={on} onClick={flip} label={`Select ${nameOf(r)}`} />
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontWeight: 700, fontSize: 13 }}>{nameOf(r)}</div>
                    <div className="faint" style={{ fontSize: 11.5 }}>{r.school || r.email || '—'}</div>
                  </div>
                  {!r.itemCount && <Badge tone="gold">Nothing given yet</Badge>}
                </div>
              )
            })}
        </div>
      </div>
    </Modal>
  )
}
