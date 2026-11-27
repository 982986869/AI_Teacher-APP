// src/screens/teacher/TeacherHomeScreen.js
// The teacher workspace: who you teach, what you have set, and who has done it.
//
// This replaces the RoleHomeScreen placeholder, whose copy promised "class rosters,
// assignments and student insights are on the way".
//
// Two tabs rather than two screens, because the two halves are read together: a
// teacher setting homework needs the roster in front of them, and a teacher checking
// the roster wants to know who is behind.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  View, Text, ScrollView, Pressable, TextInput, StyleSheet, SafeAreaView,
  StatusBar, Platform, ActivityIndicator, Alert, RefreshControl, Modal,
} from 'react-native';
import { useAuth } from '../../context/AuthContext';
import { FONT } from '../../constants/fonts';
import * as api from '../../api/classroomApi';

const C = {
  bg: '#0B0B0D', card: '#16161A', line: 'rgba(255,255,255,0.08)',
  ink: '#F4F4F6', sub: '#A8A8B3', faint: '#6E6E7A',
  accent: '#7A6FD0', green: '#0E9F6E', amber: '#FFC629', red: '#E5484D',
};

const KINDS = [
  { key: 'reading', label: 'Reading / notes', hint: 'Describe the work in the instructions' },
  { key: 'online_test', label: 'Online test', hint: 'Pick a test — it marks itself' },
];

const fmtDue = (iso) => {
  if (!iso) return null;
  const d = new Date(iso);
  const days = Math.round((d - new Date()) / 864e5);
  if (days < 0) return `overdue by ${Math.abs(days)}d`;
  if (days === 0) return 'due today';
  if (days === 1) return 'due tomorrow';
  return `due in ${days}d`;
};

