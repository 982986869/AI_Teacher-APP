// src/screens/teacher/TeacherHomeworkTab.js
// The teacher's homework, ordered by what needs the teacher: work handed in and waiting
// to be checked, then work not done yet (overdue first), then done. A count strip on
// top, a student filter, and "Give homework". Tapping an item opens it (edit / check).
import React from 'react';
import { View, Text, StyleSheet, Pressable, ScrollView } from 'react-native';
import { Plus, Images, ChevronRight, CircleCheck } from 'lucide-react-native';
import { SPACING, RADIUS } from '../../theme/designSystem';
import { T, F, CARD, avatarTone, initials } from './teacherTheme';
import { dueLabel, shortDateKey, istKey } from './teacherTime';

const TONE = {
  overdue: { fg: T.red, bg: T.redSoft },
  today: { fg: T.amber, bg: T.amberSoft },
  soon: { fg: T.violet, bg: T.violetSoft },
  later: { fg: T.soft, bg: T.fill },
  done: { fg: T.green, bg: T.greenSoft },
  submitted: { fg: T.blue, bg: T.blueSoft },
};

const handedIn = (h) => !!(h.submission && h.submission.submittedAt);
const dayOf = (iso) => shortDateKey(istKey(new Date(iso).getTime()));

// homework: the teacher's items. students: their pairs. filter: an assignmentId or null.
export default function TeacherHomeworkTab({ homework, students, filter, onFilter, onGive, onEdit, now }) {
  const today = istKey(now);
  const shown = filter ? homework.filter((h) => h.assignmentId === filter) : homework;
  const toCheck = shown.filter((h) => h.status === 'done' && handedIn(h) && !h.checkedAt);
  const notDone = shown.filter((h) => h.status !== 'done').sort((a, b) => a.dueOn.localeCompare(b.dueOn));
  const done = shown.filter((h) => h.status === 'done' && !toCheck.includes(h));
  const overdue = notDone.filter((h) => h.dueOn < today).length;

  return (
    <View>
      <View style={hw.stats}>
        <Stat n={toCheck.length} label="To check" tone={TONE.submitted} />
        <Stat n={overdue} label="Overdue" tone={TONE.overdue} />
        <Stat n={notDone.length} label="Pending" tone={TONE.today} />
      </View>

      <Pressable onPress={() => onGive(filter)} disabled={!students.length} accessibilityRole="button"
        accessibilityLabel="Give homework"
        style={({ pressed }) => [hw.give, !students.length && { opacity: 0.4 }, pressed && { opacity: 0.85 }]}>
        <Plus size={18} color={T.white} strokeWidth={2.6} />
        <Text style={hw.giveText}>Give homework</Text>
      </Pressable>

      {students.length > 1 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={hw.filterScroll} contentContainerStyle={hw.filters}>
          <FilterChip label="All" on={!filter} onPress={() => onFilter(null)} />
          {students.map((s) => (
            <FilterChip key={s.assignmentId} id={s.assignmentId} name={s.studentName}
              label={`${s.studentName} · ${s.subject}`} on={filter === s.assignmentId} onPress={() => onFilter(s.assignmentId)} />
          ))}
        </ScrollView>
      )}

      {!shown.length ? (
        <View style={hw.emptyCard}>
          <Text style={hw.emptyTitle}>No homework yet</Text>
          <Text style={hw.emptyText}>{students.length ? 'Tap "Give homework" to set work for a student.' : 'Homework can be given once students are assigned to you.'}</Text>
        </View>
      ) : (
        <>
          {toCheck.length > 0 && (
            <List title="To check" count={toCheck.length} note="Handed in — open to see the work">
              {toCheck.map((h, i) => <Item key={h.id} h={h} now={now} last={i === toCheck.length - 1} onPress={() => onEdit(h)} />)}
            </List>
          )}
          <List title="Not done yet" count={notDone.length}>
            {!notDone.length && <Text style={hw.none}>All caught up.</Text>}
            {notDone.map((h, i) => <Item key={h.id} h={h} now={now} last={i === notDone.length - 1} onPress={() => onEdit(h)} />)}
          </List>
          {done.length > 0 && (
            <List title="Done" count={done.length}>
              {done.map((h, i) => <Item key={h.id} h={h} now={now} last={i === done.length - 1} onPress={() => onEdit(h)} />)}
            </List>
          )}
        </>
      )}
    </View>
  );
}

