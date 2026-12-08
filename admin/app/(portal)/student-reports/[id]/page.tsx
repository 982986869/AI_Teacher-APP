'use client'

// One student's report: totals for the window, practice by subject, and every day they
// worked, newest first — lessons, practice, tests, doubts, lesson quizzes, Brain Gym,
// homework, Study Kit, books and AI Teacher time.
// Server: controllers/admin/studentReports.controller.js (GET /student-reports/:id).

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import {
  ArrowLeft, CalendarCheck, BookOpen, ClipboardList, FileCheck2, MessageCircleQuestion, CircleHelp,
  Dumbbell, NotebookPen, FolderOpen, Bot, BookMarked, UserRound, type LucideIcon,
} from 'lucide-react'
import { useApi } from '@/components/useApi'
import { Badge, Card, EmptyState, ErrorState, MiniStat, SectionHead, Skel } from '@/components/ui'
import { BarList } from '@/components/charts'
import { Segmented } from '@/components/people/parts'
import { accent, type AccentKey } from '@/lib/theme'
import { WINDOWS, type ReportTotals } from '@/components/reports/studentReport'

interface Item {
  type: 'lesson' | 'practice' | 'test' | 'doubt' | 'quiz' | 'brainGym' | 'homework' | 'studyKit' | 'book'
  at: string; title: string; subject?: string | null; chapter?: string | null; kind?: string | null; book?: string | null
  correct?: number; total?: number; attempted?: number; done?: number; completed?: boolean; minutes?: number
  count?: number; level?: number; submitted?: boolean; checked?: boolean; comment?: string | null; opens?: number
}
interface Detail {
  days: number
  student: { id: string; name: string | null; email: string | null; phone: string | null; grade: string | null; school: string | null; board: string | null; stream: string | null }
  totals: ReportTotals
  practiceBySubject: { subject: string; total: number; correct: number; accuracy: number | null }[]
  timeline: { date: string; ai: { minutes: number; requests: number } | null; items: Item[] }[]
}

const TYPE: Record<Item['type'], { label: string; icon: LucideIcon; tone: AccentKey }> = {
  lesson: { label: 'Lesson', icon: BookOpen, tone: 'blue' },
  practice: { label: 'Practice', icon: ClipboardList, tone: 'cyan' },
  test: { label: 'Test', icon: FileCheck2, tone: 'indigo' },
  doubt: { label: 'Doubts', icon: MessageCircleQuestion, tone: 'gold' },
  quiz: { label: 'Lesson quiz', icon: CircleHelp, tone: 'purple' },
  brainGym: { label: 'Brain Gym', icon: Dumbbell, tone: 'emerald' },
  homework: { label: 'Homework', icon: NotebookPen, tone: 'orange' },
  studyKit: { label: 'Study Kit', icon: FolderOpen, tone: 'purple' },
  book: { label: 'Book', icon: BookMarked, tone: 'purple' },
}

const score = (c?: number, t?: number) => (t ? `${c ?? 0}/${t} right (${Math.round(((c ?? 0) / t) * 100)}%)` : null)

// The right-hand result of one row: how it went, in a few words.
function resultOf(i: Item): string | null {
  switch (i.type) {
    case 'lesson': return i.completed ? 'Completed' : i.total ? `${i.done}/${i.total} slides` : null
    case 'practice': case 'quiz': case 'brainGym': return score(i.correct, i.total)
    case 'test': return i.total ? score(i.correct, i.total) : i.attempted ? `${i.attempted} answered` : null
    case 'doubt': return `${i.count} doubt${i.count === 1 ? '' : 's'} asked`
    case 'homework': return i.checked ? 'Submitted · checked' : i.submitted ? 'Submitted' : 'Marked done'
    case 'book': return i.opens && i.opens > 1 ? `Opened ${i.opens} times` : 'Opened'
    case 'studyKit': return 'Opened'
  }
}
function subOf(i: Item): string {
  const kind = i.type === 'test' ? i.kind : i.type === 'book' ? [i.book, i.kind].filter(Boolean).join(' · ') : null
  return [TYPE[i.type].label, kind, i.subject, i.chapter && i.chapter !== i.title ? i.chapter : null,
    i.minutes ? `${i.minutes} min` : null, i.level ? `Level ${i.level}` : null].filter(Boolean).join(' · ')
}
const dayLabel = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
const timeLabel = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })

