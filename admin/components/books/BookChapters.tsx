'use client'

/**
 * The chapter + sub-section review pieces of an uploaded book (notes, resources, practice,
 * quiz): generate, read, correct, publish. Used by the Books page and by Student Content,
 * where a PDF sent to chosen students carries AI study material reviewed in place.
 * Moved here unchanged from app/(portal)/books/page.tsx.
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


export type Kind = 'notes' | 'quiz' | 'practice' | 'resource'

/** What one sub-section is doing right now, during a generation run. */
export type SecState = 'idle' | 'queued' | 'working' | 'done' | 'failed'

export interface ContentRow {
  id: string; kind: Kind; title: string | null
  status: 'draft' | 'published'; source: string; model?: string | null
  units?: number; chars?: number; updated_at?: string
}
/** What GET /books/content/:id returns — the row plus the generated payload. */
export interface FullContent extends ContentRow { chapter_id: string; payload: any }
export interface SubjectOption { id: string; name: string; concepts: number }
export interface ReadStat { content_id: string; readers: number; opens: number; last_at: string | null }
export interface ConceptLink { id: string; name: string; subject: string; similarity: number }
export interface Chapter {
  id: string; position: number; title: string
  page_from: number | null; page_to: number | null; char_count: number | null
  visible: boolean; content: ContentRow[]
}
export interface Book {
  id: string; title: string; class_level: number | null; subject: string | null
  status: 'uploaded' | 'extracting' | 'ready' | 'failed'; error: string | null
  published: boolean; page_count: number | null; original_filename: string | null
  uploaded_by_name: string | null; created_at: string
  chapters: number; content_total: number; content_published: number
  recipients?: number
  content_draft?: number     // generated, waiting for review
  content_missing?: number   // sections a chapter does not have yet (a run that failed)
  generating?: boolean       // a background run is making sections right now
}
export interface Recipient { id: string; name: string | null; email: string | null; grade: string | null; addedAt: string }
export interface StudentRow { id: string; name: string | null; email: string | null; grade: string | null; school?: string | null }

/**
 * The four sub-sections, in the order an admin works through them: read the
 * material, then collect what to keep, then practise, then test.
 *
 * `unit` names what the count counts. It is the real shape of the payload —
 * notes are sections, a resource list is items — so the number on screen can
 * never claim something the content does not contain.
 */
export const SECTIONS: {
  kind: Kind; label: string; icon: typeof NotebookPen; blurb: string
  unit: string; tint: string; tone: string
}[] = [
  { kind: 'notes', label: 'Notes', icon: NotebookPen, blurb: 'Summary, sections and key terms', unit: 'sections', tint: 'var(--indigo)', tone: 'indigo' },
  { kind: 'resource', label: 'Resources', icon: Library, blurb: 'Formulae, diagrams, definitions', unit: 'items', tint: 'var(--emerald)', tone: 'emerald' },
  { kind: 'practice', label: 'Practice Questions', icon: PencilRuler, blurb: 'Written questions with answers', unit: 'questions', tint: 'var(--orange)', tone: 'orange' },
  { kind: 'quiz', label: 'Quiz', icon: ListChecks, blurb: 'Multiple choice, auto-graded', unit: 'questions', tint: 'var(--purple)', tone: 'purple' },
]

export const kChars = (n?: number | null) =>
  n == null ? '' : n >= 1000 ? `${Math.round(n / 1000)}k chars` : `${n} chars`

/* ═══════════════════════════ small pieces ═══════════════════════════ */

/** The pill switch used by all three gates, so they read as one mechanism. */
export function Sw({ on, onChange, disabled, label }: {
  on: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      className={`bk-sw${on ? ' on' : ''}`}
      onClick={(e) => { e.stopPropagation(); onChange(!on) }}
    >
      <i />
    </button>
  )
}

/** "● Live" / "● Not Live" — the dot breathes only when something is actually live. */
export function LiveTag({ on, onText = 'Live', offText = 'Not Live' }: { on: boolean; onText?: string; offText?: string }) {
  return (
    <span className={`bk-live${on ? ' on' : ''}`}>
      <span className="bk-dot" />{on ? onText : offText}
    </span>
  )
}

export function StatusChip({ row, busy }: { row?: ContentRow; busy?: SecState }) {
  if (busy === 'working') return <span className="bk-chip working"><Loader2 size={12} className="bk-spin" /> Generating</span>
  if (busy === 'queued') return <span className="bk-chip"><Clock size={12} /> Queued</span>
  if (busy === 'failed') return <span className="bk-chip failed"><AlertTriangle size={12} /> Failed</span>
  if (!row) return <span className="bk-chip"><Clock size={12} /> Not Generated</span>
  if (row.status === 'published') return <span className="bk-chip live"><CheckCircle2 size={12} /> Live</span>
  return <span className="bk-chip draft"><CircleDashed size={12} /> Draft</span>
}

