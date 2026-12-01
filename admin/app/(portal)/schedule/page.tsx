'use client'

// Schedule Call — the teacher-first booking screen.
//
// The order on this page is the order the work actually happens in: pick the teacher,
// look at their month, click the day you want. Picking a teacher FIRST is what makes
// the calendar meaningful — "is anyone free on Thursday" is a question about one
// person, and a grid showing every teacher's lessons at once answers it for nobody.
//
// A teacher here has one standing room, reused for every lesson. That is why the
// header states the room: it is the single thing a teacher needs and the single thing
// that, if it leaks, has to be rotated.

import { useMemo, useState } from 'react'
import {
  CalendarDays, ChevronLeft, ChevronRight, Plus, Users, Link2, ExternalLink,
  RefreshCw, Repeat, Clock, AlertTriangle, X, Trash2,
} from 'lucide-react'
import { useApi } from '@/components/useApi'
import { Card, Badge, EmptyState, ErrorState, Skel, SectionLabel } from '@/components/ui'
import { Modal, ConfirmDialog } from '@/components/Modal'
import { useAuth } from '@/lib/auth'
import { useToast } from '@/lib/toast'
import { api } from '@/lib/api'
import { S } from '@/lib/theme'
import type { TuitionTeacher, TuitionStudent, Allocation, CalendarLesson, LessonSeries } from '@/lib/types'

// Postgres' dow, so these indexes go to the server unchanged: 0 = Sunday.
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December']

// Local YYYY-MM-DD. NOT toISOString().slice(0,10) — that converts to UTC first, so
// after 5:30am IST every date in the grid would be off by one.
const ymd = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true })

// The six-week grid a month calendar needs, starting on Sunday.
function monthGrid(year: number, month: number) {
  const first = new Date(year, month, 1)
  const start = new Date(year, month, 1 - first.getDay())
  return Array.from({ length: 42 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i))
}

// One label per student, used both in the box and in the datalist so a typed
// value can be matched back exactly. Email always present where we have one:
// four students share the name "Arpita".
const studentLabel = (s: { name: string; email?: string; classLevel?: number | null }) =>
  [s.name, s.email, s.classLevel != null ? `Class ${s.classLevel}` : null].filter(Boolean).join(' · ')

const emptyForm = {
  studentId: '', studentLabel: '', studentEmail: '', subject: '', mode: 'once' as 'once' | 'weekly',
  time: '16:00', durationMin: '60', byWeekday: [] as number[], endsOn: '',
}