export default function TeacherHomeScreen() {
  const { user, signOut } = useAuth();
  const [tab, setTab] = useState('work');          // 'work' | 'class'
  const [roster, setRoster] = useState([]);
  const [assignments, setAssignments] = useState([]);
  const [state, setState] = useState({ loading: true, error: null });
  const [refreshing, setRefreshing] = useState(false);
  const [composing, setComposing] = useState(false);
  const [detail, setDetail] = useState(null);

  const load = useCallback(async (quiet) => {
    if (!quiet) setState({ loading: true, error: null });
    try {
      const [r, a] = await Promise.all([api.getRoster(), api.getAssignments()]);
      setRoster(r || []); setAssignments(a || []);
      setState({ loading: false, error: null });
    } catch (e) {
      setState({ loading: false, error: e?.response?.data?.error || e?.message || 'Could not load your class' });
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const onRefresh = async () => { setRefreshing(true); await load(true); setRefreshing(false); };

  const addStudent = async (email) => {
    try { await api.addStudent(email); await load(true); return true; }
    catch (e) { Alert.alert('Could not add', e?.response?.data?.error || 'Please try again.'); return false; }
  };

  const openDetail = async (id) => {
    try { setDetail(await api.getAssignment(id)); }
    catch (e) { Alert.alert('Could not open', e?.response?.data?.error || 'Please try again.'); }
  };

  const pending = useMemo(
    () => assignments.reduce((n, a) => n + (a.assignedCount - a.doneCount), 0), [assignments]);

  return (
    <SafeAreaView style={s.safe}>
      <StatusBar barStyle="light-content" backgroundColor={C.bg} />
      {Platform.OS === 'android' && <View style={{ height: 24, backgroundColor: C.bg }} />}

      <View style={s.top}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={s.hi} numberOfLines={1}>{user?.name || 'Teacher'}</Text>
          <Text style={s.sub}>
            {roster.length} student{roster.length === 1 ? '' : 's'}
            {pending > 0 ? ` · ${pending} still to hand in` : ''}
          </Text>
        </View>
        <Pressable onPress={signOut} style={s.logout} accessibilityRole="button">
          <Text style={s.logoutTxt}>Log out</Text>
        </Pressable>
      </View>

      <View style={s.tabs}>
        {[['work', 'Homework'], ['class', 'My class']].map(([k, label]) => (
          <Pressable key={k} onPress={() => setTab(k)} style={[s.tab, tab === k && s.tabOn]}
            accessibilityRole="tab" accessibilityState={{ selected: tab === k }}>
            <Text style={[s.tabTxt, tab === k && s.tabTxtOn]}>{label}</Text>
          </Pressable>
        ))}
      </View>

      {state.loading ? (
        <View style={s.center}><ActivityIndicator size="large" color={C.accent} /></View>
      ) : state.error ? (
        <View style={s.center}>
          <Text style={s.err}>{state.error}</Text>
          <Pressable style={s.retry} onPress={() => load()}><Text style={s.retryTxt}>Retry</Text></Pressable>
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={{ padding: 16, paddingBottom: 110 }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={C.accent} />}>
          {tab === 'work'
            ? <WorkTab assignments={assignments} onOpen={openDetail} />
            : <ClassTab roster={roster} onAdd={addStudent} onRemove={async (id) => {
                await api.removeStudent(id); await load(true);
              }} />}
        </ScrollView>
      )}

      {tab === 'work' && !state.loading && !state.error && (
        <Pressable
          style={[s.fab, !roster.length && s.fabOff]}
          onPress={() => roster.length
            ? setComposing(true)
            : Alert.alert('Add a student first', 'Homework is set for the students in your class, so add at least one before setting work.')}
          accessibilityRole="button" accessibilityLabel="Set homework">
          <Text style={s.fabTxt}>+  Set homework</Text>
        </Pressable>
      )}

      <Compose
        open={composing} roster={roster}
        onClose={() => setComposing(false)}
        onDone={async () => { setComposing(false); await load(true); }} />
      <Detail detail={detail} onClose={() => setDetail(null)} />
    </SafeAreaView>
  );
}

// ─── Homework tab ────────────────────────────────────────────────────────────

function WorkTab({ assignments, onOpen }) {
  if (!assignments.length) {
    return (
      <Empty title="No homework set yet"
        body="Anything you set appears here with a live count of who has handed it in." />
    );
  }
  return assignments.map((a) => {
    const done = a.doneCount, all = a.assignedCount;
    const complete = all > 0 && done === all;
    const due = fmtDue(a.dueAt);
    return (
      <Pressable key={a.id} style={s.card} onPress={() => onOpen(a.id)} accessibilityRole="button">
        <View style={s.rowBetween}>
          <Text style={s.cardTitle} numberOfLines={2}>{a.title}</Text>
          <Text style={[s.count, complete && { color: C.green }]}>{done}/{all}</Text>
        </View>
        {!!a.targetName && <Text style={s.target} numberOfLines={1}>{a.targetName}</Text>}
        {!!a.instructions && <Text style={s.instr} numberOfLines={2}>{a.instructions}</Text>}
        <View style={s.meta}>
          <Tag text={a.kind === 'online_test' ? 'Online test' : a.kind === 'practice' ? 'Practice' : 'Reading'} />
          {!!due && <Tag text={due} tone={due.startsWith('overdue') ? 'red' : 'amber'} />}
          {complete && <Tag text="all in" tone="green" />}
        </View>
        {/* Progress is the number a teacher actually scans for, so it gets a bar too. */}
        <View style={s.track}><View style={[s.fill, { width: `${all ? (done / all) * 100 : 0}%` }]} /></View>
      </Pressable>
    );
  });
}

// ─── Class tab ───────────────────────────────────────────────────────────────

function ClassTab({ roster, onAdd, onRemove }) {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const v = email.trim();
    if (!v) return;
    setBusy(true);
    if (await onAdd(v)) setEmail('');
    setBusy(false);
  };

  return (
    <>
      <View style={s.addRow}>
        <TextInput
          value={email} onChangeText={setEmail} editable={!busy}
          placeholder="Add a student by email" placeholderTextColor={C.faint}
          autoCapitalize="none" keyboardType="email-address" style={s.input}
          onSubmitEditing={submit} returnKeyType="done" />
        <Pressable onPress={submit} disabled={busy || !email.trim()}
          style={[s.addBtn, (busy || !email.trim()) && s.addBtnOff]} accessibilityRole="button">
          {busy ? <ActivityIndicator size="small" color="#fff" /> : <Text style={s.addBtnTxt}>Add</Text>}
        </Pressable>
      </View>

      {!roster.length ? (
        <Empty title="No students yet"
          body="Add students by the email they signed up with. They keep their own account — you are only linking it to your class." />
      ) : roster.map((r) => (
        <View key={r.id} style={s.card}>
          <View style={s.rowBetween}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={s.cardTitle} numberOfLines={1}>{r.name || r.email}</Text>
              <Text style={s.target} numberOfLines={1}>
                {r.email}{r.grade ? ` · ${r.grade}` : ''}
              </Text>
            </View>
            {r.openCount > 0
              ? <Tag text={`${r.openCount} pending`} tone="amber" />
              : <Tag text="up to date" tone="green" />}
          </View>
          <Pressable
            onPress={() => Alert.alert('Remove from class?',
              `${r.name || r.email} keeps their account and their past work — they just stop receiving your homework.`,
              [{ text: 'Cancel', style: 'cancel' }, { text: 'Remove', style: 'destructive', onPress: () => onRemove(r.id) }])}
            style={s.removeBtn} accessibilityRole="button">
            <Text style={s.removeTxt}>Remove from class</Text>
          </Pressable>
        </View>
      ))}
    </>
  );
}

// ─── Compose ─────────────────────────────────────────────────────────────────

function Compose({ open, roster, onClose, onDone }) {
  const [title, setTitle] = useState('');
  const [instructions, setInstructions] = useState('');
  const [kind, setKind] = useState('reading');
  const [picked, setPicked] = useState([]);
  const [days, setDays] = useState(7);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    // Default to the whole class: setting homework for everyone is the common case,
    // and deselecting a few is quicker than picking twenty.
    setTitle(''); setInstructions(''); setKind('reading'); setDays(7);
    setPicked(roster.map((r) => r.id));
  }, [open, roster]);

  const toggle = (id) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  const submit = async () => {
    if (!title.trim()) { Alert.alert('Give it a title', 'Students see this in their homework list.'); return; }
    if (!picked.length) { Alert.alert('Choose who it is for'); return; }
    if (kind === 'online_test') {
      Alert.alert('Pick a test',
        'Choosing an online test needs the test picker, which is the next piece. Set it as reading for now and describe the work.');
      return;
    }
    setBusy(true);
    try {
      await api.createAssignment({
        title: title.trim(), instructions: instructions.trim() || null, kind,
        dueAt: days ? new Date(Date.now() + days * 864e5).toISOString() : null,
        studentIds: picked,
      });
      await onDone();
    } catch (e) {
      Alert.alert('Could not set it', e?.response?.data?.error || 'Please try again.');
    } finally { setBusy(false); }
  };

  return (
    <Modal visible={open} animationType="slide" transparent onRequestClose={() => !busy && onClose()}>
      <View style={s.sheetWrap}>
        <View style={s.sheet}>
          <View style={s.sheetHead}>
            <Text style={s.sheetTitle}>Set homework</Text>
            <Pressable onPress={() => !busy && onClose()} hitSlop={10}><Text style={s.close}>✕</Text></Pressable>
          </View>

          <ScrollView contentContainerStyle={{ padding: 18, paddingBottom: 8 }} keyboardShouldPersistTaps="handled">
            <Label>What is it?</Label>
            <TextInput value={title} onChangeText={setTitle} style={s.input}
              placeholder="e.g. Read Chapter 3 and make notes" placeholderTextColor={C.faint} />

            <Label>Instructions</Label>
            <TextInput value={instructions} onChangeText={setInstructions} multiline
              style={[s.input, { height: 88, textAlignVertical: 'top' }]}
              placeholder="Pages, questions, what to bring…" placeholderTextColor={C.faint} />

            <Label>Type</Label>
            <View style={s.chipRow}>
              {KINDS.map((k) => (
                <Chip key={k.key} on={kind === k.key} label={k.label} onPress={() => setKind(k.key)} />
              ))}
            </View>
            <Text style={s.hint}>{(KINDS.find((k) => k.key === kind) || {}).hint}</Text>

            <Label>Due</Label>
            <View style={s.chipRow}>
              {[[1, 'Tomorrow'], [3, 'In 3 days'], [7, 'In a week'], [0, 'No date']].map(([d, l]) => (
                <Chip key={l} on={days === d} label={l} onPress={() => setDays(d)} />
              ))}
            </View>

            <Label>For whom  ({picked.length}/{roster.length})</Label>
            <View style={s.chipRow}>
              {roster.map((r) => (
                <Chip key={r.id} on={picked.includes(r.id)} label={r.name || r.email}
                  onPress={() => toggle(r.id)} />
              ))}
            </View>
          </ScrollView>

          <View style={s.sheetFoot}>
            <Pressable style={[s.primary, busy && { opacity: 0.6 }]} onPress={submit} disabled={busy}
              accessibilityRole="button">
              {busy ? <ActivityIndicator size="small" color="#fff" />
                : <Text style={s.primaryTxt}>Set for {picked.length} student{picked.length === 1 ? '' : 's'}</Text>}
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

// ─── Who has done it ─────────────────────────────────────────────────────────

function Detail({ detail, onClose }) {
  if (!detail) return null;
  const done = detail.students.filter((x) => x.completedAt);
  const waiting = detail.students.filter((x) => !x.completedAt);
  return (
    <Modal visible animationType="slide" transparent onRequestClose={onClose}>
      <View style={s.sheetWrap}>
        <View style={s.sheet}>
          <View style={s.sheetHead}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={s.sheetTitle} numberOfLines={2}>{detail.title}</Text>
              {!!detail.targetName && <Text style={s.target}>{detail.targetName}</Text>}
            </View>
            <Pressable onPress={onClose} hitSlop={10}><Text style={s.close}>✕</Text></Pressable>
          </View>
          <ScrollView contentContainerStyle={{ padding: 18, paddingBottom: 28 }}>
            {!!detail.instructions && <Text style={s.instr}>{detail.instructions}</Text>}
            <Text style={s.group}>STILL TO HAND IN  ({waiting.length})</Text>
            {waiting.length
              ? waiting.map((x) => <Text key={x.id} style={s.person}>{x.name || x.email}</Text>)
              : <Text style={s.personDim}>Nobody — everyone is in.</Text>}
            <Text style={s.group}>DONE  ({done.length})</Text>
            {done.length
              ? done.map((x) => (
                  <Text key={x.id} style={s.person}>
                    {x.name || x.email}
                    {x.total ? `   ${x.score}/${x.total}` : ''}
                  </Text>
                ))
              : <Text style={s.personDim}>Nobody yet.</Text>}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

// ─── bits ────────────────────────────────────────────────────────────────────

const Label = ({ children }) => <Text style={s.label}>{String(children).toUpperCase()}</Text>;

const Chip = ({ on, label, onPress }) => (
  <Pressable onPress={onPress} style={[s.chip, on && s.chipOn]}
    accessibilityRole="button" accessibilityState={{ selected: on }}>
    <Text style={[s.chipTxt, on && s.chipTxtOn]} numberOfLines={1}>{label}</Text>
  </Pressable>
);

const Tag = ({ text, tone }) => {
  const col = tone === 'green' ? C.green : tone === 'red' ? C.red : tone === 'amber' ? C.amber : C.sub;
  return <Text style={[s.tag, { color: col, borderColor: col }]}>{text}</Text>;
};

const Empty = ({ title, body }) => (
  <View style={s.empty}>
    <Text style={s.emptyTitle}>{title}</Text>
    <Text style={s.emptyBody}>{body}</Text>
  </View>
);

const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: C.bg },
  top: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 14 },
  hi: { fontSize: 20, fontFamily: FONT.extrabold, color: C.ink },
  sub: { fontSize: 12.5, color: C.sub, marginTop: 2 },
  logout: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, borderWidth: 1, borderColor: C.line },
  logoutTxt: { color: C.sub, fontSize: 12.5, fontFamily: FONT.bold },

  tabs: { flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingBottom: 10 },
  tab: { paddingHorizontal: 16, paddingVertical: 9, borderRadius: 11, backgroundColor: C.card },
  tabOn: { backgroundColor: C.accent },
  tabTxt: { color: C.sub, fontSize: 13.5, fontFamily: FONT.bold },
  tabTxtOn: { color: '#fff' },

  card: { backgroundColor: C.card, borderRadius: 14, padding: 14, marginBottom: 12, borderWidth: 1, borderColor: C.line },
  rowBetween: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  cardTitle: { flex: 1, fontSize: 15, fontFamily: FONT.bold, color: C.ink, lineHeight: 21 },
  count: { fontSize: 15, fontFamily: FONT.extrabold, color: C.sub },
  target: { fontSize: 12, color: C.sub, marginTop: 3 },
  instr: { fontSize: 13, color: C.sub, marginTop: 7, lineHeight: 19 },
  meta: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 10 },
  tag: { fontSize: 10.5, fontFamily: FONT.bold, borderWidth: 1, borderRadius: 7, paddingHorizontal: 7, paddingVertical: 3 },
  track: { height: 4, borderRadius: 99, backgroundColor: 'rgba(255,255,255,0.08)', marginTop: 11, overflow: 'hidden' },
  fill: { height: '100%', backgroundColor: C.green, borderRadius: 99 },

  addRow: { flexDirection: 'row', gap: 8, marginBottom: 14 },
  input: { flex: 1, backgroundColor: C.card, borderWidth: 1, borderColor: C.line, borderRadius: 12,
    paddingHorizontal: 13, paddingVertical: 12, color: C.ink, fontSize: 14 },
  addBtn: { backgroundColor: C.accent, borderRadius: 12, paddingHorizontal: 20, justifyContent: 'center', minWidth: 72, alignItems: 'center' },
  addBtnOff: { backgroundColor: '#2A2A31' },
  addBtnTxt: { color: '#fff', fontFamily: FONT.bold, fontSize: 14 },
  removeBtn: { marginTop: 11, alignSelf: 'flex-start' },
  removeTxt: { color: C.faint, fontSize: 12, fontFamily: FONT.bold },

  fab: { position: 'absolute', left: 16, right: 16, bottom: 20, backgroundColor: C.accent,
    borderRadius: 14, paddingVertical: 15, alignItems: 'center' },
  fabOff: { backgroundColor: '#2A2A31' },
  fabTxt: { color: '#fff', fontSize: 15, fontFamily: FONT.extrabold },

  sheetWrap: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: C.bg, borderTopLeftRadius: 22, borderTopRightRadius: 22, maxHeight: '92%' },
  sheetHead: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 18,
    borderBottomWidth: 1, borderBottomColor: C.line },
  sheetTitle: { flex: 1, fontSize: 17, fontFamily: FONT.extrabold, color: C.ink },
  close: { color: C.sub, fontSize: 19 },
  sheetFoot: { padding: 18, borderTopWidth: 1, borderTopColor: C.line },
  primary: { backgroundColor: C.accent, borderRadius: 13, paddingVertical: 15, alignItems: 'center' },
  primaryTxt: { color: '#fff', fontSize: 15, fontFamily: FONT.extrabold },

  label: { fontSize: 10.5, fontFamily: FONT.bold, color: C.faint, letterSpacing: 0.6, marginTop: 16, marginBottom: 7 },
  hint: { fontSize: 11.5, color: C.faint, marginTop: 7 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  chip: { paddingHorizontal: 13, paddingVertical: 9, borderRadius: 11, borderWidth: 1, borderColor: C.line, backgroundColor: C.card, maxWidth: '100%' },
  chipOn: { backgroundColor: C.accent, borderColor: C.accent },
  chipTxt: { color: C.sub, fontSize: 12.5, fontFamily: FONT.bold },
  chipTxtOn: { color: '#fff' },

  group: { fontSize: 10.5, fontFamily: FONT.bold, color: C.faint, letterSpacing: 0.6, marginTop: 18, marginBottom: 8 },
  person: { fontSize: 14, color: C.ink, paddingVertical: 6 },
  personDim: { fontSize: 13, color: C.faint, paddingVertical: 6 },

  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 28 },
  err: { color: C.red, textAlign: 'center', fontSize: 14 },
  retry: { borderWidth: 1, borderColor: C.accent, borderRadius: 10, paddingVertical: 9, paddingHorizontal: 20 },
  retryTxt: { color: C.accent, fontFamily: FONT.bold },
  empty: { alignItems: 'center', paddingVertical: 52, paddingHorizontal: 16 },
  emptyTitle: { fontSize: 16, fontFamily: FONT.extrabold, color: C.ink },
  emptyBody: { fontSize: 13, color: C.sub, textAlign: 'center', marginTop: 8, lineHeight: 20 },
});
