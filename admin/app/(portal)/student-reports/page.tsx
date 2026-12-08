'use client'

// Student Reports — what every student actually did over the last 7 / 30 / 90 days:
// lessons, practice, tests, doubts, Brain Gym, homework, Study Kit and AI Teacher time.
// Click a student for their day-by-day report (/student-reports/[id]).
// Server: controllers/admin/studentReports.controller.js (GET /student-reports).

import { useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Search, Users, UserCheck, UserX, BookOpen, ClipboardList, MessageCircleQuestion, Bot, Inbox, ChevronRight } from 'lucide-react'
import { useApi, useDebounced } from '@/components/useApi'
import { Badge, Card, EmptyState, ErrorState, Skel, StatCard } from '@/components/ui'
import { Segmented, Pager } from '@/components/people/parts'
import { fmtDateTime, timeAgo } from '@/lib/format'
import { WINDOWS, type ReportTotals } from '@/components/reports/studentReport'

interface Row extends ReportTotals { id: string; name: string | null; email: string | null; phone: string | null; grade: string | null; school: string | null }
interface ListData {
  days: number; total: number; page: number; totalPages: number; rows: Row[]
  summary: { students: number; active: number; inactive: number; lessons: number; practice: number; tests: number; doubts: number; aiMinutes: number }
}

const SORTS = [
  { value: 'active', label: 'Recently active' },
  { value: 'work', label: 'Most work' },
  { value: 'days', label: 'Most active days' },
  { value: 'idle', label: 'Inactive first' },
  { value: 'name', label: 'Name' },
]

const nameOf = (r: { name: string | null; email: string | null; phone: string | null }) => r.name || r.email || r.phone || 'Student'
// "12 · 80%" — a count, and its accuracy when there is one.
const countAcc = (n: number, acc: number | null) => (n ? <span>{n}{acc != null && <span className="faint"> · {acc}%</span>}</span> : <span className="faint">—</span>)
const count = (n: number) => (n ? n : <span className="faint">—</span>)

export default function StudentReportsPage() {
  const router = useRouter()
  const meta = useApi<{ classes: { value: number; label: string }[] }>('/users/meta')
  const classes = meta.data?.classes || []
  const [days, setDays] = useState('30')
  const [klass, setKlass] = useState('')
  const [sort, setSort] = useState('active')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const debounced = useDebounced(search, 300)
  useEffect(() => { setPage(1) }, [days, klass, sort, debounced])

  const params = useMemo(() => ({ days, class: klass, sort, search: debounced, page, pageSize: 50 }), [days, klass, sort, debounced, page])
  const { data, loading, error, reload } = useApi<ListData>('/student-reports', params)
  const rows = data?.rows || []
  const s = data?.summary

  return (
    <div className="col gap-16">
      <div className="page-head">
        <div>
          <h1 className="h1">Student Reports</h1>
          <div className="sub">What every student did — lessons, practice, tests, doubts, homework and AI Teacher time. Click a student for their day-by-day report.</div>
        </div>
        <div className="actions">
          <Segmented value={days} onChange={setDays} options={WINDOWS} />
        </div>
      </div>

      <div className="grid cols-4">
        <StatCard icon={Users} tone="indigo" label="Students" value={s ? s.students : null} />
        <StatCard icon={UserCheck} tone="emerald" label="Did some work" value={s ? s.active : null} />
        <StatCard icon={UserX} tone="orange" label="Did nothing" value={s ? s.inactive : null} />
        <StatCard icon={Bot} tone="purple" label="AI Teacher minutes" value={s ? s.aiMinutes : null} />
      </div>
      <div className="grid cols-3">
        <StatCard icon={BookOpen} tone="blue" label="Lessons studied" value={s ? s.lessons : null} />
        <StatCard icon={ClipboardList} tone="cyan" label="Practice questions + tests" value={s ? s.practice + s.tests : null} />
        <StatCard icon={MessageCircleQuestion} tone="gold" label="Doubts asked" value={s ? s.doubts : null} />
      </div>

      <div className="list-toolbar">
        <div className="search"><Search size={16} /><input className="input" placeholder="Search name, email, phone or school…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search students" /></div>
        <select className="select" style={{ width: 'auto' }} value={klass} onChange={(e) => setKlass(e.target.value)} aria-label="Class">
          <option value="">All classes</option>
          {classes.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
        </select>
        <select className="select" style={{ width: 'auto' }} value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort">
          {SORTS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </div>

      <Card style={{ padding: 0 }}>
        {loading && !data ? <div style={{ padding: 14 }}>{Array.from({ length: 6 }).map((_, i) => <Skel key={i} h={44} r={10} style={{ marginBottom: 8 }} />)}</div>
          : error ? <ErrorState message={error} onRetry={reload} />
          : !rows.length ? <EmptyState icon={Inbox} title="No students found" message="No student matches. Try All classes, or check the spelling." />
          : (
            <div className="table-wrap">
              <table className="tbl">
                <thead>
                  <tr>
                    <th>Student</th><th>Class</th><th>Last active</th><th>Active days</th>
                    <th>Lessons</th><th>Practice</th><th>Tests</th><th>Doubts</th><th>Homework</th><th>Study Kit</th><th>AI min</th><th />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} style={{ cursor: 'pointer' }} onClick={() => router.push(`/student-reports/${r.id}?days=${days}`)}>
                      <td><div className="strong">{nameOf(r)}</div><div className="faint" style={{ fontSize: 11.5 }}>{r.email || r.phone || '—'}</div></td>
                      <td>{r.grade || '—'}</td>
                      <td title={r.lastActiveAt ? fmtDateTime(r.lastActiveAt) : ''}>{r.lastActiveAt ? timeAgo(r.lastActiveAt) : <span className="faint">Never</span>}</td>
                      <td>{r.activeDays ? <Badge tone="emerald" dot={false}>{r.activeDays} day{r.activeDays === 1 ? '' : 's'}</Badge> : <Badge tone="orange" dot={false}>None</Badge>}</td>
                      <td>{count(r.lessons)}</td>
                      <td>{countAcc(r.practice, r.practiceAccuracy)}</td>
                      <td>{countAcc(r.tests, r.testsAccuracy)}</td>
                      <td>{count(r.doubts)}</td>
                      <td>{r.homeworkDone || r.homeworkMissed
                        ? <span>{r.homeworkDone || 0}{r.homeworkMissed ? <span style={{ color: 'var(--danger, #DC2F35)' }}> · {r.homeworkMissed} missed</span> : null}</span>
                        : <span className="faint">—</span>}</td>
                      <td>{count(r.studyKitOpened)}</td>
                      <td>{count(r.aiMinutes)}</td>
                      <td style={{ textAlign: 'right' }}><ChevronRight size={16} className="faint" /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        {data && <Pager page={data.page} totalPages={data.totalPages} total={data.total} onPage={setPage} />}
      </Card>
      <div className="faint" style={{ fontSize: 12 }}>
        Days are India time. Practice and tests show the count, then the share answered right. Study Kit counts files and book sections the student opened.
      </div>
    </div>
  )
}
