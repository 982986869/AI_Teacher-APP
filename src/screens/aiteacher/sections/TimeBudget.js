// src/screens/aiteacher/sections/TimeBudget.js
// "How many AI points do I have left this month?" — the student-facing face of the
// monthly cap in server/src/services/aiUsage.service.js. 1 point = $0.001 of AI cost,
// so the default $2 budget is 2,000 points. (File name kept from the old time cap.)
//
// IT SHOWS THE SERVER'S NUMBER, NEVER ITS OWN: points come from GET /api/ai/usage,
// priced from each Claude reply's token counts.
//
// WHAT IT DOES NOT DRAW: no cap (`enabled:false`), teachers/admins (`exempt:true`), or
// a failed read (null). Each means "there is no budget to report".
import React from 'react';
import { View, StyleSheet } from 'react-native';
import { RotateCcw } from 'lucide-react-native';

import { AIT } from '../../../theme/aiTeacherTheme';
import { T, PAD, Eyebrow } from './ui';

const fmt = (n) => Math.max(0, Math.floor(Number(n) || 0)).toLocaleString('en-IN');

// The server sends the instant the month rolls over (1st, 00:00 IST); show it as a date.
const fmtDay = (iso) => {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
};

export default function TimeBudget({ usage }) {
  if (!usage || usage.enabled === false || usage.exempt) return null;
  const limit = Number(usage.limitPoints) || 0;
  if (limit <= 0) return null;

  const used = Math.max(0, Number(usage.usedPoints) || 0);
  const left = Math.max(0, Number(usage.remainingPoints) || 0);
  const out = !!usage.exhausted || left <= 0;
  // A started-but-tiny budget still shows a sliver, so "I have used some" is visible.
  const pct = used <= 0 ? 0 : Math.max(3, Math.min(100, Math.round((used / limit) * 100)));
  const resetOn = fmtDay(usage.resetsAt);

  return (
    <View style={[s.card, out && s.cardOut]}>
      <View style={s.head}>
        <Eyebrow style={s.eyebrow}>AI points · this month</Eyebrow>
        {!!resetOn && (
          <View style={s.resetWrap}>
            <RotateCcw size={11} color={AIT.inkMuted} strokeWidth={2.2} />
            <T w="med" s={11} c={AIT.inkMuted}>Resets {resetOn}</T>
          </View>
        )}
      </View>

      {out ? (
        <T w="xbold" s={20} c={AIT.danger} style={s.big} accessibilityLiveRegion="polite">
          No points left this month
        </T>
      ) : (
        <T w="xbold" s={20} style={s.big}>
          {fmt(left)} points left
        </T>
      )}

      <View style={s.track} accessibilityRole="progressbar"
        accessibilityValue={{ min: 0, max: limit, now: Math.min(used, limit) }}>
        <View style={[s.fill, { width: `${pct}%` }, out && s.fillOut]} />
      </View>

      <View style={s.foot}>
        <T w="med" s={12} c={AIT.inkSoft}>
          Used {fmt(used)} of {fmt(limit)}
        </T>
        <T w="med" s={12} c={AIT.inkSoft}>
          {out ? 'Lessons you already have stay open' : `${pct}% used`}
        </T>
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
  // Out of points is a state the design never drew. It gets the danger wash rather than a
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