export default function StudentReportPage() {
  const id = String(useParams().id)
  const [days, setDays] = useState('30')
  // Keep the window the list was showing (?days=). Read once on mount: useSearchParams
  // would need a Suspense boundary for no gain here.
  useEffect(() => {
    const d = new URLSearchParams(window.location.search).get('days')
    if (d && WINDOWS.some((w) => w.value === d)) setDays(d)
  }, [])
  const { data, loading, error, reload } = useApi<Detail>(`/student-reports/${id}`, { days })
  const t = data?.totals
  const st = data?.student
  const name = st ? st.name || st.email || st.phone || 'Student' : ''

  return (
    <div className="col gap-16" style={{ maxWidth: 1080, margin: '0 auto', width: '100%' }}>
      <div><Link href="/student-reports" className="btn btn-ghost sm"><ArrowLeft size={14} /> Back to Student Reports</Link></div>

      <div className="page-head">
        <div>
          <h1 className="h1">{st ? name : <Skel w={220} h={26} />}</h1>
          <div className="sub">{st ? [st.grade ? `Class ${String(st.grade).replace(/^class\s*/i, '')}` : null, st.stream, st.board, st.school, st.email || st.phone].filter(Boolean).join('  ·  ') : ''}</div>
        </div>
        <div className="actions">
          <Segmented value={days} onChange={setDays} options={WINDOWS} />
          {st && <Link href={`/people/students/${st.id}`} className="btn btn-ghost sm"><UserRound size={14} /> Profile</Link>}
        </div>
      </div>

      {error && <ErrorState message={error} onRetry={reload} />}

      <div className="grid cols-4">
        <MiniStat icon={CalendarCheck} tone="emerald" label={`Active days (of ${days})`} value={t ? t.activeDays : null} />
        <MiniStat icon={BookOpen} tone="blue" label={t && t.lessonsCompleted ? `Lessons · ${t.lessonsCompleted} completed` : 'Lessons'} value={t ? t.lessons : null} />
        <MiniStat icon={ClipboardList} tone="cyan" label={t && t.practiceAccuracy != null ? `Practice questions · ${t.practiceAccuracy}% right` : 'Practice questions'} value={t ? t.practice : null} />
        <MiniStat icon={FileCheck2} tone="indigo" label={t && t.testsAccuracy != null ? `Tests · ${t.testsAccuracy}% right` : 'Tests'} value={t ? t.tests : null} />
        <MiniStat icon={MessageCircleQuestion} tone="gold" label="Doubts asked" value={t ? t.doubts : null} />
        <MiniStat icon={CircleHelp} tone="purple" label={t && t.quizAccuracy != null ? `Lesson quiz answers · ${t.quizAccuracy}% right` : 'Lesson quiz answers'} value={t ? t.quizzes : null} />
        <MiniStat icon={NotebookPen} tone="orange" label={t && t.homeworkMissed ? `Homework done · ${t.homeworkMissed} missed` : 'Homework done'} value={t ? t.homeworkDone : null} />
        <MiniStat icon={Bot} tone="purple" label="AI Teacher minutes" value={t ? t.aiMinutes : null} />
      </div>

      <div className="grid cols-2">
        <Card>
          <SectionHead title="Practice by subject" tone="cyan" />
          {loading && !data ? <Skel h={120} />
            : data?.practiceBySubject.length
              ? <BarList tone="cyan" valueSuffix="% right" items={data.practiceBySubject.map((s) => ({ label: s.subject, sub: `${s.total} question${s.total === 1 ? '' : 's'}`, value: s.accuracy ?? 0 }))} />
              : <EmptyState icon={ClipboardList} title="No practice" message="No practice questions in this window." />}
        </Card>
        <Card>
          <SectionHead title="Also" tone="emerald" />
          <div className="col gap-12">
            <MiniStat icon={Dumbbell} tone="emerald" label="Brain Gym sets" value={t ? t.brainGym : null} />
            <MiniStat icon={FolderOpen} tone="purple" label="Study Kit and book sections opened" value={t ? t.studyKitOpened : null} />
            <MiniStat icon={BookOpen} tone="blue" label="New AI Teacher lessons started" value={t ? t.aiLessons : null} />
          </div>
        </Card>
      </div>

      <Card>
        <SectionHead title="Day by day" tone="indigo" right={data ? <span className="faint" style={{ fontSize: 12 }}>{data.timeline.length} day{data.timeline.length === 1 ? '' : 's'} with work · India time</span> : null} />
        {loading && !data ? Array.from({ length: 4 }).map((_, i) => <Skel key={i} h={52} r={10} style={{ marginBottom: 8 }} />)
          : !data?.timeline.length ? <EmptyState icon={CalendarCheck} title="Nothing in this window" message="This student did no work in the chosen days. Try a longer window." />
          : (
            <div className="col gap-16">
              {data.timeline.map((day) => (
                <div key={day.date}>
                  <div className="row gap-8" style={{ alignItems: 'center', marginBottom: 8 }}>
                    <b style={{ fontSize: 13.5 }}>{dayLabel(day.date)}</b>
                    <Badge tone="indigo" dot={false}>{day.items.length} thing{day.items.length === 1 ? '' : 's'}</Badge>
                    {day.ai && day.ai.minutes > 0 && <Badge tone="purple" dot={false}>AI Teacher {day.ai.minutes} min</Badge>}
                  </div>
                  <div className="col" style={{ border: '1px solid var(--hair)', borderRadius: 12, overflow: 'hidden' }}>
                    {day.items.map((i, k) => {
                      const m = TYPE[i.type]; const a = accent(m.tone); const Icon = m.icon
                      const result = resultOf(i)
                      return (
                        <div key={k} className="row gap-12" style={{ alignItems: 'center', padding: '10px 14px', borderTop: k ? '1px solid var(--hair)' : undefined }}>
                          <span style={{ width: 32, height: 32, borderRadius: 9, background: a.soft, display: 'grid', placeItems: 'center', flexShrink: 0 }}><Icon size={15} color={a.color} strokeWidth={2.4} /></span>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div className="strong" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{i.title}</div>
                            <div className="faint" style={{ fontSize: 11.5 }}>{subOf(i)}</div>
                            {i.comment && <div style={{ fontSize: 12, marginTop: 2 }}>Teacher: “{i.comment}”</div>}
                          </div>
                          {result && <div style={{ fontSize: 12.5, fontWeight: 600, whiteSpace: 'nowrap' }}>{result}</div>}
                          <div className="faint" style={{ fontSize: 11.5, width: 64, textAlign: 'right', flexShrink: 0 }}>{timeLabel(i.at)}</div>
                        </div>
                      )
                    })}
                    {!day.items.length && <div className="faint" style={{ padding: '10px 14px', fontSize: 12.5 }}>Used the AI Teacher only.</div>}
                  </div>
                </div>
              ))}
            </div>
          )}
      </Card>
    </div>
  )
}