export default function SchedulePage() {
  const { can } = useAuth()
  const toast = useToast()
  const editable = can('content.edit')

  const today = new Date()
  const [cursor, setCursor] = useState({ y: today.getFullYear(), m: today.getMonth() })
  const [teacherId, setTeacherId] = useState<string>('')
  const [dayOpen, setDayOpen] = useState<string | null>(null)
  const [form, setForm] = useState(emptyForm)
  const [busy, setBusy] = useState(false)
  const [cancelling, setCancelling] = useState<CalendarLesson | null>(null)
  const [pairOpen, setPairOpen] = useState(false)
  const [newPair, setNewPair] = useState({ studentId: '', subject: '' })
  const [dropPair, setDropPair] = useState<Allocation | null>(null)

  const grid = useMemo(() => monthGrid(cursor.y, cursor.m), [cursor])
  const from = ymd(grid[0])
  const to = ymd(grid[41])

  const teachers = useApi<{ rows: TuitionTeacher[] }>('/tuition/teachers')
  const teacher = teachers.data?.rows?.find((t) => t.id === teacherId) || null

  const cal = useApi<{ rows: CalendarLesson[] }>(
    teacherId ? '/tuition/calendar' : null, { teacherId, from, to })
  const allocs = useApi<{ rows: Allocation[] }>(
    teacherId ? '/tuition/allocations' : null, { teacherId })
  // Only fetched while the pairing dialog is open: the full student roster is of no
  // use to the calendar and should not be pulled on every month change.
  // Needed by BOTH dialogs now: the pairing panel, and the booking form, which
  // offers every student rather than only those already paired with this teacher.
  const allStudents = useApi<{ rows: TuitionStudent[] }>(pairOpen || dayOpen ? '/tuition/students' : null)
  const series = useApi<{ rows: LessonSeries[] }>(
    teacherId ? '/tuition/series' : null, { teacherId })

  // Lessons bucketed by local date, so a cell is one lookup rather than a scan.
  const byDay = useMemo(() => {
    const m = new Map<string, CalendarLesson[]>()
    for (const r of cal.data?.rows || []) {
      const k = ymd(new Date(r.startsAt))
      if (!m.has(k)) m.set(k, [])
      m.get(k)!.push(r)
    }
    return m
  }, [cal.data])

  // Only students this teacher is actually allocated to, and only for subjects they
  // are allocated FOR. Offering every student would invite a booking the server will
  // refuse, after the operator has filled the whole form in.
  // Every student, with the subjects this teacher is already paired for.
  //
  // It used to list ONLY paired students, which made the first booking for a new
  // student impossible from here — you had to go and make the pairing first, then come
  // back. Now the pairing is a consequence of booking rather than a prerequisite for it.
  const students = useMemo(() => {
    const paired = new Map<string, string[]>()
    for (const a of allocs.data?.rows || []) {
      paired.set(a.studentId, [...(paired.get(a.studentId) || []), a.subject])
    }
    const rows = (allStudents.data?.rows || []).map((s) => ({
      id: s.id,
      name: s.name || s.email || 'Student',
      email: s.email || '',
      classLevel: s.classLevel,
      subjects: paired.get(s.id) || [],
    }))
    // Already-paired students first: they are who this teacher usually teaches, and a
    // long alphabetical list buries them.
    return rows.sort((a, b) =>
      (b.subjects.length ? 1 : 0) - (a.subjects.length ? 1 : 0) || a.name.localeCompare(b.name))
  }, [allocs.data, allStudents.data])

  const subjectsFor = (sid: string) => students.find((s) => s.id === sid)?.subjects || []

  function openDay(date: string) {
    setForm({ ...emptyForm, byWeekday: [new Date(date + 'T00:00:00').getDay()] })
    setDayOpen(date)
  }

  function shift(by: number) {
    const d = new Date(cursor.y, cursor.m + by, 1)
    setCursor({ y: d.getFullYear(), m: d.getMonth() })
  }

  function reloadAll() { cal.reload(); series.reload(); teachers.reload() }

  async function book() {
    if (!dayOpen) return
    if (!form.studentId) { toast('Choose a student', 'err'); return }
    if (!form.subject) { toast('Choose a subject', 'err'); return }
    if (form.mode === 'weekly' && !form.byWeekday.length) { toast('Pick at least one weekday', 'err'); return }

    setBusy(true)
    try {
      // A student can now be booked before being paired. The pairing is what owns the
      // permanent room, so create it first — otherwise every lesson with this student
      // mints a fresh link and "the same room every week" quietly stops being true.
      //
      // Idempotent on the server: allocating an existing trio is a no-op, so this is
      // safe on every save rather than only the first.
      if (!subjectsFor(form.studentId).includes(form.subject.trim())) {
        await api('/tuition/allocations', {
          method: 'POST',
          body: { teacherId, studentId: form.studentId, subject: form.subject.trim() },
        })
        allocs.reload()
      }

      if (form.mode === 'weekly') {
        const r = await api<any>('/tuition/series', {
          method: 'POST',
          body: {
            studentId: form.studentId, subject: form.subject, freq: 'weekly',
            byWeekday: form.byWeekday, timeOfDay: form.time,
            durationMin: Number(form.durationMin) || 60,
            startsOn: dayOpen, endsOn: form.endsOn || null,
          },
        })
        const gen = r?.generated
        // The skipped dates are the half that needs a person: somebody is already
        // booked then, and only a human can decide which lesson moves.
        if (gen?.skipped?.length) {
          toast(`${gen.generated} booked. ${gen.skipped.length} date(s) clashed — check the month.`, 'err')
        } else if (gen?.note) {
          toast(gen.note, 'ok')
        } else {
          toast(`${gen?.generated ?? 0} lessons booked`, 'ok')
        }
      } else {
        // A one-off still goes through the ordinary session create, so it picks up the
        // same room, the same overlap guard and the same two emails.
        await api('/sessions', {
          method: 'POST',
          body: {
            title: `${form.subject} lesson`, subject: form.subject,
            studentId: form.studentId, teacherId,
            startsAt: new Date(`${dayOpen}T${form.time}:00`).toISOString(),
            durationMin: Number(form.durationMin) || 60, mode: 'online',
          },
        })
        toast('Lesson booked — invite and reminder queued for both', 'ok')
      }
      setDayOpen(null); reloadAll()
    } catch (e: any) {
      toast(e?.message || 'Could not book', 'err')
    } finally { setBusy(false) }
  }

  async function cancelLesson() {
    if (!cancelling) return
    setBusy(true)
    try {
      await api(`/sessions/${cancelling.id}/status`, { method: 'POST', body: { status: 'cancelled' } })
      toast('Lesson cancelled — both told, reminders withdrawn', 'ok')
      setCancelling(null); reloadAll()
    } catch (e: any) { toast(e?.message || 'Failed', 'err') } finally { setBusy(false) }
  }

  // A pairing is what makes a booking possible at all, so it is managed here on the
  // teacher rather than on a separate screen an operator would have to go and find.
  async function addPair() {
    if (!newPair.studentId || !newPair.subject.trim()) { toast('Pick a student and a subject', 'err'); return }
    setBusy(true)
    try {
      await api('/tuition/allocations', {
        method: 'POST',
        body: { teacherId, studentId: newPair.studentId, subject: newPair.subject.trim() },
      })
      toast('Allocated', 'ok')
      setNewPair({ studentId: '', subject: '' })
      allocs.reload()
    } catch (e: any) { toast(e?.message || 'Failed', 'err') } finally { setBusy(false) }
  }

  async function removePair() {
    if (!dropPair) return
    setBusy(true)
    try {
      await api(`/tuition/allocations/${dropPair.id}`, { method: 'DELETE' })
      toast('Allocation removed. Lessons already booked are unaffected.', 'ok')
      setDropPair(null); allocs.reload()
    } catch (e: any) { toast(e?.message || 'Failed', 'err') } finally { setBusy(false) }
  }

  async function endSeries(s: LessonSeries) {
    try {
      const r = await api<any>(`/tuition/series/${s.id}/status`, { method: 'POST', body: { status: 'ended' } })
      toast(`Series ended. ${r?.upcomingKept ?? 0} booked lesson(s) still stand.`, 'ok')
      reloadAll()
    } catch (e: any) { toast(e?.message || 'Failed', 'err') }
  }

  const dayLessons = dayOpen ? (byDay.get(dayOpen) || []) : []

  return (
    <div className="col" style={{ gap: 16 }}>
      <div className="row between gap-8 wrap">
        <div className="row gap-8">
          <CalendarDays size={20} color={S.indigo} />
          <span className="h1">Schedule Call</span>
        </div>
        {!!teacher && (
          <div className="row gap-6">
            <button className="btn btn-ghost sm" onClick={() => shift(-1)}><ChevronLeft size={14} /></button>
            <span style={{ fontWeight: 700, minWidth: 150, textAlign: 'center' }}>
              {MONTHS[cursor.m]} {cursor.y}
            </span>
            <button className="btn btn-ghost sm" onClick={() => shift(1)}><ChevronRight size={14} /></button>
            <button className="btn btn-soft sm" onClick={() => setCursor({ y: today.getFullYear(), m: today.getMonth() })}>Today</button>
          </div>
        )}
      </div>

      {/* Step 1 — the teacher. Everything below is scoped to this choice. */}
      <Card className="col" style={{ gap: 10 }}>
        <SectionLabel>Teacher</SectionLabel>
        {teachers.loading ? <Skel h={38} />
          : teachers.error ? <ErrorState message={teachers.error} onRetry={teachers.reload} />
            : !teachers.data?.rows?.length
              ? <EmptyState icon={Users} title="No teachers yet" message="Add a teacher account under People → Team before scheduling." />
              : (
                <div className="row gap-8 wrap">
                  {teachers.data.rows.map((t) => (
                    <button key={t.id} onClick={() => setTeacherId(t.id)}
                      className={`btn sm ${teacherId === t.id ? 'btn-primary' : 'btn-soft'}`}>
                      {t.name || t.email}
                      {t.upcomingCount > 0 && <span style={{ opacity: .75, marginLeft: 6 }}>· {t.upcomingCount}</span>}
                    </button>
                  ))}
                </div>
              )}

        {!!teacher && (
          <div className="row between gap-8 wrap" style={{
            borderTop: '1px solid var(--hair)', paddingTop: 10, fontSize: 12.5, color: S.muted,
          }}>
            <span className="row gap-6">
              <Users size={13} />
              {students.length
                ? `${students.length} student${students.length === 1 ? '' : 's'} allocated — each pair has its own room`
                : 'No students allocated yet — nothing can be booked until there is one'}
            </span>
            {editable && (
              <button className="btn btn-soft sm" onClick={() => setPairOpen(true)}>
                <Users size={12} /> Students &amp; subjects
              </button>
            )}
          </div>
        )}
      </Card>

      {!teacherId ? (
        <Card>
          {/* The empty state picks the teacher itself rather than pointing at the row
              above it. Telling someone where to click, in the one place they are
              already looking, is a worse answer than letting them click here. */}
          <EmptyState
            icon={CalendarDays}
            title="Pick a teacher"
            message={
              teachers.loading ? 'Loading teachers…'
                : !teachers.data?.rows?.length
                  ? 'No teacher accounts yet. Add one under People, then come back.'
                  : 'Choose whose month to open. Everything below is scoped to them.'
            }
            action={
              teachers.data?.rows?.length ? (
                <div className="row gap-8 wrap" style={{ justifyContent: 'center' }}>
                  {teachers.data.rows.map((t) => (
                    <button key={t.id} className="btn btn-primary sm" onClick={() => setTeacherId(t.id)}>
                      {t.name || t.email}
                      {/* The pairing count is the useful number here: a teacher with
                          none cannot be booked at all, and saying so before the click
                          saves a trip into an empty month. */}
                      <span style={{ opacity: .75, marginLeft: 6, fontWeight: 600 }}>
                        {t.pairCount ? `${t.pairCount} student${t.pairCount === 1 ? '' : 's'}` : 'no students yet'}
                      </span>
                    </button>
                  ))}
                </div>
              ) : undefined
            }
          />
        </Card>
      ) : (
        <>
          {/* Step 2 — the month. */}
          <Card className="col" style={{ gap: 0, padding: 0, overflow: 'hidden' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7,1fr)' }}>
              {DOW.map((d) => (
                <div key={d} style={{
                  padding: '9px 10px', fontSize: 11, fontWeight: 700, letterSpacing: .4,
                  color: S.muted, textTransform: 'uppercase', borderBottom: '1px solid var(--hair)',
                }}>{d}</div>
              ))}
            </div>

            {cal.loading ? <div style={{ padding: 16 }}><Skel h={320} /></div>
              : cal.error ? <ErrorState message={cal.error} onRetry={cal.reload} />
                : (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7,1fr)' }}>
                    {grid.map((d) => {
                      const key = ymd(d)
                      const inMonth = d.getMonth() === cursor.m
                      const isToday = key === ymd(today)
                      const lessons = byDay.get(key) || []
                      return (
                        <button key={key} onClick={() => editable && openDay(key)}
                          disabled={!editable}
                          style={{
                            textAlign: 'left', minHeight: 94, padding: '7px 8px', background: 'none',
                            border: 'none', borderRight: '1px solid var(--hair)', borderBottom: '1px solid var(--hair)',
                            cursor: editable ? 'pointer' : 'default', opacity: inMonth ? 1 : .38,
                            display: 'flex', flexDirection: 'column', gap: 4,
                          }}>
                          <span style={{
                            fontSize: 12, fontWeight: 700,
                            color: isToday ? '#fff' : S.ink,
                            background: isToday ? S.indigo : 'transparent',
                            borderRadius: 999, width: 22, height: 22, display: 'grid', placeItems: 'center',
                          }}>{d.getDate()}</span>

                          {lessons.slice(0, 3).map((l) => (
                            <span key={l.id} title={`${timeOf(l.startsAt)} · ${l.studentName || ''} · ${l.subject || ''}`}
                              style={{
                                fontSize: 10.5, lineHeight: 1.35, padding: '2px 5px', borderRadius: 5,
                                background: l.status === 'cancelled' ? S.redSoft : l.seriesId ? S.purpleSoft : S.indigoSoft,
                                color: l.status === 'cancelled' ? S.red : l.seriesId ? S.purple : S.indigo,
                                overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                                textDecoration: l.status === 'cancelled' ? 'line-through' : 'none',
                              }}>
                              {timeOf(l.startsAt)} {l.studentName || l.studentEmail}
                            </span>
                          ))}
                          {lessons.length > 3 && (
                            <span style={{ fontSize: 10, color: S.muted }}>+{lessons.length - 3} more</span>
                          )}
                        </button>
                      )
                    })}
                  </div>
                )}
          </Card>

          {/* The rules behind the recurring lessons on the grid. Shown because a
              repeating lesson that cannot be found and stopped is a trap. */}
          {!!series.data?.rows?.length && (
            <Card className="col" style={{ gap: 10 }}>
              <SectionLabel>Repeating lessons</SectionLabel>
              {series.data.rows.map((s) => (
                <div key={s.id} className="row between gap-8 wrap" style={{ fontSize: 13 }}>
                  <span className="row gap-8" style={{ minWidth: 0 }}>
                    <Repeat size={13} color={S.purple} />
                    <b>{s.studentName || s.studentEmail}</b>
                    <span style={{ color: S.muted }}>
                      {s.subject} · {s.byWeekday.map((d) => DOW[d]).join(', ')} · {String(s.timeOfDay).slice(0, 5)} · {s.durationMin}m
                    </span>
                    <Badge tone={s.status === 'active' ? 'emerald' : 'gold'} dot={false}>{s.status}</Badge>
                    <span style={{ color: S.faint, fontSize: 12 }}>{s.upcomingCount} upcoming</span>
                  </span>
                  {editable && s.status === 'active' && (
                    <button className="btn btn-ghost sm" onClick={() => endSeries(s)}>
                      <X size={12} /> End series
                    </button>
                  )}
                </div>
              ))}
            </Card>
          )}
        </>
      )}

      {/* Step 3 — the day. Existing lessons first, then the form to add one. */}
      <Modal open={!!dayOpen} onClose={() => setDayOpen(null)} width={600}
        title={dayOpen ? new Date(dayOpen + 'T00:00:00').toLocaleDateString('en-IN', {
          weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
        }) : ''}
        footer={
          <>
            <button className="btn btn-ghost" onClick={() => setDayOpen(null)} disabled={busy}>Close</button>
            <button className="btn btn-primary" onClick={book} disabled={busy}>
              <Plus size={14} /> {form.mode === 'weekly' ? 'Book every week' : 'Book this lesson'}
            </button>
          </>
        }>
        <div className="col" style={{ gap: 14 }}>
          {!!dayLessons.length && (
            <div className="col" style={{ gap: 6 }}>
              <SectionLabel>Already booked</SectionLabel>
              {dayLessons.map((l) => (
                <div key={l.id} className="row between gap-8" style={{
                  fontSize: 12.5, background: 'var(--bg, #F6F7F9)', borderRadius: 8, padding: '7px 10px',
                }}>
                  <span className="row gap-6">
                    <Clock size={12} color={S.muted} />
                    <b>{timeOf(l.startsAt)}</b>
                    <span>{l.studentName || l.studentEmail}</span>
                    <span style={{ color: S.muted }}>{l.subject}</span>
                    {l.seriesId && <Badge tone="purple" dot={false}>repeats</Badge>}
                    {l.status === 'cancelled' && <Badge tone="red" dot={false}>cancelled</Badge>}
                  </span>
                  {editable && l.status === 'scheduled' && (
                    <button className="btn btn-ghost sm" onClick={() => setCancelling(l)}><Trash2 size={12} /></button>
                  )}
                </div>
              ))}
            </div>
          )}

          <div className="col" style={{ gap: 10 }}>
            <SectionLabel>New lesson</SectionLabel>

            {!students.length ? (
              <div className="col" style={{
                gap: 9, fontSize: 12.5, lineHeight: 1.5, color: '#8A5A00', background: S.goldSoft,
                border: `1px solid ${S.gold}`, borderRadius: 7, padding: '10px 12px',
              }}>
                <span>
                  <b>{teacher?.name || 'This teacher'}</b> has no students yet. A lesson needs a
                  pairing first — it says who teaches whom, for which subject, and it is what
                  lets a booking fill the teacher in by itself.
                </span>
                {editable && (
                  <div className="row">
                    {/* Takes them to the fix rather than naming where it lives. The day
                        popup closes because the pairing dialog replaces it; reopening the
                        day afterwards is one click and the student is then in the list. */}
                    <button className="btn btn-soft sm"
                      onClick={() => { setDayOpen(null); setPairOpen(true) }}>
                      <Users size={12} /> Add a student for {teacher?.name || 'this teacher'}
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <>
                <div className="row gap-8 wrap">
                  <div className="col" style={{ gap: 4, flex: '1 1 220px' }}>
                    <label>Student</label>
                    {/* Just the name. Five names in this database belong to more than
                        one student ("John Doe" is two accounts), so a name alone cannot
                        always identify one — but it usually can, and demanding an email
                        every time to cover the exception is a tax on the common case.
                        When the name IS ambiguous, a second box appears and asks. */}
                    <input
                      className="input"
                      list="student-names"
                      placeholder="Type a name…"
                      value={form.studentLabel || ''}
                      onChange={(e) => {
                        const typed = e.target.value
                        const key = typed.trim().toLowerCase()
                        const hits = students.filter(
                          (s) => s.name.toLowerCase() === key || (s.email || '').toLowerCase() === key)
                        const only = hits.length === 1 ? hits[0] : null
                        const subs = only ? only.subjects : []
                        setForm({
                          ...form,
                          studentLabel: typed,
                          studentId: only ? only.id : '',
                          subject: subs.length === 1 ? subs[0] : (only ? form.subject : ''),
                        })
                      }}
                    />
                    <datalist id="student-names">
                      {[...new Set(students.map((s) => s.name))].map((n) => <option key={n} value={n} />)}
                    </datalist>

                    {/* Only rendered when the name matched several people. */}
                    {(() => {
                      const key = (form.studentLabel || '').trim().toLowerCase()
                      const hits = key ? students.filter((s) => s.name.toLowerCase() === key) : []
                      if (hits.length < 2) return null
                      return (
                        <select value={form.studentId}
                          onChange={(e) => {
                            const id = e.target.value
                            const subs = students.find((x) => x.id === id)?.subjects || []
                            setForm({ ...form, studentId: id, subject: subs.length === 1 ? subs[0] : '' })
                          }}>
                          <option value="">{hits.length} students are called that — pick the email</option>
                          {hits.map((h) => (
                            <option key={h.id} value={h.id}>
                              {h.email || '(no email)'}{h.classLevel != null ? ` · Class ${h.classLevel}` : ''}
                            </option>
                          ))}
                        </select>
                      )
                    })()}

                    <span style={{ fontSize: 11.5, color: form.studentLabel && !form.studentId ? S.red : S.faint }}>
                      {!form.studentLabel
                        ? 'Already paired students are listed first.'
                        : form.studentId
                          ? (subjectsFor(form.studentId).length
                              ? 'Already paired with this teacher.'
                              : 'Not paired yet — saving will create the pairing.')
                          : students.some((x) => x.name.toLowerCase() === form.studentLabel.trim().toLowerCase())
                            ? 'Pick which one from the list above.'
                            : 'No student of that name — choose from the list.'}
                    </span>
                  </div>
                  <div className="col" style={{ gap: 4, flex: '1 1 220px' }}>
                    <label>Student email</label>
                    {/* The same choice from the other side. Whoever is booking usually
                        has one or the other to hand — a name from a phone call, an
                        address from a message — and should not have to translate.
                        Filling either fills the other, because both write studentId. */}
                    <input
                      className="input"
                      list="student-emails"
                      placeholder="student@example.com"
                      value={form.studentId
                        ? (students.find((x) => x.id === form.studentId)?.email || '')
                        : (form.studentEmail || '')}
                      onChange={(e) => {
                        const typed = e.target.value
                        const hit = students.find(
                          (x) => (x.email || '').toLowerCase() === typed.trim().toLowerCase())
                        const subs = hit ? hit.subjects : []
                        setForm({
                          ...form,
                          studentEmail: typed,
                          studentId: hit ? hit.id : '',
                          // Filling the name box too is the point: one field answers both.
                          studentLabel: hit ? hit.name : form.studentLabel,
                          subject: subs.length === 1 ? subs[0] : (hit ? form.subject : ''),
                        })
                      }}
                    />
                    <datalist id="student-emails">
                      {students.filter((x) => x.email).map((x) => <option key={x.id} value={x.email} />)}
                    </datalist>
                  </div>
                  <div className="col" style={{ gap: 4, flex: '1 1 160px' }}>
                    <label>Subject</label>
                    {/* Also typeable: a student who is not paired yet has no subjects to
                        offer, and the first lesson is exactly when a new subject starts. */}
                    <input
                      className="input"
                      list="subject-options"
                      placeholder="Physics"
                      value={form.subject}
                      onChange={(e) => setForm({ ...form, subject: e.target.value })}
                    />
                    <datalist id="subject-options">
                      {subjectsFor(form.studentId).map((sub) => <option key={sub} value={sub} />)}
                    </datalist>
                  </div>
                </div>

                {/* Regular vs One-Time. The difference is one booking or a term of them,
                    so it is a visible choice rather than a checkbox at the bottom. */}
                <div className="row gap-6">
                  {([['once', 'One-time'], ['weekly', 'Repeats weekly']] as const).map(([k, l]) => (
                    <button key={k} className={`btn sm ${form.mode === k ? 'btn-primary' : 'btn-soft'}`}
                      onClick={() => setForm({ ...form, mode: k })}>
                      {k === 'weekly' ? <Repeat size={13} /> : <Clock size={13} />} {l}
                    </button>
                  ))}
                </div>

                <div className="row gap-8 wrap">
                  <div className="col" style={{ gap: 4, flex: '1 1 130px' }}>
                    <label>Start time</label>
                    <input type="time" value={form.time} onChange={(e) => setForm({ ...form, time: e.target.value })} />
                  </div>
                  <div className="col" style={{ gap: 4, flex: '1 1 110px' }}>
                    <label>Minutes</label>
                    <input type="number" min={15} step={5} value={form.durationMin}
                      onChange={(e) => setForm({ ...form, durationMin: e.target.value })} />
                  </div>
                  {form.mode === 'weekly' && (
                    <div className="col" style={{ gap: 4, flex: '1 1 150px' }}>
                      <label>Repeat until <span className="faint">— optional</span></label>
                      <input type="date" value={form.endsOn}
                        onChange={(e) => setForm({ ...form, endsOn: e.target.value })} />
                    </div>
                  )}
                </div>

                {form.mode === 'weekly' && (
                  <div className="col" style={{ gap: 5 }}>
                    <label>On these days</label>
                    <div className="row gap-4 wrap">
                      {DOW.map((d, i) => (
                        <button key={d}
                          className={`btn sm ${form.byWeekday.includes(i) ? 'btn-primary' : 'btn-soft'}`}
                          onClick={() => setForm({
                            ...form,
                            byWeekday: form.byWeekday.includes(i)
                              ? form.byWeekday.filter((x) => x !== i)
                              : [...form.byWeekday, i].sort(),
                          })}>{d}</button>
                      ))}
                    </div>
                  </div>
                )}

                {/* States the consequences before the button is pressed, because every
                    one of them reaches a real person's inbox. */}
                <div style={{
                  fontSize: 11.5, lineHeight: 1.6, color: S.muted, background: 'var(--bg, #F6F7F9)',
                  border: '1px solid var(--hair)', borderRadius: 8, padding: '10px 12px',
                }}>
                  <b style={{ color: S.ink }}>On save</b>
                  <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                    {form.studentId && !subjectsFor(form.studentId).includes(form.subject.trim()) && form.subject.trim()
                      ? <li><b>{teacher?.name}</b> will be paired with this student for {form.subject.trim()}, and both are emailed about it.</li>
                      : null}
                    <li>The lesson uses this student and teacher&apos;s own permanent room.</li>
                    <li>Student and teacher are each emailed the link, separately.</li>
                    <li>Both get a reminder 10 minutes before it starts.</li>
                    {form.mode === 'weekly' && <li>Dates where either is already busy are skipped and reported.</li>}
                  </ul>
                </div>
              </>
            )}
          </div>
        </div>
      </Modal>

      {/* Who this teacher may be booked with, and for what. */}
      <Modal open={pairOpen} onClose={() => setPairOpen(false)} width={560}
        title={`${teacher?.name || 'Teacher'} — students & subjects`}
        footer={<button className="btn btn-ghost" onClick={() => setPairOpen(false)}>Done</button>}>
        <div className="col" style={{ gap: 14 }}>
          <div style={{ fontSize: 12.5, lineHeight: 1.55, color: S.muted }}>
            A pairing says this teacher teaches this student this subject. Booking a lesson
            then needs only the student and the subject — the teacher follows from here, so a
            weekly lesson cannot drift to a different person.
          </div>

          <div className="col" style={{ gap: 6 }}>
            <SectionLabel>Allocated</SectionLabel>
            {allocs.loading ? <Skel h={30} />
              : !allocs.data?.rows?.length
                ? <div style={{ fontSize: 12.5, color: S.faint }}>Nothing yet.</div>
                : allocs.data.rows.map((a) => (
                  <div key={a.id} className="col" style={{
                    gap: 6, fontSize: 12.5, background: 'var(--bg, #F6F7F9)', borderRadius: 8, padding: '8px 10px',
                  }}>
                    <div className="row between gap-8">
                      <span className="row gap-6">
                        <b>{a.studentName || a.studentEmail}</b>
                        <Badge tone="indigo" dot={false}>{a.subject}</Badge>
                        {a.studentClass != null && <span style={{ color: S.faint }}>Class {a.studentClass}</span>}
                      </span>
                      {editable && (
                        <button className="btn btn-ghost sm" onClick={() => setDropPair(a)}><Trash2 size={12} /></button>
                      )}
                    </div>

                    {/* This pair's permanent room. Shown on the pairing, not on the
                        teacher, because that is who it belongs to: these two always
                        meet here, and no other student can be in it. */}
                    {a.meetingLink ? (
                      <div className="row between gap-6" style={{ minWidth: 0 }}>
                        <span className="row gap-5" style={{ color: S.muted, minWidth: 0 }}>
                          <Link2 size={12} />
                          <span style={{
                            fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 11,
                            overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                          }}>{a.meetingLink.replace(/^https?:\/\//, '')}</span>
                        </span>
                        <span className="row gap-4">
                          <a href={a.meetingLink} target="_blank" rel="noreferrer" className="btn btn-ghost sm">
                            <ExternalLink size={11} />
                          </a>
                          {editable && (
                            <button className="btn btn-ghost sm" title="Replace this room — only if the link has leaked"
                              onClick={async () => {
                                try {
                                  const r = await api<any>(`/tuition/allocations/${a.id}/room/rotate`, { method: 'POST' })
                                  toast(`New room. ${r?.upcomingRepointed ?? 0} upcoming lesson(s) moved to it.`, 'ok')
                                  allocs.reload(); cal.reload()
                                } catch (e: any) { toast(e?.message || 'Failed', 'err') }
                              }}>
                              <RefreshCw size={11} />
                            </button>
                          )}
                        </span>
                      </div>
                    ) : (
                      <span className="row gap-5" style={{ color: S.faint, fontSize: 11.5 }}>
                        <AlertTriangle size={11} color={S.gold} />
                        Room is created on this pair&apos;s first lesson.
                      </span>
                    )}
                  </div>
                ))}
          </div>

          {editable && (
            <div className="col" style={{ gap: 8, borderTop: '1px solid var(--hair)', paddingTop: 12 }}>
              <SectionLabel>Add one</SectionLabel>
              <div className="row gap-8 wrap">
                {/* Two ways into the same choice. Both <select>s are bound to
                    studentId, so picking in either moves the other — an operator who
                    knows the name uses the first, one holding an email address uses the
                    second, and neither has to translate.

                    Kept apart rather than concatenated because four students here are
                    called "Arpita": a combined label made the list wide and still read
                    as four near-identical rows. */}
                <div className="col" style={{ gap: 4, flex: '1 1 200px' }}>
                  <label>Student name</label>
                  <select value={newPair.studentId}
                    onChange={(e) => setNewPair({ ...newPair, studentId: e.target.value })}>
                    <option value="">Choose…</option>
                    {(allStudents.data?.rows || []).map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name || '(no name)'}{s.classLevel != null ? ` · Class ${s.classLevel}` : ''}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="col" style={{ gap: 4, flex: '1 1 240px' }}>
                  <label>Student email</label>
                  <select value={newPair.studentId}
                    onChange={(e) => setNewPair({ ...newPair, studentId: e.target.value })}>
                    <option value="">Choose…</option>
                    {(allStudents.data?.rows || [])
                      // Only those with an address: a pairing to a student we cannot
                      // email is a lesson nobody will be told about.
                      .filter((s) => !!s.email)
                      .map((s) => <option key={s.id} value={s.id}>{s.email}</option>)}
                  </select>
                </div>
                <div className="col" style={{ gap: 4, flex: '1 1 150px' }}>
                  <label>Subject</label>
                  <input value={newPair.subject} placeholder="Physics"
                    onChange={(e) => setNewPair({ ...newPair, subject: e.target.value })} />
                </div>
              </div>
              <div className="row">
                <button className="btn btn-primary sm" onClick={addPair} disabled={busy}>
                  <Plus size={13} /> Allocate
                </button>
              </div>
            </div>
          )}
        </div>
      </Modal>

      <ConfirmDialog
        open={!!dropPair} onClose={() => setDropPair(null)} onConfirm={removePair} busy={busy} danger
        title="Remove this allocation?"
        confirmLabel="Remove"
        message={dropPair
          ? `${dropPair.teacherName} will no longer be bookable for ${dropPair.studentName || dropPair.studentEmail}'s ${dropPair.subject}. Lessons already in the diary are not cancelled.`
          : ''}
      />

      <ConfirmDialog
        open={!!cancelling} onClose={() => setCancelling(null)} onConfirm={cancelLesson} busy={busy} danger
        title="Cancel this lesson?"
        confirmLabel="Cancel lesson"
        message={cancelling
          ? `${cancelling.studentName || cancelling.studentEmail} at ${timeOf(cancelling.startsAt)}. Both of them are emailed, and the pending reminder is withdrawn.`
          : ''}
      />
    </div>
  )
}