/** Kebab menu. Closes on outside click and on Escape, like every other menu. */
export function Kebab({ items }: { items: { label: string; icon: typeof Trash2; danger?: boolean; onClick: () => void; disabled?: boolean }[] }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', away); document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc) }
  }, [open])
  if (!items.length) return null
  return (
    <div className="bk-kebab-wrap" ref={ref}>
      <button className="bk-icon-btn" aria-label="More actions" aria-expanded={open}
        onClick={(e) => { e.stopPropagation(); setOpen((o) => !o) }}>
        <MoreVertical size={16} />
      </button>
      {open && (
        <div className="bk-menu" role="menu">
          {items.map((it) => (
            <button key={it.label} role="menuitem" disabled={it.disabled}
              className={it.danger ? 'danger' : ''}
              onClick={(e) => { e.stopPropagation(); setOpen(false); it.onClick() }}>
              <it.icon size={14} /> {it.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}


/* ═══════════════════════════ styles ═══════════════════════════ */

/** Every bk-* class the pieces below use. Rendered once per page that shows them. */
export function BookStyles() {
  return (
    <>
      <style jsx global>{`
        /* ── motion ──────────────────────────────────────────────────────── */
        @keyframes bk-rise   { from { opacity: 0; transform: translateY(12px); } }
        @keyframes bk-expand { from { opacity: 0; transform: translateY(-8px); } }
        @keyframes bk-spin   { to   { transform: rotate(360deg); } }
        @keyframes bk-sweep  { 100% { transform: translateX(260%); } }
        @keyframes bk-breath { 0%,100% { opacity: 1; transform: scale(1); } 50% { opacity: .45; transform: scale(.82); } }
        @keyframes bk-landed { 0% { transform: scale(.985); } 55% { transform: scale(1.012); } 100% { transform: scale(1); } }
        @keyframes bk-menu   { from { opacity: 0; transform: translateY(-5px) scale(.97); } }

        .bk-list { display: flex; flex-direction: column; gap: 14px; }

        /* ── upload ──────────────────────────────────────────────────────── */
        .bk-drop {
          display: flex; align-items: center; gap: 18px;
          border: 1.5px dashed var(--border); border-radius: 15px;
          padding: 18px 22px; cursor: pointer; position: relative; overflow: hidden;
          background: var(--canvas);
          transition: border-color .2s, background .2s, transform .2s cubic-bezier(.22,1,.36,1);
        }
        .bk-drop:hover { border-color: var(--indigo); transform: translateY(-1px); }
        .bk-drop.over  { border-color: var(--indigo); background: rgba(79,109,245,.07); transform: scale(1.005); }
        .bk-drop.busy  { cursor: progress; }
        /* A sweep across the panel while the server parses — the one stretch with
           no progress events to report, and silence there reads as a hang. */
        .bk-drop.busy::after {
          content: ''; position: absolute; inset: 0 auto 0 -42%; width: 42%;
          background: linear-gradient(90deg, transparent, rgba(79,109,245,.14), transparent);
          animation: bk-sweep 1.25s ease-in-out infinite;
        }
        .bk-drop-icon {
          width: 62px; height: 62px; border-radius: 13px; flex: 0 0 auto;
          display: grid; place-items: center;
          background: var(--card); border: 1.5px dashed var(--border);
        }
        .bk-bar { position: absolute; left: 0; right: 0; bottom: 0; height: 3px; background: var(--border); }
        .bk-bar > i { display: block; height: 100%; background: var(--indigo); transition: width .22s; }

        /* ── book card ───────────────────────────────────────────────────── */
        .bk-book {
          border: 1px solid var(--border); border-radius: 16px; background: var(--card);
          animation: bk-rise .34s cubic-bezier(.22,1,.36,1) both; overflow: hidden;
        }
        .bk-book-head { display: flex; align-items: center; gap: 14px; padding: 16px 18px; flex-wrap: wrap; }
        .bk-share { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 10px 18px; border-top: 1px solid var(--hair); background: #F8FAFF; font-size: 13px; color: #1E3A8A; }
        .bk-book-ic {
          width: 44px; height: 44px; border-radius: 12px; flex: 0 0 auto; display: grid; place-items: center;
          background: rgba(79,109,245,.12); color: #4F6DF5;
        }
        .bk-title-row { display: flex; align-items: center; gap: 9px; flex-wrap: wrap; }
        .bk-book-title { font-size: 16px; font-weight: 700; letter-spacing: -.01em; }
        .bk-meta { font-size: 12.5px; color: var(--muted); margin-top: 3px; }

        /* the book-level gate, given its own tinted field so it reads as the master */
        .bk-gate {
          display: flex; align-items: center; gap: 10px; padding: 8px 14px; border-radius: 11px;
          border: 1px solid var(--border); background: var(--canvas);
          transition: background .25s, border-color .25s;
        }
        .bk-gate.on { border-color: rgba(18,160,106,.45); background: rgba(18,160,106,.08); }

        /* ── chapters ────────────────────────────────────────────────────── */
        .bk-chapters { border-top: 1px solid var(--hair); display: flex; flex-direction: column; }
        .bk-chapter { border-bottom: 1px solid var(--hair); }
        .bk-chapter:last-child { border-bottom: 0; }
        .bk-ch-head {
          display: flex; align-items: center; gap: 12px; padding: 14px 18px; cursor: pointer;
          flex-wrap: wrap; transition: background .18s;
        }
        .bk-ch-head:hover { background: var(--canvas); }
        .bk-chev { transition: transform .24s cubic-bezier(.22,1,.36,1); flex: 0 0 auto; color: var(--muted); }
        .bk-chev.open { transform: rotate(90deg); }
        .bk-ch-title { font-size: 14.5px; font-weight: 650; }
        .bk-ch-body { animation: bk-expand .26s cubic-bezier(.22,1,.36,1) both; padding: 0 18px 16px; }

        /* ── concept links ───────────────────────────────────────────────── */
        .bk-concepts {
          display: flex; align-items: center; gap: 7px; flex-wrap: wrap;
          padding: 10px 12px; margin-top: 10px; border-radius: 11px;
          background: var(--canvas); border: 1px solid var(--border);
        }
        .bk-con-label {
          display: inline-flex; align-items: center; gap: 5px;
          font-size: 11px; font-weight: 800; letter-spacing: .05em;
          text-transform: uppercase; color: var(--muted);
        }
        .bk-con-chip {
          display: inline-flex; align-items: center; gap: 5px;
          padding: 3px 9px; border-radius: 99px; font-size: 11.5px; font-weight: 650;
          background: rgba(79,109,245,.1); color: var(--accent-ink);
          border: 1px solid rgba(79,109,245,.28);
        }
        .bk-con-chip i { font-style: normal; opacity: .62; font-size: 10px; font-variant-numeric: tabular-nums; }

        .bk-readers { display: inline-flex; align-items: center; gap: 4px; }
        .bk-readers.has { color: #0E8A5B; font-weight: 650; }

        /* ── split preview ───────────────────────────────────────────────── */
        .bk-split-preview {
          margin-top: 12px; padding: 12px 14px; border-radius: 11px;
          background: var(--canvas); border: 1px solid var(--border);
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          font-size: 11.5px; line-height: 1.65; white-space: pre-wrap; word-break: break-word;
          max-height: 220px; overflow-y: auto;
        }
        .bk-split-preview .before { color: var(--muted); }
        .bk-split-preview .after  { color: var(--ink); }
        .bk-split-preview .cut {
          display: inline-block; margin: 0 2px; padding: 1px 7px; border-radius: 5px;
          background: #DC2626; color: #fff; font-weight: 800; font-size: 10px;
          font-family: var(--font-sans, system-ui); letter-spacing: .05em;
        }

        /* ── section rows ────────────────────────────────────────────────── */
        .bk-sec {
          display: flex; align-items: center; gap: 13px;
          padding: 12px 14px; border: 1px solid var(--border); border-radius: 13px;
          background: var(--card); margin-top: 9px;
          animation: bk-rise .3s cubic-bezier(.22,1,.36,1) both;
          transition: border-color .2s, box-shadow .2s, transform .2s cubic-bezier(.22,1,.36,1);
        }
        .bk-sec:hover { border-color: var(--indigo); transform: translateY(-1px); box-shadow: var(--shadow-sm); }
        .bk-sec.working { border-color: var(--indigo); box-shadow: 0 0 0 3px rgba(79,109,245,.14); }
        .bk-sec.queued  { opacity: .55; }
        .bk-sec.done    { animation: bk-landed .5s cubic-bezier(.22,1,.36,1) both; }
        .bk-sec.failed  { border-color: var(--red); background: rgba(220,38,38,.05); }
        .bk-sec-ic { width: 38px; height: 38px; border-radius: 11px; flex: 0 0 auto; display: grid; place-items: center; }
        .bk-sec-name { font-size: 13.5px; font-weight: 650; }
        .bk-sec-blurb { font-size: 11.5px; color: var(--muted); margin-top: 2px; }
        .bk-sec-stat { font-size: 12px; color: var(--muted); white-space: nowrap; }
        .bk-vline { width: 1px; align-self: stretch; background: var(--hair); margin: 0 3px; }

        /* ── chips, switches, dots ───────────────────────────────────────── */
        .bk-chip {
          display: inline-flex; align-items: center; gap: 5px; white-space: nowrap;
          padding: 4px 10px; border-radius: 99px; font-size: 11.5px; font-weight: 600;
          border: 1px solid var(--border); background: var(--canvas); color: var(--muted);
        }
        .bk-chip.live    { border-color: rgba(18,160,106,.4);  background: rgba(18,160,106,.1);  color: #0E8A5B; }
        .bk-chip.draft   { border-color: rgba(217,119,6,.4);   background: rgba(217,119,6,.1);   color: #B45309; }
        .bk-chip.failed  { border-color: rgba(220,38,38,.4);   background: rgba(220,38,38,.1);   color: var(--red); }
        .bk-chip.working { border-color: rgba(79,109,245,.4);  background: rgba(79,109,245,.1);  color: #4F6DF5; }

        .bk-sw {
          width: 42px; height: 24px; border-radius: 99px; border: 0; padding: 3px; flex: 0 0 auto;
          background: var(--border); cursor: pointer; position: relative;
          transition: background .24s cubic-bezier(.22,1,.36,1);
        }
        .bk-sw > i {
          display: block; width: 18px; height: 18px; border-radius: 50%; background: #fff;
          box-shadow: 0 1px 3px rgba(0,0,0,.28);
          transition: transform .24s cubic-bezier(.22,1,.36,1);
        }
        .bk-sw.on { background: #12A06A; }
        .bk-sw.on > i { transform: translateX(18px); }
        .bk-sw:disabled { opacity: .5; cursor: not-allowed; }
        .bk-sw:focus-visible { outline: 2px solid var(--indigo); outline-offset: 2px; }

        .bk-live { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--muted); white-space: nowrap; }
        .bk-live .bk-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--muted); }
        .bk-live.on { color: #0E8A5B; font-weight: 600; }
        .bk-live.on .bk-dot { background: #12A06A; animation: bk-breath 2.1s ease-in-out infinite; }

        /* ── buttons & menus ─────────────────────────────────────────────── */
        .bk-icon-btn {
          width: 32px; height: 32px; border-radius: 9px; display: grid; place-items: center; flex: 0 0 auto;
          border: 1px solid var(--border); background: var(--card); color: var(--muted); cursor: pointer;
          transition: background .18s, color .18s, border-color .18s;
        }
        .bk-icon-btn:hover { background: var(--canvas); color: var(--ink); border-color: var(--indigo); }
        .bk-kebab-wrap { position: relative; flex: 0 0 auto; }
        .bk-menu {
          position: absolute; right: 0; top: calc(100% + 6px); z-index: 30; min-width: 196px;
          background: var(--card); border: 1px solid var(--border); border-radius: 11px;
          box-shadow: var(--shadow-lg); padding: 5px; display: flex; flex-direction: column;
          animation: bk-menu .16s cubic-bezier(.22,1,.36,1) both;
        }
        .bk-menu button {
          display: flex; align-items: center; gap: 9px; padding: 8px 10px; border: 0; border-radius: 8px;
          background: transparent; cursor: pointer; font-size: 13px; text-align: left; color: var(--ink);
        }
        .bk-menu button:hover:not(:disabled) { background: var(--canvas); }
        .bk-menu button.danger { color: var(--red); }
        .bk-menu button:disabled { opacity: .45; cursor: not-allowed; }

        .bk-prog { height: 4px; border-radius: 99px; background: var(--border); overflow: hidden; margin-top: 11px; }
        .bk-prog > i { display: block; height: 100%; background: var(--indigo); border-radius: 99px; transition: width .4s cubic-bezier(.22,1,.36,1); }
        .bk-spin { animation: bk-spin .9s linear infinite; }

        /* ── review window ───────────────────────────────────────────────────
           A port of the in-app admin's content screen (AdminCard: 20px radius,
           1px hair border, 16px padding, soft elevation) so the same generated
           piece reads identically on a phone and in the portal. Sizes and weights
           below are the RN values — Nunito semi=600, bold=700, xbold=800. */
        /* Bleed past the modal body's padding and lay the app's canvas down, so the
           white cards separate from the ground the way they do on the phone —
           on a plain white modal they would simply vanish. */
        .bk-rv {
          display: flex; flex-direction: column; gap: 10px;
          margin: -20px; padding: 20px; background: var(--canvas);
        }

        .bk-rv-card {
          background: var(--card); border: 1px solid var(--hair); border-radius: var(--r-card);
          box-shadow: var(--shadow-sm); padding: 16px;
        }

        /* The summary leads, with the accent rule the app gives it. */
        .bk-rv-sum {
          margin: 0 0 2px; padding: 16px; border-radius: var(--r-card);
          background: var(--card); border: 1px solid var(--hair);
          border-left: 3px solid var(--indigo); box-shadow: var(--shadow-sm);
          font-size: 13.5px; font-weight: 600; line-height: 21px; color: var(--ink);
        }

        .bk-rv-h { font-size: 14px; font-weight: 800; color: var(--ink); margin-bottom: 6px; }
        .bk-rv-titlerow { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
        .bk-rv-body { margin: 6px 0 0; font-size: 13px; font-weight: 600; line-height: 20px; color: var(--sub); }

        /* Bulleted point: the bullet carries the accent, the text stays readable. */
        .bk-rv-pt { display: flex; gap: 8px; margin-top: 7px; }
        .bk-rv-pt > i { font-style: normal; font-weight: 700; font-size: 13px; color: var(--indigo); flex: 0 0 auto; }
        .bk-rv-pt > span { font-size: 13px; font-weight: 600; line-height: 20px; color: var(--sub); min-width: 0; }

        .bk-rv-term { margin-top: 7px; }
        .bk-rv-term > b { display: block; font-size: 12.5px; font-weight: 800; color: var(--indigo); }
        .bk-rv-term > span { font-size: 12.5px; font-weight: 600; line-height: 19px; color: var(--sub); }

        .bk-rv-q { font-size: 13.5px; font-weight: 800; line-height: 20px; color: var(--ink); }
        .bk-rv-meta { margin-top: 3px; font-size: 11px; font-weight: 600; color: var(--faint); }
        .bk-rv-hair { height: 1px; background: var(--hair); margin: 9px 0; }
        .bk-rv-label { font-size: 11.5px; font-weight: 800; letter-spacing: .3px; color: var(--emerald); }
        .bk-rv-expl { margin: 0; font-size: 12px; font-weight: 600; line-height: 18px; color: var(--muted); }

        /* Quiz options are filled rows, and the key is a tinted row — not a
           colour on the words, which is how the app marks it too. */
        .bk-rv-opt {
          display: flex; align-items: center; gap: 8px;
          margin-top: 7px; padding: 10px; border-radius: 11px;
          background: var(--canvas);
          font-size: 12.5px; font-weight: 600; line-height: 18px; color: var(--sub);
        }
        .bk-rv-opt > svg { flex: 0 0 auto; color: var(--emerald); }
        .bk-rv-opt.right { background: var(--emerald-soft); font-weight: 800; color: var(--emerald); }
        .bk-rv-radio {
          width: 15px; height: 15px; border-radius: 99px;
          border: 1.5px solid var(--border); flex: 0 0 auto;
        }

        @media (max-width: 860px) {
          .bk-sec { flex-wrap: wrap; }
          .bk-vline { display: none; }
        }
        @media (prefers-reduced-motion: reduce) {
          .bk-book, .bk-sec, .bk-ch-body, .bk-menu { animation: none !important; }
          .bk-drop.busy::after, .bk-live.on .bk-dot { animation: none; }
          .bk-sec:hover, .bk-drop:hover { transform: none; }
          .bk-prog > i, .bk-sw, .bk-sw > i, .bk-chev { transition: none; }
        }
      `}</style>
    </>
  )
}

/* ═══════════════════════════ a whole book's chapters ═══════════════════════════ */

/**
 * Every chapter of one book with its four sub-sections, each reviewable in place.
 * `poll`: refetch every few seconds (while the server is still generating).
 */
export function BookChapterList({ bookId, editable, onChanged, poll }: {
  bookId: string; editable: boolean; onChanged?: () => void; poll?: boolean
}) {
  const { data: chapters, loading, reload } = useApi<Chapter[]>(`/books/${bookId}/chapters`)
  const { data: reads, reload: reloadReads } = useApi<ReadStat[]>(`/books/${bookId}/reads`)
  const readBy = new Map((reads || []).map((r) => [r.content_id, r]))
  const refresh = () => { reload(); reloadReads(); onChanged?.() }
  useEffect(() => {
    if (!poll) return
    const t = setInterval(() => { reload(); onChanged?.() }, 6000)
    return () => clearInterval(t)
  }, [poll, reload, onChanged])
  return (
    <div className="bk-chapters">
      <BookStyles />
      {loading && !chapters
        ? <div style={{ padding: 16 }}><Skel h={44} /><div style={{ height: 8 }} /><Skel h={44} /></div>
        : !chapters?.length
          ? <div style={{ padding: 16 }} className="faint">No chapters were detected in this PDF.</div>
          : chapters.map((c, i) => (
            <ChapterBlock key={c.id} chapter={c} index={i} editable={editable}
              defaultOpen={i === 0} onChanged={refresh} readBy={readBy} />
          ))}
    </div>
  )
}

/* ═══════════════════════════ chapter ═══════════════════════════ */

/**
 * What this chapter was matched to, and a way to redo it.
 *
 * Visible on purpose. These links decide which chapters a student sees first and
 * what the app tells them they should practise, so a wrong one has to be
 * findable and correctable rather than an unexplained reordering.
 *
 * Similarity is shown because it is the whole story: anything under ~0.58 is
 * rejected as noise, and a set clustered just above it means the catalog has
 * nothing that really covers this chapter.
 */
export function ConceptStrip({ chapterId, editable, loadKey }: {
  chapterId: string; editable: boolean; loadKey: number
}) {
  const toast = useToast()
  const [links, setLinks] = useState<ConceptLink[] | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let alive = true
    api<ConceptLink[]>(`/books/chapter/${chapterId}/concepts`)
      .then((d) => { if (alive) setLinks(d) })
      .catch(() => { if (alive) setLinks([]) })
    return () => { alive = false }
  }, [chapterId, loadKey])

  const relink = async () => {
    setBusy(true)
    try {
      const out = await api<{ linked?: number }>(`/books/chapter/${chapterId}/concepts/relink`, { method: 'POST' })
      const fresh = await api<ConceptLink[]>(`/books/chapter/${chapterId}/concepts`)
      setLinks(fresh)
      toast(out?.linked ? `Matched ${out.linked} concept${out.linked === 1 ? '' : 's'}` : 'No concept matched closely enough', out?.linked ? 'ok' : 'err')
    } catch (e) { toast(e instanceof ApiError ? e.message : 'Could not re-match', 'err') } finally { setBusy(false) }
  }

  if (links === null) return <div className="bk-concepts"><Skel h={22} w={190} /></div>

  return (
    <div className="bk-concepts">
      <span className="bk-con-label">
        <Tags size={13} /> Teaches
      </span>
      {links.length ? links.map((c) => (
        <span key={c.id} className="bk-con-chip" title={`${c.subject} · similarity ${c.similarity.toFixed(3)}`}>
          {c.name}
          <i>{c.similarity.toFixed(2)}</i>
        </span>
      )) : (
        <span className="faint" style={{ fontSize: 11.5 }}>
          No concept matched closely enough — students get no “practise this” hint for this chapter.
        </span>
      )}
      {editable && (
        <button className="btn-ghost sm" onClick={relink} disabled={busy} style={{ marginLeft: 'auto' }}>
          {busy ? <Loader2 size={13} className="bk-spin" /> : <RefreshCw size={13} />} Re-match
        </button>
      )}
    </div>
  )
}

/**
 * Cut a chapter in two.
 *
 * The text is shown because only a person can see where the next real chapter
 * actually begins — detection already failed at exactly that job. The offset is
 * a character position into the extracted text, and the preview around the cut
 * is what makes it checkable before committing.
 */
export function SplitDialog({ chapter, open, onClose, onDone }: {
  chapter: Chapter; open: boolean; onClose: () => void; onDone: () => void
}) {
  const toast = useToast()
  const [text, setText] = useState<{ text: string; length: number; truncated: boolean } | null>(null)
  const [offset, setOffset] = useState(0)
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) { setText(null); return }
    let alive = true
    api<{ text: string; length: number; truncated: boolean }>(`/books/chapter/${chapter.id}/text`)
      .then((d) => { if (alive) { setText(d); setOffset(Math.floor(d.length / 2)); setTitle(`${chapter.title} (part 2)`) } })
      .catch(() => { if (alive) toast('Could not load the chapter text', 'err') })
    return () => { alive = false }
  }, [open, chapter.id, chapter.title, toast])

  const run = async () => {
    setBusy(true)
    try {
      await api(`/books/chapter/${chapter.id}`, { method: 'PATCH', body: { op: 'split', offset, title } })
      toast('Chapter split — concepts are being re-matched', 'ok')
      onDone(); onClose()
    } catch (e) { toast(e instanceof ApiError ? e.message : 'Could not split', 'err') } finally { setBusy(false) }
  }

  const around = text ? text.text.slice(Math.max(0, offset - 220), offset + 220) : ''
  const cutAt = text ? Math.min(220, offset) : 0

  return (
    <Modal open={open} onClose={onClose} width={720} title={`Split “${chapter.title}”`}
      footer={
        <>
          <span className="faint" style={{ marginRight: 'auto', fontSize: 12 }}>
            {text ? `${offset.toLocaleString()} / ${text.length.toLocaleString()} characters` : ''}
          </span>
          <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" onClick={run} disabled={busy || !text}>
            {busy ? <Loader2 size={15} className="bk-spin" /> : <Scissors size={15} />} Split here
          </button>
        </>
      }>
      {!text ? <><Skel h={16} /><Skel h={120} style={{ marginTop: 10 }} /></> : (
        <>
          <div className="faint" style={{ fontSize: 12.5, marginBottom: 10 }}>
            Drag to where the next chapter starts. Everything after the cut becomes a new chapter;
            existing generated content stays with the first half.
            {text.truncated && ' (Showing the first 20,000 characters.)'}
          </div>

          <input type="range" min={200} max={Math.max(400, text.length - 200)} value={offset}
            onChange={(e) => setOffset(parseInt(e.target.value, 10))}
            style={{ width: '100%' }} aria-label="Split position" />

          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)}
            placeholder="Title for the second half" style={{ width: '100%', marginTop: 10 }} />

          <div className="bk-split-preview">
            <span className="before">{around.slice(0, cutAt)}</span>
            <span className="cut">✂ SPLIT HERE</span>
            <span className="after">{around.slice(cutAt)}</span>
          </div>
        </>
      )}
    </Modal>
  )
}