function Stat({ n, label, tone }) {
  return (
    <View style={hw.stat} accessibilityLabel={`${n} ${label}`}>
      <Text style={[hw.statNum, { color: n ? tone.fg : T.dim }]}>{n}</Text>
      <Text style={hw.statLabel} numberOfLines={2}>{label}</Text>
      <View style={[hw.statBar, { backgroundColor: n ? tone.fg : T.edge }]} />
    </View>
  );
}

// What the pill under an item says, and its colour.
function status(h, now) {
  if (h.checkedAt) return { text: 'Checked', tone: 'done' };
  if (handedIn(h)) return { text: `Handed in · ${dayOf(h.submission.submittedAt)}`, tone: 'submitted' };
  if (h.status === 'done') return { text: h.doneAt ? `Done · ${dayOf(h.doneAt)}` : 'Done', tone: 'done' };
  const due = dueLabel(h, now);
  return { text: due.tone === 'overdue' ? `Overdue · ${shortDateKey(h.dueOn)}` : due.text, tone: due.tone };
}

function Item({ h, now, last, onPress }) {
  const st = status(h, now);
  const tone = TONE[st.tone];
  const av = avatarTone(h.assignmentId);
  const finished = h.status === 'done' && !st.tone.startsWith('sub');
  const photos = (h.images || []).length + (handedIn(h) ? h.submission.images.length : 0);
  const needsCheck = st.tone === 'submitted';
  return (
    <Pressable onPress={onPress} accessibilityRole="button"
      accessibilityLabel={`${h.title}, ${h.studentName}, ${st.text}. ${needsCheck ? 'Tap to check.' : 'Tap to open.'}`}
      style={({ pressed }) => [hw.item, last && { borderBottomWidth: 0 }, pressed && { opacity: 0.7 }]}>
      <View style={[hw.avatar, { backgroundColor: av.bg }]}>
        <Text style={[hw.avatarText, { color: av.fg }]}>{initials(h.studentName)}</Text>
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={[hw.itemTitle, finished && hw.itemDone]} numberOfLines={2}>{h.title}</Text>
        <Text style={hw.itemSub} numberOfLines={2}>{h.studentName} · {h.subject}</Text>
        <View style={hw.metaRow}>
          <View style={[hw.pill, { backgroundColor: tone.bg }]}>
            {st.tone === 'done' && <CircleCheck size={12} color={tone.fg} strokeWidth={2.6} />}
            <Text style={[hw.pillText, { color: tone.fg }]}>{st.text}</Text>
          </View>
          {photos > 0 && (
            <View style={hw.photos}>
              <Images size={13} color={T.soft} strokeWidth={2.2} />
              <Text style={hw.photosText}>{photos}</Text>
            </View>
          )}
        </View>
      </View>
      {needsCheck ? (
        <View style={hw.checkBtn}><Text style={hw.checkBtnText}>Check</Text></View>
      ) : (
        <ChevronRight size={18} color={T.dim} strokeWidth={2.2} style={{ alignSelf: 'center' }} />
      )}
    </Pressable>
  );
}

function FilterChip({ label, on, onPress, id, name }) {
  const av = id ? avatarTone(id) : null;
  return (
    <Pressable onPress={onPress} accessibilityRole="radio" accessibilityState={{ selected: on }} accessibilityLabel={label}
      style={[hw.chip, av && hw.chipWithAvatar, on && hw.chipOn]}>
      {av && (
        <View style={[hw.chipAvatar, { backgroundColor: on ? T.white : av.bg }]}>
          <Text style={[hw.chipAvatarText, { color: av.fg }]}>{initials(name)}</Text>
        </View>
      )}
      <Text style={[hw.chipText, on && hw.chipTextOn]} numberOfLines={1}>{label}</Text>
    </Pressable>
  );
}

