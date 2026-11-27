'use client'

import { useState } from 'react'
import {
  Video, Plus, PenLine, Trash2, Search, CheckCircle2, XCircle, Archive, RotateCcw,
  CirclePlay, MapPin, ExternalLink, Link2, RefreshCw, Wand2,
} from 'lucide-react'
import { useApi, useDebounced } from '@/components/useApi'
import { Card, Badge, EmptyState, ErrorState, Skel } from '@/components/ui'
import { Modal, ConfirmDialog } from '@/components/Modal'
import { useAuth } from '@/lib/auth'
import { useToast } from '@/lib/toast'
import { api } from '@/lib/api'
import type { Session, MeetingProviderInfo } from '@/lib/types'
import { S } from '@/lib/theme'
import { fmtDateTime, timeAgo } from '@/lib/format'

const STATUS_TABS = [
  { k: '', l: 'All' }, { k: 'scheduled', l: 'Scheduled' }, { k: 'completed', l: 'Completed' },
  { k: 'cancelled', l: 'Cancelled' }, { k: 'archived', l: 'Archived' },
]

// How each provider reads to an operator who has not read the server config. Deliberately
// states what you GET and what you GIVE UP, because the difference between these two
// lines is a recording that either exists or does not.
const PROVIDERS: Record<string, { label: string; note: string; tone: 'blue' | 'gold' | 'purple' }> = {
  jitsi:  { label: 'Jitsi (free)',   note: 'A fresh room per class, no cost and no limit — but these rooms are not recorded.', tone: 'gold' },
  google: { label: 'Google Meet',    note: 'A fresh Meet room per class, recorded to Drive. 10 rooms/min.', tone: 'blue' },
  static: { label: 'One fixed room', note: 'Every class shares a single room, so two classes at once will collide. Set MEET_PROVIDER to change this.', tone: 'gold' },
}

// How a link that already exists is labelled on a card. Kept separate from PROVIDERS
// above: that one describes what the server will do NEXT, this describes what a given
// row already has — and after a provider switch those two disagree, which is the point.
const ORIGIN: Record<string, string> = {
  jitsi: 'Jitsi', google: 'Meet', static: 'Fixed room', manual: 'Pasted by hand',
}

const empty = {
  title: '', subject: '', chapter: '', teacherName: '', classLevel: '', startsAt: '',
  durationMin: '60', mode: 'online', meetingLink: '', location: '', recordingUrl: '', capacity: '', description: '',
}

// ISO → the value a <input type="datetime-local"> expects (local wall-clock).
function toLocalInput(iso: string) {
  const d = new Date(iso)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}