export function ChapterBlock({ chapter, index, editable, defaultOpen, onChanged, readBy }: {
  chapter: Chapter; index: number; editable: boolean; defaultOpen: boolean
  onChanged: () => void; readBy: Map<string, ReadStat>
}) {
  const toast = useToast()
  const [open, setOpen] = useState(defaultOpen)
  const [busy, setBusy] = useState(false)
  // Per-section live state. A whole-chapter run touches four sub-sections one at a
  // time, so a single "which kind is busy" flag cannot say what the others are
  // doing — the admin needs to see the queue, not just the current call.
  const [state, setState] = useState<Partial<Record<Kind, SecState>>>({})
  const [errs, setErrs] = useState<Partial<Record<Kind, string>>>({})
  const [running, setRunning] = useState(false)
  const [preview, setPreview] = useState<ContentRow | null>(null)
  const [splitting, setSplitting] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [newTitle, setNewTitle] = useState(chapter.title)

  // rename / merge — the two repairs that need no extra screen
  const chapterOp = async (body: any, okMsg: string) => {
    setBusy(true)
    try {
      await api(`/books/chapter/${chapter.id}`, { method: 'PATCH', body })
      toast(okMsg, 'ok'); setRenaming(false); onChanged()
    } catch (e) { toast(e instanceof ApiError ? e.message : 'Could not update the chapter', 'err') } finally { setBusy(false) }
  }

  const byKind = (k: Kind) => chapter.content.find((c) => c.kind === k)
  const mark = (kind: Kind, s: SecState) => setState((p) => ({ ...p, [kind]: s }))

  const filled = SECTIONS.filter((s) => byKind(s.kind)).length
  const settled = SECTIONS.filter((s) => byKind(s.kind) || state[s.kind] === 'done').length

  // One sub-section. Shared by the single-tile click and the whole-chapter run, so
  // both paths report progress and store into the same place.
  const runOne = async (kind: Kind) => {
    mark(kind, 'working')
    setErrs((p) => ({ ...p, [kind]: undefined }))
    try {
      await api(`/books/chapter/${chapter.id}/generate`, { method: 'POST', body: { kind } })
      mark(kind, 'done')
      return true
    } catch (e) {
      mark(kind, 'failed')
      setErrs((p) => ({ ...p, [kind]: e instanceof ApiError ? e.message : 'Generation failed' }))
      return false
    }
  }

  const generateOne = async (kind: Kind) => {
    setRunning(true)
    const ok = await runOne(kind)
    toast(ok ? 'Generated — review it before publishing.' : (errs[kind] || 'Generation failed'), ok ? 'ok' : 'err')
    setRunning(false); onChanged()
  }

  // Generate every sub-section this chapter is missing, one after another.
  // Sequential on purpose: four parallel calls on a 15-chapter book is a burst of
  // model spend and a rate-limit risk, and the admin cannot read four spinners at
  // once anyway. A failure marks its own row and the run continues — one bad
  // section should not cost the other three.
  const generateAll = async (regenerate = false) => {
    const todo = regenerate
      ? SECTIONS.map((s) => s.kind)
      : SECTIONS.map((s) => s.kind).filter((k) => !byKind(k))
    if (!todo.length) return
    if (regenerate && !window.confirm('Regenerate every section of this chapter? Existing content is overwritten, including anything already reviewed.')) return

    setRunning(true)
    setState(Object.fromEntries(todo.map((k) => [k, 'queued'])) as Partial<Record<Kind, SecState>>)
    let made = 0
    for (const kind of todo) { if (await runOne(kind)) made += 1 }
    setRunning(false)

    const failed = todo.length - made
    toast(
      failed ? `${made} of ${todo.length} generated — ${failed} failed. Check the red rows.`
        : `All ${made} sections generated — review each before publishing.`,
      failed ? 'err' : 'ok',
    )
    onChanged()
  }

  const setVisible = async (visible: boolean) => {
    setBusy(true)
    try {
      await api(`/books/chapter/${chapter.id}/visible`, { method: 'POST', body: { visible } })
      toast(visible ? 'Chapter is visible to students' : 'Chapter hidden from students', 'ok')
      onChanged()
    } catch (e) { toast(e instanceof ApiError ? e.message : 'Could not update', 'err') } finally { setBusy(false) }
  }

  const pages = chapter.page_from && chapter.page_to ? `pages ${chapter.page_from}–${chapter.page_to}` : ''
  const chars = chapter.char_count ? kChars(chapter.char_count) : ''

  return (
    <div className="bk-chapter">
      <div className="bk-ch-head" onClick={() => setOpen((o) => !o)} role="button" tabIndex={0}
        aria-expanded={open}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen((o) => !o) } }}>
        <ChevronRight size={17} className={`bk-chev${open ? ' open' : ''}`} />

        <div style={{ minWidth: 0, flex: '1 1 220px' }} onClick={(e) => renaming && e.stopPropagation()}>
          {renaming ? (
            <div className="row gap-8" style={{ alignItems: 'center' }}>
              <input className="input" value={newTitle} autoFocus
                onChange={(e) => setNewTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') chapterOp({ op: 'rename', title: newTitle }, 'Chapter renamed')
                  if (e.key === 'Escape') { setRenaming(false); setNewTitle(chapter.title) }
                }}
                style={{ flex: '1 1 200px' }} />
              <button className="btn btn-primary sm" disabled={busy}
                onClick={() => chapterOp({ op: 'rename', title: newTitle }, 'Chapter renamed')}>
                <Check size={14} />
              </button>
              <button className="btn btn-ghost sm" onClick={() => { setRenaming(false); setNewTitle(chapter.title) }}>
                Cancel
              </button>
            </div>
          ) : (
            <>
              <span className="bk-ch-title">{chapter.position}. {chapter.title}</span>
              <span className="faint" style={{ fontSize: 12, marginLeft: 9 }}>
                {[pages, chars].filter(Boolean).join(' · ')}
              </span>
              {/* Generation only ever reads the first 30,000 characters
                  (bookGenerate MAX_CHARS), so a chapter far past that is mostly
                  invisible to the model. Saying so is how an admin knows to split it. */}
              {(chapter.char_count || 0) > 36000 && (
                <span className="bk-chip draft" style={{ marginLeft: 8 }}>
                  <AlertTriangle size={11} /> only first 30k used
                </span>
              )}
            </>
          )}
        </div>

        <div className="row gap-8" style={{ alignItems: 'center' }} onClick={(e) => e.stopPropagation()}>
          <Sw on={chapter.visible} disabled={!editable || busy} onChange={setVisible}
            label={`Chapter ${chapter.position} visible to students`} />
          <span style={{ fontSize: 12.5, fontWeight: 600 }}>
            {chapter.visible ? 'Chapter Visible' : 'Chapter Hidden'}
          </span>
          <LiveTag on={chapter.visible} offText="" />
        </div>

        {editable && (
          <div onClick={(e) => e.stopPropagation()}>
            <button className="btn btn-ghost sm" disabled={running} onClick={() => generateAll(filled === SECTIONS.length)}>
              {running
                ? <><Loader2 size={14} className="bk-spin" /> Generating {settled}/{SECTIONS.length}…</>
                : filled === SECTIONS.length
                  ? <><RefreshCw size={14} /> Regenerate All Content</>
                  : <><Sparkles size={14} /> Generate All</>}
            </button>
          </div>
        )}

        <div onClick={(e) => e.stopPropagation()}>
          <Kebab items={editable ? [
            { label: 'Rename chapter', icon: Pencil, onClick: () => { setNewTitle(chapter.title); setRenaming(true) }, disabled: busy },
            { label: 'Split into two…', icon: Scissors, onClick: () => setSplitting(true), disabled: busy },
            { label: 'Merge into previous', icon: Merge, onClick: () => chapterOp({ op: 'merge-up' }, 'Merged into the chapter above'), disabled: busy || index === 0 },
            { label: 'Regenerate all content', icon: RefreshCw, onClick: () => generateAll(true), disabled: running || !filled },
            { label: chapter.visible ? 'Hide from students' : 'Show to students', icon: chapter.visible ? EyeOff : Eye, onClick: () => setVisible(!chapter.visible), disabled: busy },
          ] : []} />
        </div>
      </div>

      {running && (
        <div style={{ padding: '0 18px' }}>
          <div className="bk-prog" role="progressbar" aria-valuemin={0} aria-valuemax={SECTIONS.length} aria-valuenow={settled}>
            <i style={{ width: `${(settled / SECTIONS.length) * 100}%` }} />
          </div>
        </div>
      )}

      {open && (
        <div className="bk-ch-body">
          <ConceptStrip chapterId={chapter.id} editable={editable} loadKey={index} />
          {SECTIONS.map((meta, i) => (
            <SectionRow
              key={meta.kind}
              meta={meta}
              row={byKind(meta.kind)}
              state={state[meta.kind] || 'idle'}
              err={errs[meta.kind]}
              index={i}
              editable={editable}
              chapterVisible={chapter.visible}
              onGenerate={() => generateOne(meta.kind)}
              onPreview={(r) => setPreview(r)}
              onChanged={onChanged}
              read={byKind(meta.kind) ? readBy.get(byKind(meta.kind)!.id) : undefined}
            />
          ))}
        </div>
      )}

      <ContentPreview row={preview} open={!!preview} onClose={() => setPreview(null)}
        editable={editable} onChanged={onChanged} />
      <SplitDialog chapter={chapter} open={splitting} onClose={() => setSplitting(false)} onDone={onChanged} />
    </div>
  )
}

