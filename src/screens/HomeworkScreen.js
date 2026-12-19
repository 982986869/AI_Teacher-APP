// src/screens/HomeworkScreen.js
// What my teacher has set me.
//
// Separate from Resources and Practice on purpose: those are what a student CHOOSES
// to study, this is what somebody is waiting on. Sorted with the unfinished first and
// the soonest due at the top, because that is the only question this screen answers.
//
// Each open item carries a "Mark as done" button; handing in written work / photos
// is on the Home tab's homework card.

import React, { useCallback, useState } from 'react';
import {
  View, Text, ScrollView, Pressable, StyleSheet, Platform, ActivityIndicator, RefreshControl, Alert,
} from 'react-native';
import StatusBar from '../components/FocusStatusBar';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import { FONT } from '../constants/fonts';
// STU-003: teacher homework lives on /api/homework (teachingApi), not the legacy
// classroom endpoint, which always came back empty ("Nothing set").
import * as api from '../api/teachingApi';

const C = {
  bg: '#F4F5FB', card: '#FFFFFF', line: 'rgba(17,17,17,0.10)',
  ink: '#151829', sub: '#666C80', faint: '#9AA0B4',
  accent: '#7A6FD0', green: '#0E9F6E', amber: '#B7791F', red: '#E5484D',
};

// Phrased the way a student reads a deadline, not as a date they have to subtract from.
// dueOn is a 'YYYY-MM-DD' day, compared against today's local midnight (STU-003).
const due = (dueOn) => {
  if (!dueOn) return null;
  const [y, m, d] = String(dueOn).slice(0, 10).split('-').map(Number);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const days = Math.round((new Date(y, m - 1, d) - today) / 864e5);
  if (days < 0) return { text: `${Math.abs(days)} day${Math.abs(days) === 1 ? '' : 's'} overdue`, tone: 'red' };
  if (days === 0) return { text: 'Due today', tone: 'red' };
  if (days === 1) return { text: 'Due tomorrow', tone: 'amber' };
  return { text: `Due in ${days} days`, tone: 'sub' };
};

