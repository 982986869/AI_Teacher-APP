'use client'

// Teaching staff — one row per person you employ.
//
// Kept apart from Students for a reason beyond tidiness: a teacher is a PRIVILEGE, not
// a preference. The role carries full content access and opens the teacher routes, so
// the set of people holding it should be short, deliberate and easy to read at a
// glance. A teacher buried in a list of three thousand students is not reviewable.
//
// This page is also where the escalation would show: anyone here who was not hired
// should not be here.

import { useMemo, useState } from 'react'
import { Search, GraduationCap, Plus, Copy, Link2, UserCheck } from 'lucide-react'
import { useApi, useDebounced } from '@/components/useApi'
import { PageHero, Badge, Skel, ErrorState, EmptyState } from '@/components/ui'
import { PersonRow, Pager } from '@/components/people/parts'
import { Modal } from '@/components/Modal'
import { useAuth } from '@/lib/auth'
import { useToast } from '@/lib/toast'
import { api } from '@/lib/api'
import { timeAgo } from '@/lib/format'
import { S } from '@/lib/theme'
import type { Paged, UserRow } from '@/lib/types'

export default function TeachersPage() {
  const { can } = useAuth()
  const toast = useToast()
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [addOpen, setAddOpen] = useState(false)
  const [form, setForm] = useState({ name: '', email: '', password: '' })
  const [busy, setBusy] = useState(false)
  const [tempPw, setTempPw] = useState<{ email: string; password: string } | null>(null)
  const debounced = useDebounced(search, 350)

  // users.role, not users.edit: hiring a teacher is the same kind of act as granting an
  // admin role, so it takes the same permission.
  const canHire = can('users.role')

  const params = useMemo(() => ({ search: debounced, role: 'teacher', page, pageSize: 20 }), [debounced, page])
  const { data, loading, error, reload } = useApi<Paged<UserRow>>('/users', params)
  const rows = data?.rows || []

  async function addTeacher() {
    if (!form.name.trim() || !form.email.trim()) { toast('Name and email are both needed', 'err'); return }
    setBusy(true)
    try {
      const r = await api<{ created: boolean; promoted: boolean; email: string; temporaryPassword?: string }>(
        '/users/teachers', {
          method: 'POST',
          body: {
            name: form.name.trim(),
            email: form.email.trim(),
            // Left out entirely when blank, so the server generates one. Sending '' would
            // read as "set the password to nothing".
            ...(form.password ? { password: form.password } : {}),
          },
        })
      if (r.temporaryPassword) {
        // Held on screen rather than toasted away: it is shown once and the operator has
        // to pass it on. A toast that vanishes after four seconds loses it.
        setTempPw({ email: r.email, password: r.temporaryPassword })
      } else {
        // Either the account was promoted, or the admin set the password themselves —
        // in both cases there is nothing they do not already know, so no reveal screen.
        toast(
          r.promoted ? 'Existing account promoted to teacher'
            : r.created ? 'Teacher added with the password you set'
              : 'Already a teacher', 'ok')
        setAddOpen(false)
      }
      setForm({ name: '', email: '', password: '' })
      reload()
    } catch (e: any) { toast(e?.message || 'Could not add teacher', 'err') }
    finally { setBusy(false) }
  }

  function closeAdd() { setAddOpen(false); setTempPw(null); setForm({ name: '', email: '', password: '' }) }

  return (
    <>
      <PageHero
        eyebrow="People"
        title="Teachers"
        subtitle="Everyone who can be booked for a 1:1 lesson. The role carries full content access, so keep this list to people you employ."
        actions={canHire ? (
          <button className="btn btn-primary sm" onClick={() => setAddOpen(true)}>
            <Plus size={14} /> Add teacher
          </button>
        ) : undefined}
      />

      <div className="list-toolbar">
        <div className="search">
          <Search size={16} />
          <input className="input" placeholder="Search by name or email…" value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(1) }} aria-label="Search teachers" />
        </div>
      </div>

      <div className="people-list">
        {loading && !data ? (
          <div style={{ padding: 10 }}>{Array.from({ length: 5 }).map((_, i) => <Skel key={i} h={52} r={12} style={{ marginBottom: 8 }} />)}</div>
        ) : error ? (
          <ErrorState message={error} onRetry={reload} />
        ) : !rows.length ? (
          <EmptyState icon={GraduationCap} title="No teachers yet"
            message={canHire
              ? 'Add the people you employ to teach. They can then be paired with students and booked for lessons.'
              : 'No teaching staff have been added yet.'} />
        ) : rows.map((u) => (
          <PersonRow
            key={u.id}
            href={`/people/students/${u.id}`}
            seed={u.id}
            name={u.name}
            sub={u.email || '—'}
            when={timeAgo(u.createdAt)}
            right={
              <span className="row gap-8">
                {/* An admin who also teaches is worth flagging: they appear in the
                    booking picker alongside real staff, which is easy to forget. */}
                {u.adminRole ? <Badge tone="purple" dot={false}>also {String(u.adminRole).replace('_', ' ')}</Badge> : null}
                <Badge tone={u.isActive ? 'emerald' : 'red'}>{u.isActive ? 'active' : 'deactivated'}</Badge>
              </span>
            }
          />
        ))}
      </div>

      {data && <Pager page={data.page} totalPages={data.totalPages} total={data.total} onPage={setPage} />}

      <Modal open={addOpen} onClose={closeAdd} title={tempPw ? 'Teacher added' : 'Add a teacher'} width={460}
        footer={tempPw
          ? <button className="btn btn-primary" onClick={closeAdd}>Done</button>
          : <>
              <button className="btn btn-ghost" onClick={closeAdd} disabled={busy}>Cancel</button>
              <button className="btn btn-primary" onClick={addTeacher} disabled={busy}>Add teacher</button>
            </>}>
        {tempPw ? (
          <div className="col" style={{ gap: 12 }}>
            <div style={{ fontSize: 13, lineHeight: 1.6 }}>
              <b>{tempPw.email}</b> can now sign in and be booked for lessons.
            </div>
            <div className="col" style={{ gap: 6 }}>
              <label>Temporary password</label>
              <div className="row gap-8">
                <code style={{
                  flex: 1, fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 14,
                  background: 'var(--bg, #F6F7F9)', border: '1px solid var(--hair)',
                  borderRadius: 8, padding: '9px 11px',
                }}>{tempPw.password}</code>
                <button className="btn btn-soft sm" onClick={() => {
                  navigator.clipboard?.writeText(tempPw.password); toast('Copied', 'ok')
                }}><Copy size={13} /> Copy</button>
              </div>
            </div>
            <div style={{
              fontSize: 12, lineHeight: 1.55, color: '#8A5A00',
              background: S.goldSoft, border: `1px solid ${S.gold}`, borderRadius: 7, padding: '9px 11px',
            }}>
              Shown once — it is stored only as a hash and cannot be read back. Pass it on
              now, and ask them to change it after signing in.
            </div>
            <div style={{ fontSize: 12.5, color: S.muted, lineHeight: 1.55 }}>
              Next: pair them with students under <b>Schedule Call → Students &amp; subjects</b>,
              then their lessons can be booked.
            </div>
          </div>
        ) : (
          <div className="col" style={{ gap: 12 }}>
            <div className="col" style={{ gap: 4 }}>
              <label>Full name</label>
              <input className="input" value={form.name} placeholder="Swati Sharma"
                onChange={(e) => setForm({ ...form, name: e.target.value })} />
              <span style={{ fontSize: 11.5, color: S.faint }}>This is what students see on their timetable.</span>
            </div>
            <div className="col" style={{ gap: 4 }}>
              <label>Email</label>
              <input className="input" type="email" value={form.email} placeholder="swati@ailernova.com"
                onChange={(e) => setForm({ ...form, email: e.target.value })} />
              <span style={{ fontSize: 11.5, color: S.faint }}>
                If this address already has an account, that one is promoted — never a second account for the same person.
              </span>
            </div>
            <div className="col" style={{ gap: 4 }}>
              <label>Password <span className="faint" style={{ fontWeight: 600 }}>— optional</span></label>
              <input className="input" type="text" value={form.password} placeholder="Leave empty to generate one"
                autoComplete="new-password"
                onChange={(e) => setForm({ ...form, password: e.target.value })} />
              {/* type="text", not "password": the admin is setting someone else's
                  password and has to read it back to them. Hiding it behind dots
                  invites a typo nobody can see, for a secret that is about to be
                  spoken aloud anyway. */}
              <span style={{ fontSize: 11.5, color: form.password && form.password.length < 8 ? S.red : S.faint }}>
                {form.password && form.password.length < 8
                  ? 'At least 8 characters.'
                  : 'Set one you can tell them now, or leave it blank and we will generate one.'}
              </span>
            </div>
            <div style={{
              fontSize: 12, lineHeight: 1.55, color: S.muted,
              background: 'var(--bg, #F6F7F9)', border: '1px solid var(--hair)', borderRadius: 7, padding: '9px 11px',
            }}>
              <b style={{ color: S.ink }}>A teacher account also gets full content access</b>, as staff —
              every paid lesson, without a subscription. Add only people you employ.
            </div>
          </div>
        )}
      </Modal>
    </>
  )
}
