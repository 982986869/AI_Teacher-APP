// src/screens/teacher/TeacherCalendarTab.js
// The teacher's month: exactly the lessons the admin's Schedule Call shows for this
// teacher (GET /api/teaching/calendar), on the same six-week Sunday-first grid. Tap a day
// to see its classes; each one that is still on can be joined (from 10 min before) and
// rescheduled — any time, even a missed one.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { View, Text, StyleSheet, Pressable, ActivityIndicator, Linking } from 'react-native';
import { ChevronLeft, ChevronRight, CalendarClock, Video, Repeat, History } from 'lucide-react-native';
import { getTeacherCalendar } from '../../api/teachingApi';
import { SPACING, RADIUS } from '../../theme/designSystem';
import { T, F, CARD } from './teacherTheme';
import { timeIST, istKey, lessonState } from './teacherTime';
import { WEEKDAYS, monthOf, addMonths, monthTitle, dayTitle, monthGrid, gridRange, lessonsByDay, lessonTone } from './teacherCalendar';

const TONE_DOT = { on: T.violet, over: T.dim, done: T.dim, cancelled: T.red };

// now: the screen's clock · refreshKey: bump to reload · onReschedule(lesson)
export default function TeacherCalendarTab({ now, refreshKey = 0, onReschedule }) {
  const [month, setMonth] = useState(() => monthOf(now));
  const [selected, setSelected] = useState(() => istKey(now));
  const [lessons, setLessons] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (ym) => {
    setLoading(true);
    try {
      const { from, to } = gridRange(ym);
      setLessons(await getTeacherCalendar(from, to));
      setError(null);
    } catch (e) {
      setError(e?.response?.data?.error || e?.message || 'Could not load your calendar.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(month); }, [month, refreshKey, load]);

  const grid = useMemo(() => monthGrid(month), [month]);
  const byDay = useMemo(() => lessonsByDay(lessons || []), [lessons]);
  const today = istKey(now);
  const dayLessons = byDay[selected] || [];

  const go = (n) => {
    const ym = addMonths(month, n);
    setMonth(ym);
    // Keep a selected day in the month being looked at: today if it is there, else the 1st.
    setSelected(today.slice(0, 7) === ym ? today : `${ym}-01`);
  };
  const goToday = () => { setMonth(monthOf(now)); setSelected(today); };

  return (
    <View>
      {/* Month header */}
      <View style={c.head}>
        <Pressable onPress={() => go(-1)} hitSlop={8} accessibilityRole="button" accessibilityLabel="Previous month" style={c.nav}>
          <ChevronLeft size={18} color={T.ink} strokeWidth={2.4} />
        </Pressable>
        <Text style={c.month} accessibilityRole="header">{monthTitle(month)}</Text>
        <Pressable onPress={() => go(1)} hitSlop={8} accessibilityRole="button" accessibilityLabel="Next month" style={c.nav}>
          <ChevronRight size={18} color={T.ink} strokeWidth={2.4} />
        </Pressable>
        {(month !== today.slice(0, 7) || selected !== today) && (
          <Pressable onPress={goToday} hitSlop={6} accessibilityRole="button" style={c.todayBtn}>
            <Text style={c.todayBtnText}>Today</Text>
          </Pressable>
        )}
        {loading && lessons && <ActivityIndicator size="small" color={T.dim} style={{ marginLeft: 8 }} />}
      </View>

      {error && (
        <View style={c.error}>
          <Text style={c.errorText}>{error}</Text>
          <Pressable onPress={() => load(month)} style={c.retry} accessibilityRole="button"><Text style={c.retryText}>Try again</Text></Pressable>
        </View>
      )}

      {/* The grid */}
      <View style={c.card}>
        <View style={c.weekRow}>
          {WEEKDAYS.map((d) => <Text key={d} style={c.weekday}>{d}</Text>)}
        </View>
        {!lessons && !error ? (
          <View style={c.gridLoading}><ActivityIndicator color={T.ink} /></View>
        ) : (
          <View style={c.grid}>
            {grid.map((d) => {
              const list = byDay[d.key] || [];
              const on = d.key === selected;
              const isToday = d.key === today;
              const live = list.filter((l) => lessonTone(l, now) !== 'cancelled').length;
              return (
                <Pressable key={d.key} onPress={() => setSelected(d.key)}
                  accessibilityRole="button" accessibilityState={{ selected: on }}
                  accessibilityLabel={`${dayTitle(d.key)}${list.length ? `, ${live} class${live === 1 ? '' : 'es'}` : ', no classes'}`}
                  style={c.cell}>
                  <View style={[c.dayCircle, isToday && c.dayToday, on && c.dayOn]}>
                    <Text style={[c.dayNum, !d.inMonth && c.dayOut, on && c.dayNumOn]}>{d.day}</Text>
                  </View>
                  <View style={c.dots}>
                    {list.slice(0, 3).map((l) => (
                      <View key={l.id} style={[c.dot, { backgroundColor: TONE_DOT[lessonTone(l, now)] }]} />
                    ))}
                  </View>
                </Pressable>
              );
            })}
          </View>
        )}
        <View style={c.legend}>
          <Legend color={T.violet} label="Booked" />
          <Legend color={T.dim} label="Done" />
          <Legend color={T.red} label="Cancelled" />
        </View>
      </View>

      {/* The selected day */}
      <Text style={c.dayTitle}>{dayTitle(selected)}{selected === today ? ' · Today' : ''}</Text>
      <View style={c.card}>
        {!dayLessons.length && <Text style={c.empty}>{lessons ? 'No classes this day.' : ' '}</Text>}
        {dayLessons.map((l, i) => <LessonRow key={l.id} lesson={l} now={now} last={i === dayLessons.length - 1} onReschedule={onReschedule} />)}
      </View>
      <Text style={c.hint}>This is the same calendar the admin sees. Moving a class emails the student and their parents.</Text>
    </View>
  );
}

function LessonRow({ lesson: l, now, last, onReschedule }) {
  const tone = lessonTone(l, now);
  const state = lessonState(l, now);
  const canJoin = tone === 'on' && state === 'joinable' && !!l.roomLink;
  const name = l.studentName || l.title || 'Class';
  const tags = [
    tone === 'cancelled' && 'Cancelled',
    tone === 'done' && 'Done',
    tone === 'over' && 'Not marked done',
    l.repeating && 'Weekly',
    l.movedAt && 'Moved',
  ].filter(Boolean);
  return (
    <View style={[c.row, last && c.rowLast]}>
      <View style={c.rowTimeBox}>
        <Text style={[c.rowTime, tone === 'cancelled' && c.struck, tone !== 'on' && c.muted]}>{timeIST(l.startsAt)}</Text>
        <Text style={c.rowEnd}>{timeIST(l.endsAt)}</Text>
      </View>
      <View style={c.rowMain}>
        <Text style={[c.rowTitle, tone === 'cancelled' && c.struck, tone !== 'on' && c.muted]} numberOfLines={2}>{name}</Text>
        <Text style={c.rowSub} numberOfLines={1}>{[l.subject, l.classLevel && `Class ${l.classLevel}`].filter(Boolean).join(' · ')}</Text>
        {!!tags.length && (
          <View style={c.tags}>
            {tags.map((t) => (
              <View key={t} style={[c.tag, t === 'Cancelled' && c.tagRed]}>
                {t === 'Weekly' && <Repeat size={11} color={T.soft} strokeWidth={2.4} />}
                {t === 'Moved' && <History size={11} color={T.soft} strokeWidth={2.4} />}
                <Text style={[c.tagText, t === 'Cancelled' && { color: T.red }]}>{t}</Text>
              </View>
            ))}
          </View>
        )}
      </View>
      <View style={c.actions}>
        {canJoin && (
          <Pressable onPress={() => Linking.openURL(l.roomLink).catch(() => {})} accessibilityRole="button" accessibilityLabel={`Join the class with ${name}`}
            style={({ pressed }) => [c.join, pressed && { opacity: 0.85 }]}>
            <Video size={14} color={T.white} strokeWidth={2.4} />
            <Text style={c.joinText}>Join</Text>
          </Pressable>
        )}
        {l.canReschedule && (
          <Pressable onPress={() => onReschedule && onReschedule(l)} accessibilityRole="button" accessibilityLabel={`Reschedule the class with ${name}`}
            style={({ pressed }) => [c.move, pressed && { opacity: 0.7 }]}>
            <CalendarClock size={14} color={T.ink} strokeWidth={2.4} />
            <Text style={c.moveText}>Move</Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

function Legend({ color, label }) {
  return (
    <View style={c.legendItem}>
      <View style={[c.dot, { backgroundColor: color }]} />
      <Text style={c.legendText}>{label}</Text>
    </View>
  );
}

const c = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm, marginBottom: SPACING.sm },
  nav: { width: 34, height: 34, borderRadius: 17, backgroundColor: T.card, borderWidth: 1, borderColor: T.edge, alignItems: 'center', justifyContent: 'center' },
  month: { fontFamily: F.xbold, fontSize: 18, color: T.ink, minWidth: 150, textAlign: 'center' },
  todayBtn: { marginLeft: 'auto', height: 30, paddingHorizontal: 12, borderRadius: RADIUS.full, backgroundColor: T.black, justifyContent: 'center' },
  todayBtnText: { fontFamily: F.bold, fontSize: 13, color: T.white },

  card: { ...CARD, paddingHorizontal: SPACING.sm + 2, paddingVertical: SPACING.sm, marginBottom: SPACING.md },
  weekRow: { flexDirection: 'row', paddingBottom: 4 },
  weekday: { width: `${100 / 7}%`, textAlign: 'center', fontFamily: F.semi, fontSize: 12, color: T.dim },
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  gridLoading: { height: 6 * 48, alignItems: 'center', justifyContent: 'center' },
  cell: { width: `${100 / 7}%`, height: 48, alignItems: 'center', justifyContent: 'center' },
  dayCircle: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  dayToday: { borderWidth: 1.5, borderColor: T.ink },
  dayOn: { backgroundColor: T.black, borderColor: T.black },
  dayNum: { fontFamily: F.bold, fontSize: 14, color: T.ink },
  dayNumOn: { color: T.white },
  dayOut: { color: T.dim, fontFamily: F.reg },
  dots: { flexDirection: 'row', gap: 3, height: 5, marginTop: 2 },
  dot: { width: 5, height: 5, borderRadius: 3 },
  legend: { flexDirection: 'row', gap: SPACING.md, justifyContent: 'center', paddingTop: SPACING.sm, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: T.edge, marginTop: 4 },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  legendText: { fontFamily: F.med, fontSize: 12, color: T.soft },

  dayTitle: { fontFamily: F.xbold, fontSize: 17, color: T.ink, marginBottom: SPACING.sm },
  empty: { fontFamily: F.med, fontSize: 14, color: T.soft, paddingVertical: SPACING.md, paddingHorizontal: 6 },
  hint: { fontFamily: F.reg, fontSize: 12, color: T.dim, marginBottom: SPACING.lg },

  row: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm + 2, paddingVertical: SPACING.sm + 4, paddingHorizontal: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: T.edge },
  rowLast: { borderBottomWidth: 0 },
  rowTimeBox: { width: 70 },
  rowTime: { fontFamily: F.bold, fontSize: 14, color: T.ink },
  rowEnd: { fontFamily: F.reg, fontSize: 12, color: T.dim, marginTop: 1 },
  rowMain: { flex: 1, minWidth: 0 },
  rowTitle: { fontFamily: F.semi, fontSize: 15, color: T.ink },
  rowSub: { fontFamily: F.reg, fontSize: 13, color: T.soft, marginTop: 1 },
  muted: { color: T.dim },
  struck: { textDecorationLine: 'line-through' },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 5, marginTop: 5 },
  tag: { flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: 7, paddingVertical: 2, borderRadius: RADIUS.full, backgroundColor: T.fill },
  tagRed: { backgroundColor: T.redSoft },
  tagText: { fontFamily: F.semi, fontSize: 11, color: T.soft },
  actions: { alignItems: 'flex-end', gap: 6 },
  join: { flexDirection: 'row', alignItems: 'center', gap: 5, height: 32, paddingHorizontal: 12, borderRadius: RADIUS.full, backgroundColor: T.black },
  joinText: { fontFamily: F.bold, fontSize: 13, color: T.white },
  move: { flexDirection: 'row', alignItems: 'center', gap: 5, height: 32, paddingHorizontal: 12, borderRadius: RADIUS.full, backgroundColor: T.card, borderWidth: 1, borderColor: T.edge },
  moveText: { fontFamily: F.bold, fontSize: 13, color: T.ink },

  error: { backgroundColor: T.redSoft, borderRadius: RADIUS.md, padding: SPACING.md, marginBottom: SPACING.md },
  errorText: { fontFamily: F.med, fontSize: 14, color: T.red },
  retry: { alignSelf: 'flex-start', marginTop: SPACING.sm, paddingVertical: 6, paddingHorizontal: 12, borderRadius: RADIUS.full, backgroundColor: T.black },
  retryText: { fontFamily: F.bold, fontSize: 13, color: T.white },
});