export default function SessionsPage() {
  const { can } = useAuth()
  const toast = useToast()
  const [status, setStatus] = useState('')
  const [search, setSearch] = useState('')
  const debounced = useDebounced(search, 300)
  const { data, loading, error, reload } = useApi<{ rows: Session[] }>('/sessions', { status, subject: debounced })
  // Which system will mint the next link. Read-only — it is a server setting, not
  // something an admin can change from here, so the banner informs rather than offers.
  const { data: prov } = useApi<MeetingProviderInfo>('/sessions/meeting-provider')
  const [editing, setEditing] = useState<Session | null>(null)
  const [creating, setCreating] = useState(false)
  const [form, setForm] = useState<any>(empty)
  const [busy, setBusy] = useState(false)
  const [del, setDel] = useState<Session | null>(null)
  const [linking, setLinking] = useState<string | null>(null)

  const editable = can('content.edit')
  const providerKey = prov?.provider?.key || ''
  const providerInfo = PROVIDERS[providerKey]
  // Only an auto provider makes the link field optional. Under `static` a blank field
  // would hand every class the same room, so there the admin should still paste one.
  const autoLinks = providerKey === 'jitsi' || providerKey === 'google'

  function openCreate() { setForm(empty); setCreating(true); setEditing(null) }
  function openEdit(s: Session) {
    setEditing(s); setCreating(false)
    setForm({
      title: s.title, subject: s.subject || '', chapter: s.chapter || '', teacherName: s.teacherName || '',
      classLevel: s.classLevel == null ? '' : String(s.classLevel), startsAt: s.startsAt ? toLocalInput(s.startsAt) : '',
      durationMin: String(s.durationMin ?? 60), mode: s.mode || 'online', meetingLink: s.meetingLink || '',
      location: s.location || '', recordingUrl: s.recordingUrl || '', capacity: s.capacity == null ? '' : String(s.capacity),
      description: s.description || '',
    })
  }

  async function save() {
    if (!form.title.trim()) { toast('A session title is required', 'err'); return }
    if (!form.startsAt) { toast('A start date & time is required', 'err'); return }
    setBusy(true)
    try {
      const body: any = {
        title: form.title.trim(), subject: form.subject, chapter: form.chapter, teacherName: form.teacherName,
        classLevel: form.classLevel === '' ? null : Number(form.classLevel),
        startsAt: new Date(form.startsAt).toISOString(),
        durationMin: form.durationMin === '' ? 60 : Number(form.durationMin),
        mode: form.mode,
        meetingLink: form.mode === 'online' ? (form.meetingLink || null) : null,
        location: form.mode === 'offline' ? (form.location || null) : null,
        recordingUrl: form.recordingUrl.trim() || null,
        capacity: form.capacity === '' ? null : Number(form.capacity),
        description: form.description,
      }
      if (editing) {
        await api(`/sessions/${editing.id}`, { method: 'PATCH', body })
        toast('Session updated', 'ok')
      } else {
        const r = await api<{ session: Session }>('/sessions', { method: 'POST', body })
        // The server deliberately never fails a save because a room could not be minted —
        // a class with no link is recoverable, a class that refused to save is not. But
        // staying quiet here would let an admin walk away believing a room exists.
        if (r?.session?.mode === 'online' && !r.session.meetingLink) {
          toast('Session created — but the meeting room could not be created. Press "Create link" on the card.', 'err')
        } else {
          toast('Session created', 'ok')
        }
      }
      setCreating(false); setEditing(null); reload()
    } catch (e: any) { toast(e?.message || 'Failed', 'err') }
    finally { setBusy(false) }
  }

  async function transition(s: Session, st: string) {
    try { await api(`/sessions/${s.id}/status`, { method: 'POST', body: { status: st } }); toast(`Session ${st}`, 'ok'); reload() }
    catch (e: any) { toast(e?.message || 'Failed', 'err') }
  }

  // Mint a fresh room for a session that has none, or replace a link that leaked. The
  // server's message is shown verbatim on success because it is the only place a silent
  // downgrade (paid provider throttled → free room, no recording) is ever reported.
  async function regenerate(s: Session) {
    setLinking(s.id)
    try {
      const r = await api<{ session: Session; provider: string; degradedFrom: string | null }>(
        `/sessions/${s.id}/meeting-link`, { method: 'POST' })
      if (r?.degradedFrom) {
        toast(`${r.degradedFrom} was unavailable — used ${r.provider} instead, so this class will NOT be recorded`, 'err')
      } else {
        toast('New meeting link created', 'ok')
      }
      reload()
    } catch (e: any) { toast(e?.message || 'Could not create a meeting link', 'err') }
    finally { setLinking(null) }
  }
  async function remove() {
    if (!del) return
    setBusy(true)
    try { await api(`/sessions/${del.id}`, { method: 'DELETE' }); toast('Session deleted', 'ok'); setDel(null); reload() }
    catch (e: any) { toast(e?.message || 'Failed', 'err') } finally { setBusy(false) }
  }

  const modalOpen = creating || !!editing

  return (
    <div className="col gap-16">
      <div className="page-head">
        <div>
          <h1 className="h1">Sessions</h1>
          <div className="sub">Publish live classes and attach recordings — students see them in the app's Sessions tab, and any session with a recording appears under Recordings.</div>
        </div>
        {editable && <div className="actions"><button className="btn btn-primary" onClick={openCreate}><Plus size={16} /> New session</button></div>}
      </div>

      {/* What will happen when someone clicks "New session" — shown BEFORE they do, so
          nobody discovers the active provider by inspecting a URL afterwards. */}
      {!!providerInfo && (
        <Card className="row gap-10 wrap" style={{ alignItems: 'center', padding: '12px 14px' }}>
          <Wand2 size={16} color={S.blue} />
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontSize: 13, fontWeight: 700 }}>
              Meeting links are created automatically — <span style={{ color: 'var(--accent)' }}>{providerInfo.label}</span>
            </div>
            <div className="faint" style={{ fontSize: 11.5, fontWeight: 600, marginTop: 2 }}>
              {providerInfo.note}
              {prov?.provider?.fallback ? ` Falls back to ${prov.provider.fallback} if unavailable.` : ''}
            </div>
          </div>
          <Badge tone={providerInfo.tone} dot={false}>{providerKey}</Badge>
        </Card>
      )}
      {/* An unrecognised MEET_PROVIDER means every new session is created with NO link.
          Worth shouting about, because the sessions themselves still save fine. */}
      {!!prov && !prov.provider.known && (
        <Card className="row gap-10" style={{ alignItems: 'center', padding: '12px 14px', borderColor: S.red }}>
          <XCircle size={16} color={S.red} />
          <div style={{ fontSize: 12.5, fontWeight: 600 }}>
            MEET_PROVIDER is set to <b>{prov.provider.key || '(empty)'}</b>, which is not one of {prov.known.join(', ')} —
            new sessions will be created without a meeting link until this is fixed on the server.
          </div>
        </Card>
      )}

      <div className="row gap-12 wrap">
        <div className="tabs">{STATUS_TABS.map((t) => <button key={t.k} className={`tab ${status === t.k ? 'active' : ''}`} onClick={() => setStatus(t.k)}>{t.l}</button>)}</div>
        <div className="search grow" style={{ minWidth: 220, maxWidth: 340 }}><Search size={16} /><input className="input" placeholder="Search subject…" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
      </div>

      {loading ? <div className="grid cols-2">{[0, 1, 2, 3].map((i) => <Skel key={i} h={150} r={20} />)}</div>
        : error ? <ErrorState message={error} onRetry={reload} />
        : !data?.rows?.length ? <Card><EmptyState icon={Video} title="No sessions" message={editable ? 'Create your first session. Add a recording link to make it a recorded lecture students can replay.' : 'Sessions will appear here once created.'} action={editable ? <button className="btn btn-primary sm" onClick={openCreate}><Plus size={14} /> New session</button> : undefined} /></Card>
        : (
          <div className="grid cols-2">
            {data.rows.map((s) => {
              // An online class with no room is the one state a teacher cannot work around
              // on the day, so the WHOLE card carries the warning rather than one badge
              // that scans as just another tag.
              const needsLink = s.mode === 'online' && !s.meetingLink
              return (
              <Card key={s.id} className="col" style={{ gap: 10, ...(needsLink ? { borderColor: S.gold } : null) }}>
                <div className="row between gap-8">
                  <div className="row gap-8" style={{ minWidth: 0 }}>
                    {s.mode === 'offline' ? <MapPin size={15} color={S.orange} /> : <Video size={15} color={S.blue} />}
                    <span className="h2 truncate">{s.title}</span>
                  </div>
                  <Badge>{s.status}</Badge>
                </div>

                <div className="muted" style={{ fontSize: 13, fontWeight: 600 }}>
                  {[s.subject, s.teacherName].filter(Boolean).join(' · ') || 'Live class'}
                </div>

                <div className="row gap-8 wrap" style={{ fontSize: 11.5 }}>
                  <Badge tone="blue" dot={false}>{s.classLevel == null ? 'All classes' : `Class ${s.classLevel}`}</Badge>
                  <Badge tone="indigo" dot={false}>{fmtDateTime(s.startsAt)}</Badge>
                  <Badge tone="indigo" dot={false}>{s.durationMin} min</Badge>
                  {/* "Will record" is a promise, so only a provider that actually records
                      may make it — and only while the class is still ahead of us. */}
                  {s.recordingUrl
                    ? <a href={s.recordingUrl} target="_blank" rel="noreferrer" className="row gap-4" style={{ textDecoration: 'none' }}><Badge tone="purple" dot={false}><span className="row gap-4"><CirclePlay size={11} /> Recording <ExternalLink size={10} /></span></Badge></a>
                    : s.meetingProvider === 'google' && s.status === 'scheduled'
                      ? <Badge tone="emerald" dot={false}>Will record</Badge>
                      : <Badge tone="gold" dot={false}>No recording</Badge>}
                  {/* The room itself. An online session with no link is the one state a
                      teacher cannot work around, so it reads as a warning, not a blank. */}
                  {s.mode === 'online' && (s.meetingLink
                    ? <a href={s.meetingLink} target="_blank" rel="noreferrer" style={{ textDecoration: 'none' }}>
                        <Badge tone="blue" dot={false}><span className="row gap-4"><Link2 size={11} /> {ORIGIN[s.meetingProvider || ''] || 'Link'} <ExternalLink size={10} /></span></Badge>
                      </a>
                    : <Badge tone="gold" dot={false}>No link yet</Badge>)}
                </div>

                {/* The room URL in full. The badge above says WHERE the class is; this says
                    WHICH room, which is what someone copies into a message to a parent. */}
                {s.mode === 'online' && !!s.meetingLink && (
                  <div style={{
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 11,
                    color: S.muted, background: 'var(--bg, #F6F7F9)', border: '1px solid var(--hair)',
                    borderRadius: 7, padding: '7px 9px', overflowX: 'auto', whiteSpace: 'nowrap',
                  }}>{s.meetingLink.replace(/^https?:\/\//, '')}</div>
                )}

                {/* Says what went wrong AND what to press. A bare "No link yet" leaves an
                    admin guessing whether to wait for a job or act. */}
                {needsLink && (
                  <div style={{
                    fontSize: 11.5, lineHeight: 1.5, color: '#8A5A00', background: S.goldSoft,
                    border: `1px solid ${S.gold}`, borderRadius: 7, padding: '8px 10px',
                  }}>
                    The room could not be created when this class was scheduled. The class saved
                    anyway — press <b>Create link</b> to mint one now.
                  </div>
                )}

                {editable && (
                  <div className="row gap-6 wrap" style={{ borderTop: '1px solid var(--hair)', paddingTop: 10 }}>
                    {s.status !== 'completed' && <button className="btn btn-soft sm" onClick={() => transition(s, 'completed')}><CheckCircle2 size={13} /> Completed</button>}
                    {s.status === 'scheduled' && <button className="btn btn-ghost sm" onClick={() => transition(s, 'cancelled')}><XCircle size={13} /> Cancel</button>}
                    {s.status !== 'archived' && <button className="btn btn-ghost sm" onClick={() => transition(s, 'archived')}><Archive size={13} /> Archive</button>}
                    {(s.status === 'archived' || s.status === 'cancelled') && <button className="btn btn-ghost sm" onClick={() => transition(s, 'scheduled')}><RotateCcw size={13} /> Restore</button>}
                    {s.mode === 'online' && (
                      <button className="btn btn-soft sm" disabled={linking === s.id} onClick={() => regenerate(s)}
                        title={s.meetingLink ? 'Replace this room with a fresh one' : 'Create a room for this class'}>
                        <RefreshCw size={13} /> {linking === s.id ? 'Creating…' : s.meetingLink ? 'New link' : 'Create link'}
                      </button>
                    )}
                    <button className="btn btn-ghost sm" onClick={() => openEdit(s)}><PenLine size={13} /> Edit</button>
                    <button className="btn btn-danger sm ml-auto" onClick={() => setDel(s)}><Trash2 size={13} /></button>
                  </div>
                )}
              </Card>
            )})}
          </div>
        )}

      {/* Editor */}
      <Modal open={modalOpen} onClose={() => { setCreating(false); setEditing(null) }} title={editing ? 'Edit session' : 'New session'} width={620}
        footer={
          <>
            <button className="btn btn-ghost" onClick={() => { setCreating(false); setEditing(null) }} disabled={busy}>Cancel</button>
            <button className="btn btn-primary" onClick={save} disabled={busy}>{editing ? 'Save changes' : 'Create session'}</button>
          </>
        }>
        <div className="col gap-14">
          <div className="field"><label>Title</label><input className="input" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="e.g. Kinematics — Motion in a Straight Line" autoFocus /></div>

          <div className="row gap-12 wrap">
            <div className="field grow"><label>Subject</label><input className="input" value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} placeholder="Physics" /></div>
            <div className="field grow"><label>Teacher</label><input className="input" value={form.teacherName} onChange={(e) => setForm({ ...form, teacherName: e.target.value })} placeholder="Arjun Sir" /></div>
          </div>

          <div className="row gap-12 wrap">
            <div className="field grow"><label>Chapter</label><input className="input" value={form.chapter} onChange={(e) => setForm({ ...form, chapter: e.target.value })} placeholder="Kinematics" /></div>
            <div className="field" style={{ width: 120 }}><label>Capacity</label><input className="input" type="number" value={form.capacity} onChange={(e) => setForm({ ...form, capacity: e.target.value })} placeholder="—" /></div>
          </div>

          <div className="row gap-12 wrap">
            <div className="field grow"><label>Starts at</label><input className="input" type="datetime-local" value={form.startsAt} onChange={(e) => setForm({ ...form, startsAt: e.target.value })} /></div>
            <div className="field" style={{ width: 130 }}><label>Duration (min)</label><input className="input" type="number" value={form.durationMin} onChange={(e) => setForm({ ...form, durationMin: e.target.value })} placeholder="60" /></div>
            <div className="field" style={{ width: 110 }}><label>Class</label><input className="input" value={form.classLevel} onChange={(e) => setForm({ ...form, classLevel: e.target.value })} placeholder="All" /></div>
          </div>

          <div className="row gap-12 wrap">
            <div className="field" style={{ width: 150 }}><label>Mode</label>
              <select className="select" value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value })}><option value="online">Online</option><option value="offline">Offline</option></select>
            </div>
            {form.mode === 'online'
              ? <div className="field grow">
                  <label>Meeting link {autoLinks && <span className="faint" style={{ fontWeight: 600 }}>— optional</span>}</label>
                  <input className="input" value={form.meetingLink} onChange={(e) => setForm({ ...form, meetingLink: e.target.value })}
                    placeholder={autoLinks ? 'Leave empty — a room is created for you' : 'https://meet.google.com/…'} />
                  {autoLinks && (
                    <div className="faint" style={{ fontSize: 11.5, fontWeight: 600, marginTop: 4 }}>
                      Leave this blank and {providerInfo?.label} creates a private room for this class. Paste a link only to override it.
                    </div>
                  )}
                </div>
              : <div className="field grow"><label>Location</label><input className="input" value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} placeholder="Centre / room" /></div>}
          </div>

          {/* Stating the consequences of leaving the link blank, at the moment the choice
              is made. The third line is the one that matters: it tells an admin the save
              can partially fail and that the failure is fixable from the card. */}
          {autoLinks && form.mode === 'online' && !form.meetingLink && (
            <div style={{
              background: 'var(--bg, #F8F9FC)', border: '1px solid var(--hair)',
              borderRadius: 10, padding: '12px 13px', display: 'flex', gap: 10, alignItems: 'flex-start',
            }}>
              <Wand2 size={16} color={S.indigo} style={{ flex: 'none', marginTop: 1 }} />
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 12, fontWeight: 700 }}>What happens on save</div>
                <ol style={{ margin: '6px 0 0', paddingLeft: 17, fontSize: 11.5, lineHeight: 1.65, color: S.muted }}>
                  <li>A room with a 128-bit random name is minted, so the URL cannot be guessed.</li>
                  <li>Students open it without knocking — nobody has to admit them one by one.</li>
                  <li>If the provider is unreachable, the class still saves with no link and the card offers <b>Create link</b>.</li>
                </ol>
              </div>
            </div>
          )}

          {/* Recording — the recorded-lecture link students replay. */}
          <div className="field">
            <label><span className="row gap-6" style={{ alignItems: 'center' }}><CirclePlay size={14} color={S.purple} /> Recording link</span></label>
            <input className="input" value={form.recordingUrl} onChange={(e) => setForm({ ...form, recordingUrl: e.target.value })} placeholder="https://… (video URL — leave empty if not recorded yet)" />
            <div className="faint" style={{ fontSize: 11.5, fontWeight: 600, marginTop: 4 }}>Add a link to make this a recorded lecture in the app's Recordings section. Clear it to remove the recording.</div>
          </div>

          <div className="field"><label>Description</label><textarea className="textarea" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="What this session covers…" /></div>
        </div>
      </Modal>

      <ConfirmDialog open={!!del} onClose={() => setDel(null)} onConfirm={remove} busy={busy} danger confirmLabel="Delete"
        title="Delete session" message={<>Delete <b>{del?.title}</b>? This removes it (and its recording) from the app. This cannot be undone.</>} />
    </div>
  )
}