function List({ title, count, note, children }) {
  return (
    <View style={{ marginBottom: SPACING.lg }}>
      <View style={hw.listHead}>
        <Text style={hw.listTitle}>{title}</Text>
        <Text style={hw.listCount}>{count}</Text>
      </View>
      {!!note && <Text style={hw.listNote}>{note}</Text>}
      <View style={hw.card}>{children}</View>
    </View>
  );
}

const hw = StyleSheet.create({
  stats: { flexDirection: 'row', gap: SPACING.sm, marginBottom: SPACING.md },
  stat: { ...CARD, flex: 1, borderRadius: 16, paddingVertical: 12, paddingLeft: 14, paddingRight: 8, overflow: 'hidden' },
  statNum: { fontFamily: F.xbold, fontSize: 24, lineHeight: 28 },
  statLabel: { fontFamily: F.semi, fontSize: 12, color: T.soft, marginTop: 2 },
  statBar: { position: 'absolute', left: 0, top: 0, bottom: 0, width: 4 },

  give: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, height: 48, borderRadius: 14, backgroundColor: T.black, marginBottom: SPACING.md },
  giveText: { fontFamily: F.bold, fontSize: 16, color: T.white },

  filterScroll: { marginBottom: SPACING.md, marginHorizontal: -(SPACING.md + 4) },
  filters: { gap: SPACING.sm, paddingHorizontal: SPACING.md + 4 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 36, paddingHorizontal: 14, borderRadius: RADIUS.full, backgroundColor: T.card, borderWidth: 1, borderColor: T.edge },
  chipWithAvatar: { paddingLeft: 4 },
  chipOn: { backgroundColor: T.black, borderColor: T.black },
  chipAvatar: { width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  chipAvatarText: { fontFamily: F.xbold, fontSize: 10 },
  chipText: { fontFamily: F.semi, fontSize: 13, color: T.ink },
  chipTextOn: { color: T.white },

  listHead: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: SPACING.sm },
  listTitle: { fontFamily: F.xbold, fontSize: 17, color: T.ink },
  listCount: { fontFamily: F.semi, fontSize: 13, color: T.dim },
  listNote: { fontFamily: F.reg, fontSize: 12, color: T.dim, marginTop: -4, marginBottom: SPACING.sm },
  card: { ...CARD, paddingHorizontal: SPACING.md },
  none: { fontFamily: F.med, fontSize: 14, color: T.soft, paddingVertical: SPACING.md },

  item: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingVertical: 14, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: T.edge },
  avatar: { width: 38, height: 38, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  avatarText: { fontFamily: F.xbold, fontSize: 13 },
  itemTitle: { fontFamily: F.bold, fontSize: 15, color: T.ink, lineHeight: 20 },
  itemDone: { color: T.soft },
  itemSub: { fontFamily: F.reg, fontSize: 13, color: T.soft, marginTop: 2 },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 4, flexShrink: 1 },
  pillText: { fontFamily: F.bold, fontSize: 12, flexShrink: 1 },
  photos: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  photosText: { fontFamily: F.semi, fontSize: 12, color: T.soft },
  checkBtn: { alignSelf: 'center', height: 32, paddingHorizontal: 14, borderRadius: RADIUS.full, backgroundColor: T.black, justifyContent: 'center' },
  checkBtnText: { fontFamily: F.bold, fontSize: 13, color: T.white },

  emptyCard: { ...CARD, padding: SPACING.lg, alignItems: 'center' },
  emptyTitle: { fontFamily: F.bold, fontSize: 16, color: T.ink },
  emptyText: { fontFamily: F.reg, fontSize: 14, color: T.soft, marginTop: 4, textAlign: 'center' },
});