/* ═══════════════════════════ one sub-section ═══════════════════════════ */

export function SectionRow({ meta, row, state, err, index, editable, chapterVisible, onGenerate, onPreview, onChanged, read }: {
  meta: typeof SECTIONS[number]
  row?: ContentRow
  state: SecState
  err?: string
  index: number
  editable: boolean
  chapterVisible: boolean
  onGenerate: () => void
  onPreview: (r: ContentRow) => void
  onChanged: () => void
  read?: ReadStat
}) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const Icon = meta.icon
  const live = row?.status === 'published'

  const setStatus = async (published: boolean) => {
    if (!row) return
    setBusy(true)
    try {
      await api(`/books/content/${row.id}/status`, { method: 'POST', body: { status: published ? 'published' : 'draft' } })
      toast(published ? 'Visible to students' : 'Moved back to draft', 'ok')
      onChanged()
    } catch (e) { toast(e instanceof ApiError ? e.message : 'Could not update', 'err') } finally { setBusy(false) }
  }

  const stat = row
    ? [row.units ? `${row.units} ${meta.unit}` : null, kChars(row.chars)].filter(Boolean).join(' · ')
    : '0 chars'

  return (
    <div className={`bk-sec${state === 'idle' ? '' : ' ' + state}`} style={{ animationDelay: `${index * 45}ms` }}>
      <span className="bk-sec-ic" style={{ background: `var(--${meta.tone}-soft)`, color: meta.tint }}>
        {state === 'working' ? <Loader2 size={17} className="bk-spin" /> : <Icon size={17} />}
      </span>

      <div style={{ minWidth: 0, flex: '1 1 180px' }}>
        <div className="bk-sec-name">{meta.label}</div>
        <div className="bk-sec-blurb">
          {state === 'failed' ? (err || 'Failed — try again')
            : state === 'queued' ? 'Waiting its turn'
            : state === 'working' ? 'Writing this section…'
            : row ? 'Click Preview to review it'
            : meta.blurb}
        </div>
      </div>

      <StatusChip row={row} busy={state === 'idle' ? undefined : state} />
      <span className="bk-sec-stat">· {stat}</span>

      {/* Readers. Only meaningful once something is live — before that, "0 readers"
          would read as a failure when it only means nobody could see it yet. */}
      {row && live && (
        <span className={'bk-sec-stat bk-readers' + (read && read.readers ? ' has' : '')}
          title={read && read.last_at ? `Last opened ${timeAgo(read.last_at)}` : 'Nobody has opened this yet'}>
          <BarChart3 size={12} />
          {read && read.readers
            ? `${read.readers} reader${read.readers === 1 ? '' : 's'}`
            : 'no readers yet'}
        </span>
      )}

      <span className="bk-vline" />

      {/* The section's own gate. Disabled until there is something to release, and
          marked when the chapter above it is closed — a section switched on inside
          a hidden chapter still reaches nobody, and the UI should not imply it does. */}
      <span style={{ color: 'var(--muted)', display: 'grid', placeItems: 'center', flex: '0 0 auto' }}>
        {live ? <Eye size={16} /> : <EyeOff size={16} />}
      </span>
      <Sw on={live} disabled={!editable || !row || busy} onChange={setStatus}
        label={`${meta.label} visible to students`} />
      <span style={{ fontSize: 12.5, fontWeight: 600, whiteSpace: 'nowrap' }}>Visible to Students</span>
      <LiveTag on={live && chapterVisible} />

      {row ? (
        <button className="btn btn-ghost sm" onClick={() => onPreview(row)}>
          <Eye size={14} /> Preview <ChevronRight size={13} />
        </button>
      ) : (
        <button className="btn btn-primary sm" disabled={!editable || state === 'working' || state === 'queued'} onClick={onGenerate}>
          <Zap size={14} /> Generate <ChevronRight size={13} />
        </button>
      )}

      <Kebab items={editable && row ? [
        { label: 'Preview content', icon: Eye, onClick: () => onPreview(row) },
        { label: 'Regenerate this section', icon: RefreshCw, onClick: onGenerate, disabled: state === 'working' },
        { label: live ? 'Hide from students' : 'Show to students', icon: live ? EyeOff : Eye, onClick: () => setStatus(!live), disabled: busy },
      ] : []} />
    </div>
  )
}

