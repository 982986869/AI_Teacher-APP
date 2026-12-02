// src/screens/teacher/TeacherClassTab.js
// "My class": one card per student (pair). Head: avatar, name, subject · class, and the
// permanent Room link (icon button; long-press shares it). Then the next lesson (with
// Reschedule), homework progress with "See all", and one full-width "Give homework".
import React from 'react';
import { View, Text, StyleSheet, Pressable, Linking, Share } from 'react-native';
import { Link2, Plus, ChevronRight, CalendarClock, CalendarDays } from 'lucide-react-native';
import { SPACING, RADIUS } from '../../theme/designSystem';
import { T, F, CARD, EYEBROW, avatarTone, initials } from './teacherTheme';
import { whenText } from './teacherTime';

// students: GET /api/teaching/class rows.
export default function TeacherClassTab({ students, now, onGive, onSeeHomework, onReschedule }) {
  if (!students.length) {
    return (
      <View style={cl.empty}>
        <Text style={cl.emptyTitle}>No students yet</Text>
        <Text style={cl.emptyText}>Students appear here once an admin assigns them to you.</Text>
      </View>
    );
  }
  return (
    <View style={{ gap: SPACING.md }}>
      <Text style={cl.count}>{students.length} student{students.length === 1 ? '' : 's'}</Text>
      {students.map((s) => <StudentCard key={s.assignmentId} s={s} now={now} onGive={onGive} onSeeHomework={onSeeHomework} onReschedule={onReschedule} />)}
    </View>
  );
}

function StudentCard({ s, now, onGive, onSeeHomework, onReschedule }) {
  const { given, done, overdue } = s.homework || { given: 0, done: 0, overdue: 0 };
  const pct = given ? Math.round((done / given) * 100) : 0;
  const av = avatarTone(s.assignmentId);
  return (
    <View style={cl.card}>
      {/* Head */}
      <View style={cl.top}>
        <View style={[cl.avatar, { backgroundColor: av.bg }]}><Text style={[cl.avatarText, { color: av.fg }]}>{initials(s.studentName)}</Text></View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={cl.name} numberOfLines={2}>{s.studentName}</Text>
          <Text style={cl.sub} numberOfLines={1}>{[s.subject, s.classLevel ? `Class ${s.classLevel}` : null].filter(Boolean).join(' · ')}</Text>
        </View>
        {s.roomLink ? (
          <Pressable onPress={() => Linking.openURL(s.roomLink).catch(() => {})}
            onLongPress={() => Share.share({ message: s.roomLink, title: `Room · ${s.studentName}` }).catch(() => {})}
            accessibilityRole="link" accessibilityLabel={`Open the room for ${s.studentName}. Long press to share the link.`}
            style={({ pressed }) => [cl.room, pressed && { opacity: 0.7 }]}>
            <Link2 size={18} color={T.ink} strokeWidth={2.4} />
          </Pressable>
        ) : <Text style={cl.noRoom}>No room yet</Text>}
      </View>

      {/* Next lesson */}
      <View style={[cl.next, !s.nextLessonAt && cl.nextNone]}>
        <CalendarDays size={18} color={s.nextLessonAt ? T.violet : T.dim} strokeWidth={2.2} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={cl.nextEyebrow}>NEXT LESSON</Text>
          <Text style={[cl.nextText, !s.nextLessonAt && { color: T.soft }]} numberOfLines={2}>
            {s.nextLessonAt ? whenText({ startsAt: s.nextLessonAt }, now) : 'Not booked yet'}
          </Text>
        </View>
        {!!s.nextLessonAt && onReschedule && (
          <Pressable onPress={() => onReschedule(s.assignmentId)} hitSlop={8} accessibilityRole="button" accessibilityLabel={`Reschedule a class with ${s.studentName}`}
            style={({ pressed }) => [cl.move, pressed && { opacity: 0.7 }]}>
            <CalendarClock size={14} color={T.violet} strokeWidth={2.4} />
            <Text style={cl.moveText}>Reschedule</Text>
          </Pressable>
        )}
      </View>

      {/* Homework */}
      <View style={cl.hwRow}>
        <Text style={cl.hwLabel}>Homework</Text>
        <Text style={cl.hwCount}>{given ? `${done} of ${given} done` : 'None given yet'}</Text>
        {overdue > 0 && <View style={cl.overdue}><Text style={cl.overdueText}>{overdue} overdue</Text></View>}
        {given > 0 && (
          <Pressable onPress={() => onSeeHomework(s.assignmentId)} hitSlop={8} accessibilityRole="button"
            accessibilityLabel={`See ${s.studentName}'s homework`} style={({ pressed }) => [cl.seeAll, pressed && { opacity: 0.6 }]}>
            <Text style={cl.seeAllText}>See all</Text>
            <ChevronRight size={15} color={T.ink} strokeWidth={2.4} />
          </Pressable>
        )}
      </View>
      <View style={cl.track} accessibilityLabel={given ? `${done} of ${given} homework done` : 'No homework given yet'}>
        <View style={[cl.fill, { width: `${pct}%` }]} />
      </View>

      {/* Action */}
      <Pressable onPress={() => onGive(s.assignmentId)} accessibilityRole="button" accessibilityLabel={`Give homework to ${s.studentName}`}
        style={({ pressed }) => [cl.give, pressed && { opacity: 0.85 }]}>
        <Plus size={17} color={T.white} strokeWidth={2.6} />
        <Text style={cl.giveText} numberOfLines={1}>Give homework</Text>
      </Pressable>
    </View>
  );
}

