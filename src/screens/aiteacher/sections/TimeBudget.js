// src/screens/aiteacher/sections/TimeBudget.js
// "How much AI Teacher do I have left today?" — the student-facing face of the daily
// cap in server/src/services/aiUsage.service.js.
//
// WHY THIS EXISTS
// The cap was invisible: a student kept asking until a request came back refused, which
// reads as the app breaking rather than as a budget running out. A limit nobody can see
// is indistinguishable from a bug. This draws it before they hit it.
//
// IT SHOWS THE SERVER'S NUMBER, NEVER ITS OWN
// There is no timer in here. The time comes from GET /api/ai/usage, which reports what
// the server actually charged — gaps between the student's own requests, not seconds the
// screen was open (the two differ a lot: reading a generated lesson is free, and a
// generated lesson costs a flat 60s the moment it is asked for). A countdown ticking in
// the app would be a second, disagreeing account of the same budget, and the one that
// disagreed would be this one.
//
// WHAT IT DOES NOT DRAW
//   • the cap switched off server-side (AI_DAILY_LIMIT_MIN=0) → `enabled:false`
//   • teachers and admins, who are exempt      → `exempt:true`
//   • a usage read that failed                 → null
// Each of those means "there is no budget to report". Drawing a full bar instead would
// promise 20 minutes to someone who has no limit at all, and show a teacher a ceiling
// that will never apply to them.
//
// ROUNDING IS DELIBERATELY ASYMMETRIC: remaining time rounds DOWN and used time rounds
// UP, so neither figure ever flatters the student. "13 min left" with 13:50 on the clock
// is a promise that holds; "14" would not.
import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Clock } from 'lucide-react-native';

import { AIT } from '../../../theme/aiTeacherTheme';
import { T, PAD, Eyebrow } from './ui';

// Minutes once there is a minute to speak of, seconds below that. A child reading
// "0 min left" with 40 seconds in hand would think it was already over.
const fmtLeft = (sec) => {
  const s = Math.max(0, Math.floor(sec));
  if (s >= 60) return `${Math.floor(s / 60)} min`;
  if (s === 0) return 'none';
  return `${s} sec`;
};

// Spent time rounds up: a part-minute has been taken, so it is owed.
const fmtUsed = (sec) => {
  const s = Math.max(0, Math.ceil(sec));
  if (s === 0) return '0 min';     // an untouched budget, not "0 sec"
  if (s >= 60) return `${Math.ceil(s / 60)} min`;
  return `${s} sec`;
};

// The server sends an absolute instant (midnight in AI_USAGE_TZ as a timestamptz), so
// the device renders it in its own zone and a student travelling still sees the real
// moment their time comes back rather than a hardcoded "midnight".
const fmtClock = (iso) => {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
};

export default function TimeBudget({ usage }) {
  if (!usage || usage.enabled === false || usage.exempt) return null;
  const limit = Number(usage.limitSeconds) || 0;
  if (limit <= 0) return null;

  const used = Math.min(limit, Math.max(0, Number(usage.usedSeconds) || 0));
  const left = Math.max(0, Number(usage.remainingSeconds) || 0);
  const out = !!usage.exhausted || left <= 0;
  // A started-but-tiny budget still shows a sliver, so "I have used some" is visible
  // from across a room; a genuinely untouched day shows an empty track.
  const pct = used <= 0 ? 0 : Math.max(3, Math.min(100, Math.round((used / limit) * 100)));
  const resetAt = fmtClock(usage.resetsAt);
  const limitMin = Math.round(limit / 60);

  return (
    <View style={[s.card, out && s.cardOut]}>
      <View style={s.head}>
        <Eyebrow style={s.eyebrow}>AI teacher time · today</Eyebrow>
        {!!resetAt && (
          <View style={s.resetWrap}>
            <Clock size={11} color={AIT.inkMuted} strokeWidth={2.2} />
            <T w="med" s={11} c={AIT.inkMuted}>Resets {resetAt}</T>
          </View>
        )}
      </View>

      {out ? (
        <T w="xbold" s={20} c={AIT.danger} style={s.big} accessibilityLiveRegion="polite">
          Time’s up for today
        </T>
      ) : (
        <T w="xbold" s={20} style={s.big}>
          {fmtLeft(left)} left
        </T>
      )}

      <View style={s.track} accessibilityRole="progressbar"
        accessibilityValue={{ min: 0, max: limit, now: used }}>
        <View style={[s.fill, { width: `${pct}%` }, out && s.fillOut]} />
      </View>

      <View style={s.foot}>
        <T w="med" s={12} c={AIT.inkSoft}>
          Used {fmtUsed(used)} of {limitMin} min
        </T>
        {out
          ? <T w="med" s={12} c={AIT.inkSoft}>Lessons you already have stay open</T>
          : (
            <T w="med" s={12} c={AIT.inkSoft}>
              {Number(usage.requests) || 0} {(Number(usage.requests) || 0) === 1 ? 'question' : 'questions'} today
            </T>
          )}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  card: {
    marginHorizontal: PAD, marginTop: 8,
    borderRadius: 16, borderWidth: 1, borderColor: AIT.surfaceEdge,
    backgroundColor: AIT.field, padding: 16, gap: 10,
  },
  // Out of time is a state the design never drew. It gets the danger wash rather than a
  // new colour, so it reads as the same family as a failed generation.
  cardOut: { backgroundColor: AIT.dangerBg, borderColor: AIT.dangerBg },

  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  eyebrow: { flexShrink: 1 },
  resetWrap: { flexDirection: 'row', alignItems: 'center', gap: 4 },

  big: { letterSpacing: -0.3 },

  track: { height: 8, borderRadius: 4, backgroundColor: AIT.track, overflow: 'hidden' },
  fill: { height: '100%', borderRadius: 4, backgroundColor: AIT.accent },
  fillOut: { backgroundColor: AIT.danger },

  foot: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' },
});