/* ═══════════════════════════ review window ═══════════════════════════ */

/**
 * What the model actually wrote, before any student sees it.
 *
 * Publishing lives in here as well as on the row, because a one-click publish
 * with nothing read is how wrong content reaches a class. Generated material is
 * occasionally wrong — an OCR'd page makes a confident, wrong quiz answer — and
 * once it is in front of students it is the platform's content, not the model's.
 */
export function ContentPreview({ row, open, onClose, editable, onChanged }: {
  row: ContentRow | null; open: boolean; onClose: () => void; editable: boolean; onChanged: () => void
}) {
  const toast = useToast()
  const [data, setData] = useState<FullContent | null>(null)
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')

  useEffect(() => { setEditing(false); setDraft('') }, [open, row])

  // Save a hand-corrected version. The server re-validates the shape and forces
  // the row back to draft — a correction is a change students should not receive
  // until someone has re-read it.
  const save = async () => {
    if (!row) return
    let parsed: any
    try { parsed = JSON.parse(draft) }
    catch { toast('That is not valid JSON — check for a missing comma or quote.', 'err'); return }
    setSaving(true)
    try {
      await api(`/books/content/${row.id}`, { method: 'PATCH', body: { payload: parsed } })
      const fresh = await api<FullContent>(`/books/content/${row.id}`)
      setData(fresh); setEditing(false)
      toast('Saved as draft — publish it when you are happy', 'ok')
      onChanged()
    } catch (e) { toast(e instanceof ApiError ? e.message : 'Could not save', 'err') } finally { setSaving(false) }
  }

  useEffect(() => {
    if (!open || !row) { setData(null); setErr(null); return }
    let alive = true
    setLoading(true); setErr(null)
    api<FullContent>(`/books/content/${row.id}`)
      .then((d) => { if (alive) setData(d) })
      .catch((e) => { if (alive) setErr(e instanceof ApiError ? e.message : 'Could not load this content') })
      .finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [open, row])

  const setStatus = async (status: 'draft' | 'published') => {
    if (!row) return
    setSaving(true)
    try {
      await api(`/books/content/${row.id}/status`, { method: 'POST', body: { status } })
      toast(status === 'published' ? 'Published — students can see this now' : 'Moved back to draft', 'ok')
      onChanged(); onClose()
    } catch (e) { toast(e instanceof ApiError ? e.message : 'Could not update', 'err') } finally { setSaving(false) }
  }

  const meta = SECTIONS.find((s) => s.kind === row?.kind)
  const live = row?.status === 'published'

  return (
    <Modal
      open={open} onClose={onClose} width={740}
      title={meta ? `${meta.label} — review before publishing` : 'Review'}
      footer={
        <>
          <span className="faint" style={{ marginRight: 'auto', fontSize: 12 }}>
            {live ? 'Live for students' : 'Draft — not visible to students'}
            {data?.model ? ` · ${data.model}` : ''}
          </span>
          {editing ? (
            <>
              <button className="btn btn-ghost" onClick={() => setEditing(false)} disabled={saving}>Cancel</button>
              <button className="btn btn-primary" onClick={save} disabled={saving}>
                {saving ? <Loader2 size={15} className="bk-spin" /> : <Check size={15} />} Save correction
              </button>
            </>
          ) : (
            <>
              <button className="btn btn-ghost" onClick={onClose}>Close</button>
              {editable && data && (
                <button className="btn btn-ghost" onClick={() => { setDraft(JSON.stringify(data.payload, null, 2)); setEditing(true) }}>
                  <Pencil size={15} /> Edit
                </button>
              )}
              {editable && (live
                ? <button className="btn" onClick={() => setStatus('draft')} disabled={saving}><EyeOff size={15} /> Unpublish</button>
                : <button className="btn btn-primary" onClick={() => setStatus('published')} disabled={saving || loading || !!err}><Eye size={15} /> Publish to students</button>
              )}
            </>
          )}
        </>
      }
    >
      {loading && <><Skel h={18} /><Skel h={14} style={{ marginTop: 10 }} /><Skel h={14} style={{ marginTop: 6 }} /></>}
      {err && <ErrorState message={err} />}
      {data && !loading && !err && (editing ? (
        <>
          <div className="faint" style={{ fontSize: 12, marginBottom: 8 }}>
            Correct the content below. The shape is checked on save, and the piece returns to draft so
            nobody receives the change before it is re-read.
            {data.source === 'manual' && ' This piece has already been edited by hand.'}
          </div>
          <textarea
            className="input" value={draft} onChange={(e) => setDraft(e.target.value)}
            spellCheck={false}
            style={{ width: '100%', minHeight: 360, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12.5, lineHeight: 1.55 }}
          />
        </>
      ) : <PayloadView kind={data.kind} payload={data.payload} />)}
    </Modal>
  )
}

/**
 * Renders each kind in the shape the student app will show it — deliberately a
 * port of the in-app admin's `Payload` (src/screens/admin/books/BookContentScreen.js),
 * card for card and tone for tone, so a reviewer sees the same thing on a laptop
 * as on a phone. Colour comes from the shared tokens, never from literals, so the
 * preview follows dark mode like the rest of the portal.
 */
export function PayloadView({ kind, payload }: { kind: Kind; payload: any }) {
  if (!payload) return <span className="faint">This section is empty.</span>

  if (kind === 'notes') return (
    <div className="bk-rv">
      {payload.summary && <p className="bk-rv-sum">{payload.summary}</p>}

      {(payload.sections || []).map((s: any, i: number) => (
        <div key={i} className="bk-rv-card">
          <div className="bk-rv-h">{s.heading}</div>
          {(s.points || []).map((pt: string, j: number) => (
            <div key={j} className="bk-rv-pt"><i>•</i><span>{pt}</span></div>
          ))}
        </div>
      ))}

      {!!(payload.keyTerms || []).length && (
        <div className="bk-rv-card">
          <div className="bk-rv-h">Key terms</div>
          {payload.keyTerms.map((t: any, i: number) => (
            <div key={i} className="bk-rv-term">
              <b>{t.term}</b>
              <span>{t.meaning}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )

  if (kind === 'resource') return (
    <div className="bk-rv">
      {(payload.items || []).map((it: any, i: number) => (
        <div key={i} className="bk-rv-card">
          <div className="bk-rv-titlerow">
            <span className="bk-rv-h" style={{ marginBottom: 0 }}>{it.title}</span>
            {it.type && <Badge tone="emerald" dot={false}>{it.type}</Badge>}
          </div>
          <p className="bk-rv-body">{it.body}</p>
        </div>
      ))}
    </div>
  )

  if (kind === 'practice') return (
    <div className="bk-rv">
      {(payload.questions || []).map((q: any, i: number) => (
        <div key={i} className="bk-rv-card">
          <div className="bk-rv-q">{i + 1}. {q.q}</div>
          {(q.marks || q.difficulty) && (
            <div className="bk-rv-meta">
              {[q.marks ? `${q.marks} marks` : null, q.difficulty].filter(Boolean).join(' · ')}
            </div>
          )}
          <div className="bk-rv-hair" />
          <div className="bk-rv-label">ANSWER</div>
          <p className="bk-rv-body">{q.answer}</p>
        </div>
      ))}
    </div>
  )

  // quiz — the correct option is marked, because a wrong answer key is the single
  // most damaging thing that can reach a student, and it is invisible otherwise.
  return (
    <div className="bk-rv">
      {(payload.questions || []).map((q: any, i: number) => (
        <div key={i} className="bk-rv-card">
          <div className="bk-rv-q">{i + 1}. {q.q}</div>
          {(q.options || []).map((o: string, j: number) => {
            const right = j === q.answer
            return (
              <div key={j} className={`bk-rv-opt${right ? ' right' : ''}`}>
                {right
                  ? <CheckCircle2 size={15} strokeWidth={2.4} />
                  : <span className="bk-rv-radio" />}
                <span>{o}</span>
              </div>
            )
          })}
          {q.explanation && (
            <>
              <div className="bk-rv-hair" />
              <p className="bk-rv-expl">{q.explanation}</p>
            </>
          )}
        </div>
      ))}
    </div>
  )
}