const cl = StyleSheet.create({
  count: { fontFamily: F.semi, fontSize: 13, color: T.dim, marginBottom: -4 },
  card: { ...CARD, padding: SPACING.md },
  top: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  avatar: { width: 46, height: 46, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  avatarText: { fontFamily: F.xbold, fontSize: 16 },
  name: { fontFamily: F.bold, fontSize: 17, color: T.ink },
  sub: { fontFamily: F.reg, fontSize: 13, color: T.soft, marginTop: 1 },
  room: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: T.yellowSoft, borderWidth: 1, borderColor: T.yellowEdge },
  noRoom: { fontFamily: F.med, fontSize: 12, color: T.dim },

  next: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: SPACING.md, padding: 12, borderRadius: 14, backgroundColor: T.violetSoft },
  nextNone: { backgroundColor: T.fill },
  nextEyebrow: { ...EYEBROW, fontSize: 10, color: T.dim },
  nextText: { fontFamily: F.bold, fontSize: 15, color: T.ink, marginTop: 1 },
  move: { flexDirection: 'row', alignItems: 'center', gap: 4, height: 30, paddingHorizontal: 10, borderRadius: RADIUS.full, backgroundColor: T.card },
  moveText: { fontFamily: F.bold, fontSize: 12, color: T.violet },

  hwRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginTop: SPACING.md },
  hwLabel: { fontFamily: F.bold, fontSize: 14, color: T.ink },
  hwCount: { fontFamily: F.med, fontSize: 13, color: T.soft },
  overdue: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: RADIUS.full, backgroundColor: T.redSoft },
  overdueText: { fontFamily: F.bold, fontSize: 12, color: T.red },
  track: { height: 8, borderRadius: 4, backgroundColor: T.fill, marginTop: 8, overflow: 'hidden' },
  fill: { height: 8, borderRadius: 4, backgroundColor: T.green },

  seeAll: { flexDirection: 'row', alignItems: 'center', gap: 2, marginLeft: 'auto' },
  seeAllText: { fontFamily: F.bold, fontSize: 13, color: T.ink },
  give: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, height: 46, marginTop: SPACING.md, borderRadius: 12, backgroundColor: T.black },
  giveText: { fontFamily: F.bold, fontSize: 15, color: T.white },

  empty: { ...CARD, padding: SPACING.lg, alignItems: 'center' },
  emptyTitle: { fontFamily: F.bold, fontSize: 16, color: T.ink },
  emptyText: { fontFamily: F.reg, fontSize: 14, color: T.soft, marginTop: 4, textAlign: 'center' },
});