export default function HomeworkScreen({ onBack }) {
  const [state, setState] = useState({ loading: true, error: null, items: [], hasTeacher: false });
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(null);

  const load = useCallback(async (quiet) => {
    if (!quiet) setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const [items, classes] = await Promise.all([api.getMyHomework(), api.getMyClasses().catch(() => [])]);
      setState({ loading: false, error: null, items: items || [], hasTeacher: classes.length > 0 });
    } catch (e) {
      setState({ loading: false, items: [], error: e?.response?.data?.error || e?.message || 'Could not load your homework' });
    }
  }, []);

  // Refetch on focus, so work ticked off on the Home card reads as done here too.
  useFocusEffect(useCallback(() => { load(true); }, [load]));

  const markDone = async (item) => {
    setBusy(item.id);
    try { await api.markHomeworkDone(item.id, true); await load(true); }
    catch (e) { Alert.alert('Could not update', e?.response?.data?.error || 'Please try again.'); }
    finally { setBusy(null); }
  };

  const todo = state.items.filter((i) => i.status !== 'done');
  const done = state.items.filter((i) => i.status === 'done');

  return (
    <SafeAreaView style={s.safe}>
      <StatusBar barStyle="dark-content" backgroundColor={C.bg} />

      <View style={s.head}>
        {!!onBack && (
          <Pressable onPress={onBack} hitSlop={10} style={s.back} accessibilityRole="button"
            accessibilityLabel="Go back"><Text style={s.backTxt}>‹</Text></Pressable>
        )}
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={s.title}>Homework</Text>
          <Text style={s.sub}>
            {todo.length ? `${todo.length} to do` : state.items.length ? 'All caught up' : 'Set by your teacher'}
          </Text>
        </View>
      </View>

      {state.loading ? (
        <View style={s.center}><ActivityIndicator size="large" color={C.accent} /></View>
      ) : state.error ? (
        <View style={s.center}>
          <Text style={s.err}>⚠️  {state.error}</Text>
          <Pressable style={s.retry} onPress={() => load()}><Text style={s.retryTxt}>Retry</Text></Pressable>
        </View>
      ) : !state.items.length ? (
        <View style={s.center}>
          <Text style={s.emptyTitle}>No homework yet</Text>
          <Text style={s.emptyBody}>
            {state.hasTeacher
              ? 'Your teacher has not set any work. It will appear here when they do.'
              : 'When a teacher adds you to their class and sets work, it appears here.'}
          </Text>
        </View>
      ) : (
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}
          refreshControl={<RefreshControl refreshing={refreshing}
            onRefresh={async () => { setRefreshing(true); await load(true); setRefreshing(false); }}
            tintColor={C.accent} />}>
          {todo.map((i) => (
            <Card key={i.id} item={i} busy={busy === i.id} onDone={() => markDone(i)} />
          ))}
          {!!done.length && <Text style={s.group}>DONE</Text>}
          {done.map((i) => <Card key={i.id} item={i} done />)}
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

function Card({ item, done, busy, onDone }) {
  const d = done ? null : due(item.dueOn);
  const tone = d && (d.tone === 'red' ? C.red : d.tone === 'amber' ? C.amber : C.sub);
  return (
    <View style={[s.card, done && s.cardDone]}>
      <View style={s.rowTop}>
        <Text style={[s.cardTitle, done && s.strike]} numberOfLines={2}>{item.title}</Text>
        {done
          ? <Text style={s.tick}>✓</Text>
          : !!d && <Text style={[s.dueTag, { color: tone, borderColor: tone }]}>{d.text}</Text>}
      </View>

      {!!item.subject && <Text style={s.target} numberOfLines={1}>{item.subject}</Text>}
      {!!item.details && <Text style={s.instr}>{item.details}</Text>}

      <Text style={s.byline}>
        {item.teacherName ? `Set by ${item.teacherName}` : 'Set by your teacher'}
      </Text>

      {!done && (
        <View style={s.actions}>
          <Pressable style={[s.ghost, busy && { opacity: 0.6 }]} onPress={onDone} disabled={busy}
            accessibilityRole="button">
            {busy ? <ActivityIndicator size="small" color={C.accent} />
              : <Text style={s.ghostTxt}>Mark as done</Text>}
          </Pressable>
        </View>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: C.bg },
  head: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 14,
    backgroundColor: C.card, borderBottomWidth: 1, borderBottomColor: C.line },
  back: { width: 34, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: C.bg },
  backTxt: { fontSize: 26, lineHeight: 28, color: C.ink, marginTop: -3 },
  title: { fontSize: 18, fontFamily: FONT.extrabold, color: C.ink },
  sub: { fontSize: 12, color: C.sub, marginTop: 1 },

  card: { backgroundColor: C.card, borderRadius: 14, padding: 15, marginBottom: 12,
    borderWidth: 1, borderColor: C.line },
  cardDone: { opacity: 0.72 },
  rowTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  cardTitle: { flex: 1, fontSize: 15.5, fontFamily: FONT.bold, color: C.ink, lineHeight: 21 },
  strike: { textDecorationLine: 'line-through', color: C.sub },
  tick: { fontSize: 17, color: C.green, fontFamily: FONT.bold },
  dueTag: { fontSize: 10.5, fontFamily: FONT.bold, borderWidth: 1, borderRadius: 7,
    paddingHorizontal: 7, paddingVertical: 3, overflow: 'hidden' },
  target: { fontSize: 12.5, color: C.accent, marginTop: 4, fontFamily: FONT.bold },
  instr: { fontSize: 13.5, color: C.sub, marginTop: 8, lineHeight: 20 },
  byline: { fontSize: 11.5, color: C.faint, marginTop: 10 },

  actions: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 13 },
  ghost: { borderWidth: 1.5, borderColor: C.accent, borderRadius: 11, paddingVertical: 10, paddingHorizontal: 18 },
  ghostTxt: { color: C.accent, fontSize: 13.5, fontFamily: FONT.bold },

  group: { fontSize: 10.5, fontFamily: FONT.bold, color: C.faint, letterSpacing: 0.6,
    marginTop: 10, marginBottom: 10 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 30 },
  err: { color: C.red, textAlign: 'center', fontSize: 14 },
  retry: { borderWidth: 1.5, borderColor: C.accent, borderRadius: 10, paddingVertical: 9, paddingHorizontal: 20 },
  retryTxt: { color: C.accent, fontFamily: FONT.bold },
  emptyTitle: { fontSize: 17, fontFamily: FONT.extrabold, color: C.ink },
  emptyBody: { fontSize: 13.5, color: C.sub, textAlign: 'center', lineHeight: 20 },
});
