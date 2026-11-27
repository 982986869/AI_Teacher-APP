// src/screens/HomeworkScreen.js
// What my teacher has set me.
//
// Separate from Resources and Practice on purpose: those are what a student CHOOSES
// to study, this is what somebody is waiting on. Sorted with the unfinished first and
// the soonest due at the top, because that is the only question this screen answers.
//
// Online tests mark themselves — the server closes the assignment when it sees a
// matching attempt, so a student who sat the test from the Practice tab does not have
// to come back here and tick it off. Reading and practice have nothing to grade, so
// those carry a "Mark as done" button.

import React, { useCallback, useState } from 'react';
import {
  View, Text, ScrollView, Pressable, StyleSheet, SafeAreaView,
  StatusBar, Platform, ActivityIndicator, RefreshControl, Alert,
} from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { FONT } from '../constants/fonts';
import * as api from '../api/classroomApi';

const C = {
  bg: '#F4F5FB', card: '#FFFFFF', line: 'rgba(17,17,17,0.10)',
  ink: '#151829', sub: '#666C80', faint: '#9AA0B4',
  accent: '#7A6FD0', green: '#0E9F6E', amber: '#B7791F', red: '#E5484D',
};

// Phrased the way a student reads a deadline, not as a date they have to subtract from.
const due = (iso) => {
  if (!iso) return null;
  const days = Math.round((new Date(iso) - new Date()) / 864e5);
  if (days < 0) return { text: `${Math.abs(days)} day${Math.abs(days) === 1 ? '' : 's'} overdue`, tone: 'red' };
  if (days === 0) return { text: 'Due today', tone: 'red' };
  if (days === 1) return { text: 'Due tomorrow', tone: 'amber' };
  return { text: `Due in ${days} days`, tone: 'sub' };
};

export default function HomeworkScreen({ onBack, onOpenTest }) {
  const [state, setState] = useState({ loading: true, error: null, items: [] });
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(null);

  const load = useCallback(async (quiet) => {
    if (!quiet) setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const items = await api.getMyHomework();
      setState({ loading: false, error: null, items: items || [] });
    } catch (e) {
      setState({ loading: false, items: [], error: e?.response?.data?.error || e?.message || 'Could not load your homework' });
    }
  }, []);

  // Refetch on focus: an online test sat elsewhere in the app should already read as
  // done by the time the student comes back here.
  useFocusEffect(useCallback(() => { load(true); }, [load]));

  const markDone = async (item) => {
    setBusy(item.assignmentId);
    try { await api.markHomeworkDone(item.assignmentId); await load(true); }
    catch (e) { Alert.alert('Could not update', e?.response?.data?.error || 'Please try again.'); }
    finally { setBusy(null); }
  };

  const todo = state.items.filter((i) => !i.completedAt);
  const done = state.items.filter((i) => i.completedAt);

  return (
    <SafeAreaView style={s.safe}>
      <StatusBar barStyle="dark-content" backgroundColor={C.bg} />
      {Platform.OS === 'android' && <View style={{ height: 24, backgroundColor: C.bg }} />}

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
          <Text style={s.emptyTitle}>Nothing set</Text>
          <Text style={s.emptyBody}>
            When a teacher adds you to their class and sets work, it appears here.
          </Text>
        </View>
      ) : (
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}
          refreshControl={<RefreshControl refreshing={refreshing}
            onRefresh={async () => { setRefreshing(true); await load(true); setRefreshing(false); }}
            tintColor={C.accent} />}>
          {todo.map((i) => (
            <Card key={i.id} item={i} busy={busy === i.assignmentId}
              onDone={() => markDone(i)} onOpenTest={onOpenTest} />
          ))}
          {!!done.length && <Text style={s.group}>DONE</Text>}
          {done.map((i) => <Card key={i.id} item={i} done />)}
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

function Card({ item, done, busy, onDone, onOpenTest }) {
  const d = done ? null : due(item.dueAt);
  const tone = d && (d.tone === 'red' ? C.red : d.tone === 'amber' ? C.amber : C.sub);
  const isTest = item.kind === 'online_test';
  return (
    <View style={[s.card, done && s.cardDone]}>
      <View style={s.rowTop}>
        <Text style={[s.cardTitle, done && s.strike]} numberOfLines={2}>{item.title}</Text>
        {done
          ? <Text style={s.tick}>✓</Text>
          : !!d && <Text style={[s.dueTag, { color: tone, borderColor: tone }]}>{d.text}</Text>}
      </View>

      {!!item.targetName && <Text style={s.target} numberOfLines={1}>{item.targetName}</Text>}
      {!!item.instructions && <Text style={s.instr}>{item.instructions}</Text>}

      <Text style={s.byline}>
        {item.teacherName ? `Set by ${item.teacherName}` : 'Set by your teacher'}
        {done && item.total ? `  ·  scored ${item.score}/${item.total}` : ''}
      </Text>

      {!done && (
        <View style={s.actions}>
          {isTest && !!onOpenTest && (
            <Pressable style={s.primary} onPress={() => onOpenTest(item)} accessibilityRole="button">
              <Text style={s.primaryTxt}>Start test</Text>
            </Pressable>
          )}
          {/* A test closes itself once the attempt lands, so offering "mark as done"
              there would let a student tick off work they never sat. */}
          {!isTest && (
            <Pressable style={[s.ghost, busy && { opacity: 0.6 }]} onPress={onDone} disabled={busy}
              accessibilityRole="button">
              {busy ? <ActivityIndicator size="small" color={C.accent} />
                : <Text style={s.ghostTxt}>Mark as done</Text>}
            </Pressable>
          )}
          {isTest && !onOpenTest && (
            <Text style={s.note}>Open this test from the Practice tab — it ticks off automatically.</Text>
          )}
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
  primary: { backgroundColor: C.accent, borderRadius: 11, paddingVertical: 11, paddingHorizontal: 20 },
  primaryTxt: { color: '#fff', fontSize: 13.5, fontFamily: FONT.bold },
  ghost: { borderWidth: 1.5, borderColor: C.accent, borderRadius: 11, paddingVertical: 10, paddingHorizontal: 18 },
  ghostTxt: { color: C.accent, fontSize: 13.5, fontFamily: FONT.bold },
  note: { flex: 1, fontSize: 11.5, color: C.faint, lineHeight: 17 },

  group: { fontSize: 10.5, fontFamily: FONT.bold, color: C.faint, letterSpacing: 0.6,
    marginTop: 10, marginBottom: 10 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 30 },
  err: { color: C.red, textAlign: 'center', fontSize: 14 },
  retry: { borderWidth: 1.5, borderColor: C.accent, borderRadius: 10, paddingVertical: 9, paddingHorizontal: 20 },
  retryTxt: { color: C.accent, fontFamily: FONT.bold },
  emptyTitle: { fontSize: 17, fontFamily: FONT.extrabold, color: C.ink },
  emptyBody: { fontSize: 13.5, color: C.sub, textAlign: 'center', lineHeight: 20 },
});
