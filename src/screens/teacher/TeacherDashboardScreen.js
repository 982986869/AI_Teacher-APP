// src/screens/teacher/TeacherDashboardScreen.js
// The human teacher's app: Home (next lesson with Join, today, my students with each
// pair's permanent room link, this week), Calendar (the month the admin's Schedule Call
// shows for this teacher), Homework (give / edit / see) and My class. Teachers only — an
// admin makes the account a teacher; AppNavigator routes role 'teacher' here.
// Data: GET /api/teaching/dashboard, /api/teaching/calendar.
//
// Reschedule (from Home, Calendar or My class) moves the lesson straight away and the
// server emails the student and their parents (POST /api/teaching/lessons/:id/reschedule).
//
// Times are India time (teacherTime.js).
import React, { useCallback, useEffect, useState } from 'react';
import {
  View, Text, StyleSheet, ScrollView, RefreshControl, Pressable, Linking, Share, ActivityIndicator, StatusBar,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFonts } from '@expo-google-fonts/space-grotesk';
import { Video, CalendarDays, Users, Clock, Link2, LogOut, CalendarClock } from 'lucide-react-native';
import { useAuth } from '../../context/AuthContext';
import { getTeacherDashboard, getTeacherHomework, getMyClass, getTeacherCalendar, rescheduleLesson } from '../../api/teachingApi';
import TeacherHomeworkTab from './TeacherHomeworkTab';
import TeacherClassTab from './TeacherClassTab';
import TeacherCalendarTab from './TeacherCalendarTab';
import HomeworkSheet from './HomeworkSheet';
import RescheduleSheet from './RescheduleSheet';
import { DAYS_AHEAD } from './reschedule';
import { SPACING, RADIUS } from '../../theme/designSystem';
import { T, F, CARD, TEACHER_FONTS } from './teacherTheme';

import { timeIST, dateIST, longDateIST, greeting, lessonState, whenText, istKey, addDaysKey } from './teacherTime';

const TICK_MS = 20 * 1000;

const openRoom = (link) => { if (link) Linking.openURL(link).catch(() => {}); };
const shareRoom = (link, who) => { if (link) Share.share({ message: link, title: `Room · ${who}` }).catch(() => {}); };
// "Science · Class 9", leaving out whichever is unknown.
const subLine = (subject, classLevel) => [subject, classLevel ? `Class ${classLevel}` : null].filter(Boolean).join(' · ');

const TABS = [['home', 'Home'], ['calendar', 'Calendar'], ['homework', 'Homework'], ['class', 'My class']];

export default function TeacherDashboardScreen() {
  const { user, signOut } = useAuth();
  // The app theme's face (Space Grotesk) — loaded here; see teacherTheme.js.
  const [fontsReady, fontError] = useFonts(TEACHER_FONTS);
  const [tab, setTab] = useState('home');
  const [data, setData] = useState(null);           // dashboard (Home)
  const [homework, setHomework] = useState(null);   // the teacher's homework
  const [klass, setKlass] = useState(null);         // My class rows
  const [error, setError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [hwFilter, setHwFilter] = useState(null);   // an assignmentId, or all
  const [sheet, setSheet] = useState(null);         // { item } to edit, { preset } to give
  const [toast, setToast] = useState(null);
  const [resched, setResched] = useState(null);     // { assignmentId?, lessonId?, lesson? } while the Reschedule sheet is open
  const [reschedLessons, setReschedLessons] = useState([]); // the next DAYS_AHEAD days, for the sheet
  const [reschedLoading, setReschedLoading] = useState(false);
  const [calKey, setCalKey] = useState(0);          // bump to reload the Calendar tab

  // Each tab loads what it shows; a pull refreshes the open tab. (Calendar loads itself.)
  const load = useCallback(async (which, pull = false) => {
    if (pull) setRefreshing(true);
    try {
      if (which === 'home') setData(await getTeacherDashboard());
      else {
        const [hw, cls] = await Promise.all([getTeacherHomework(), getMyClass()]);
        setHomework(hw); setKlass(cls);
      }
      setError(null);
    } catch (e) {
      setError(e?.response?.data?.error || e?.message || 'Could not load this page.');
    } finally {
      setRefreshing(false);
      setNow(Date.now());
    }
  }, []);

  useEffect(() => { if (tab !== 'calendar') load(tab); }, [tab, load]);
  // Keep "in 25 minutes" and Join honest without reloading.
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), TICK_MS); return () => clearInterval(t); }, []);
  // When the next lesson ends, fetch again so the card moves on to the one after it.
  useEffect(() => {
    if (tab !== 'home' || !data?.next) return undefined;
    const ms = new Date(data.next.endsAt).getTime() - Date.now() + 1500;
    if (ms <= 0 || ms > 6 * 3600000) return undefined;
    const t = setTimeout(() => load('home'), ms);
    return () => clearTimeout(t);
  }, [tab, data, load]);
  useEffect(() => { if (!toast) return undefined; const t = setTimeout(() => setToast(null), 2600); return () => clearTimeout(t); }, [toast]);

  const firstName = String(user?.name || '').trim().split(/\s+/)[0] || 'Teacher';
  // The pairs, for the homework form and filter (My class rows, else the dashboard's).
  const students = klass || (data ? data.students : []);
  const loaded = tab === 'home' ? !!data : tab === 'calendar' ? true : !!homework && !!klass;

  // Reschedule works from any tab. The sheet needs the teacher's lessons for the next
  // DAYS_AHEAD days (its class list and its busy times) — the same calendar rows — plus the
  // lesson it was opened on, which may be outside that window (a missed one, or a later one).
  const openReschedule = async (preset = {}) => {
    setResched(preset);
    setReschedLoading(true);
    try {
      const today = istKey(Date.now());
      let list = await getTeacherCalendar(today, addDaysKey(today, DAYS_AHEAD - 1));
      if (preset.lesson && !list.some((l) => l.id === preset.lesson.id)) list = [...list, preset.lesson];
      setReschedLessons(list);
      if (!klass && !data) { try { setData(await getTeacherDashboard()); } catch { /* the sheet shows no students */ } }
    } catch {
      setReschedLessons(preset.lesson ? [preset.lesson] : []);
    } finally {
      setReschedLoading(false);
    }
  };
  // Saved on the server; the student has been emailed. Refresh what shows the old time.
  const onRescheduled = (result, { studentName } = {}) => {
    const mailed = result?.mail?.queued;
    setToast(mailed ? `Class moved. ${studentName || 'The student'} has been emailed.` : 'Class moved.');
    if (data) load('home');
    if (klass) load('homework');
    setCalKey((k) => k + 1);
  };

  const onSaved = (_item, what) => {
    setToast({ deleted: 'Homework deleted', edited: 'Changes saved', checked: 'Marked checked', unchecked: 'Check removed' }[what] || 'Homework given');
    load('homework');
  };

  // Until the font is in, draw only the page colour and a spinner (a fallback face would
  // flash and then reflow). If loading fails, go on with the system face.
  if (!fontsReady && !fontError) {
    return <View style={[st.safe, st.center]}><ActivityIndicator color={T.ink} /></View>;
  }

  return (
    <SafeAreaView style={st.safe} edges={['top']}>
      <StatusBar barStyle="dark-content" backgroundColor={T.page} />
      <View style={st.top}>
        <View style={{ flex: 1 }}>
          <Text style={st.hello}>{greeting(now)}, {firstName}</Text>
          <Text style={st.date}>{longDateIST(now)}</Text>
        </View>
        <Pressable onPress={signOut} hitSlop={10} accessibilityRole="button" accessibilityLabel="Log out" style={st.logout}>
          <LogOut size={18} color={T.soft} strokeWidth={2.2} />
        </Pressable>
      </View>

      <View style={st.tabs} accessibilityRole="tablist">
        {TABS.map(([key, label]) => {
          const on = tab === key;
          return (
            <Pressable key={key} onPress={() => { setError(null); setTab(key); }} accessibilityRole="tab" accessibilityState={{ selected: on }}
              style={[st.tab, on && st.tabOn]}>
              {/* One line, shrinking to fit rather than cutting off — and capped so a large
                  phone font setting can't push "My class" out of its pill. */}
              <Text style={[st.tabText, on && st.tabTextOn]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75} maxFontSizeMultiplier={1.2}>{label}</Text>
            </Pressable>
          );
        })}
      </View>

      {!loaded && !error ? (
        <View style={st.center}><ActivityIndicator color={T.ink} /></View>
      ) : (
        <ScrollView
          contentContainerStyle={st.scroll}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => (tab === 'calendar' ? setCalKey((k) => k + 1) : load(tab === 'home' ? 'home' : 'homework', true))} />}
          showsVerticalScrollIndicator={false}
        >
          {error && (
            <View style={st.error}>
              <Text style={st.errorText}>{error}</Text>
              <Pressable onPress={() => load(tab)} style={st.retry} accessibilityRole="button"><Text style={st.retryText}>Try again</Text></Pressable>
            </View>
          )}
          {tab === 'home' && data && (
            <>
              <NextLesson lesson={data.next} now={now} onReschedule={(l) => openReschedule({ lessonId: l.id, lesson: l })} />
              <TodayList lessons={data.today} now={now} onReschedule={() => openReschedule()} />
              <MyStudents students={data.students} now={now} />
              <ThisWeek week={data.week} />
            </>
          )}
          {tab === 'calendar' && (
            <TeacherCalendarTab now={now} refreshKey={calKey} onReschedule={(l) => openReschedule({ lessonId: l.id, lesson: l })} />
          )}
          {tab === 'homework' && homework && klass && (
            <TeacherHomeworkTab
              homework={homework} students={klass} filter={hwFilter} onFilter={setHwFilter} now={now}
              onGive={(preset) => setSheet({ preset })} onEdit={(item) => setSheet({ item })}
            />
          )}
          {tab === 'class' && klass && (
            <TeacherClassTab
              students={klass} now={now}
              onGive={(preset) => setSheet({ preset })}
              onReschedule={(assignmentId) => openReschedule({ assignmentId })}
              onSeeHomework={(id) => { setHwFilter(id); setTab('homework'); }}
            />
          )}
        </ScrollView>
      )}

      <HomeworkSheet
        visible={!!sheet} onClose={() => setSheet(null)} onSaved={onSaved}
        students={students} item={sheet?.item || null} presetAssignmentId={sheet?.preset || null}
      />
      <RescheduleSheet
        visible={!!resched} onClose={() => setResched(null)}
        onSubmit={({ lessonId, startsAt, reason }) => rescheduleLesson(lessonId, { startsAt, reason })}
        onDone={onRescheduled}
        students={students} lessons={reschedLessons} loading={reschedLoading}
        presetAssignmentId={resched?.assignmentId || null} presetLessonId={resched?.lessonId || null}
      />
      {!!toast && (
        <View style={st.toast} pointerEvents="none" accessibilityLiveRegion="polite">
          <Text style={st.toastText}>{toast}</Text>
        </View>
      )}
    </SafeAreaView>
  );
}

// ── 1. Next lesson ─────────────────────────────────────────────────────────────────
function NextLesson({ lesson, now, onReschedule }) {
  if (!lesson) {
    return (
      <View style={[st.hero, st.heroEmpty]}>
        <Text style={st.heroKicker}>NEXT LESSON</Text>
        <Text style={st.heroEmptyText}>No lessons booked yet.</Text>
      </View>
    );
  }
  const state = lessonState(lesson, now);
  const live = state === 'joinable';
  const name = lesson.studentName || lesson.title || 'Class';
  return (
    <View style={st.hero} accessibilityLabel={`Next lesson: ${name}, ${lesson.subject}, ${whenText(lesson, now)}`}>
      <View style={st.heroHead}>
        <Text style={st.heroKicker}>NEXT LESSON</Text>
        <View style={[st.whenPill, live && st.whenPillLive]}>
          <Text style={[st.whenText, live && st.whenTextLive]}>{whenText(lesson, now)}</Text>
        </View>
      </View>
      <Text style={st.heroName} numberOfLines={2}>{name}</Text>
      <Text style={st.heroSub}>{subLine(lesson.subject, lesson.classLevel)}</Text>
      <View style={st.heroTime}>
        <Clock size={15} color={T.heroInk} strokeWidth={2.4} />
        <Text style={st.heroTimeText}>{timeIST(lesson.startsAt)} – {timeIST(lesson.endsAt)}</Text>
      </View>
      <JoinButton lesson={lesson} state={state} big />
      {/* No cut-off: until it is over, the next lesson can be moved. */}
      {state !== 'over' && lesson.canReschedule !== false && (
        <Pressable onPress={() => onReschedule(lesson)} hitSlop={6} accessibilityRole="button"
          accessibilityLabel={`Reschedule the class with ${name}`}
          style={({ pressed }) => [st.heroMove, pressed && { opacity: 0.6 }]}>
          <CalendarClock size={16} color={T.heroInk} strokeWidth={2.4} />
          <Text style={st.heroMoveText}>Reschedule this class</Text>
        </Pressable>
      )}
    </View>
  );
}

function JoinButton({ lesson, state, big = false }) {
  const live = state === 'joinable' && !!lesson.roomLink;
  let label = 'Join';
  if (!lesson.roomLink) label = 'No room link';
  else if (state === 'upcoming') label = big ? `Join opens at ${timeIST(lesson.joinOpensAt)}` : 'Join';
  else if (state === 'over') label = 'Ended';
  return (
    <Pressable
      onPress={() => live && openRoom(lesson.roomLink)}
      disabled={!live}
      accessibilityRole="button"
      accessibilityState={{ disabled: !live }}
      accessibilityLabel={live ? `Join the lesson with ${lesson.studentName}` : label}
      style={({ pressed }) => [big ? st.joinBig : st.joinSmall, live ? st.joinOn : big ? st.joinBigOff : st.joinOff, pressed && live && { opacity: 0.85 }]}
    >
      {live && <Video size={big ? 18 : 14} color={T.white} strokeWidth={2.4} />}
      <Text style={[big ? st.joinBigText : st.joinSmallText, live ? st.joinOnText : big ? st.joinBigOffText : st.joinOffText]}>{label}</Text>
    </Pressable>
  );
}

// ── 2. Today ────────────────────────────────────────────────────────────────────────
function TodayList({ lessons, now, onReschedule }) {
  return (
    <Section title="Today" icon={CalendarDays} count={lessons.length} action={{ label: 'Reschedule', icon: CalendarClock, onPress: onReschedule }}>
      {!lessons.length && <Text style={st.empty}>No lessons today.</Text>}
      {lessons.map((l, i) => {
        const state = lessonState(l, now);
        return (
          <View key={l.id} style={[st.row, state === 'over' && st.rowOver, i === lessons.length - 1 && st.rowLast]}>
            <Text style={[st.rowTime, state === 'over' && st.muted]}>{timeIST(l.startsAt)}</Text>
            <View style={st.rowMain}>
              <Text style={[st.rowTitle, state === 'over' && st.muted]} numberOfLines={2}>{l.studentName || l.title}</Text>
              <Text style={st.rowSub} numberOfLines={1}>{l.subject}{state === 'over' ? ' · done' : ''}</Text>
            </View>
            {state !== 'over' && <JoinButton lesson={l} state={state} />}
          </View>
        );
      })}
    </Section>
  );
}

// ── 3. My students ──────────────────────────────────────────────────────────────────
function MyStudents({ students, now }) {
  return (
    <Section title="My students" icon={Users} count={students.length}>
      {!students.length && <Text style={st.empty}>No students assigned to you yet.</Text>}
      {students.map((s, i) => (
        <View key={s.assignmentId} style={[st.row, i === students.length - 1 && st.rowLast]}>
          <View style={st.rowMain}>
            <Text style={st.rowTitle} numberOfLines={2}>{s.studentName}</Text>
            <Text style={st.rowSub} numberOfLines={1}>{subLine(s.subject, s.classLevel)}</Text>
            <Text style={st.rowNext} numberOfLines={2}>
              {s.nextLessonAt ? `Next: ${whenText({ startsAt: s.nextLessonAt }, now)}` : 'No lesson booked'}
            </Text>
            {/* The link in full, not only behind a button. A teacher reads it out, puts
                it in a message, or types it into a laptop — and a long-press on a
                button nobody knows to long-press is not a way to find it.
                selectable gives native copy with no extra dependency. */}
            {!!s.roomLink && (
              <Text style={st.rowLink} selectable numberOfLines={1} ellipsizeMode="middle">
                {String(s.roomLink).replace(/^https?:\/\//, '')}
              </Text>
            )}
          </View>
          {s.roomLink ? (
            <Pressable
              onPress={() => openRoom(s.roomLink)}
              onLongPress={() => shareRoom(s.roomLink, s.studentName)}
              accessibilityRole="link"
              accessibilityLabel={`Open the room for ${s.studentName}. Long press to share or copy the link.`}
              style={({ pressed }) => [st.room, pressed && { opacity: 0.7 }]}
            >
              <Link2 size={14} color={T.ink} strokeWidth={2.4} />
              <Text style={st.roomText}>Room</Text>
            </Pressable>
          ) : <Text style={st.rowSub}>No room yet</Text>}
        </View>
      ))}
      {students.some((s) => s.roomLink) && <Text style={st.hint}>Each student&apos;s room link never changes — long-press the link to copy it, or long-press Room to share.</Text>}
    </Section>
  );
}

// ── 4. This week ────────────────────────────────────────────────────────────────────
function ThisWeek({ week }) {
  return (
    <Section title="This week" icon={CalendarDays}>
      {week.map((d, i) => (
        <View key={d.date} style={[st.weekRow, i === week.length - 1 && st.rowLast]}>
          <View style={st.weekDay}>
            <Text style={st.weekLabel}>{d.label}</Text>
            <Text style={st.weekDate}>{dateIST(`${d.date}T06:30:00Z`)}</Text>
          </View>
          <Text style={[st.weekLessons, !d.lessons.length && st.muted]} numberOfLines={3}>
            {d.lessons.length ? d.lessons.map((l) => `${timeIST(l.startsAt)} ${l.studentName || l.title}`).join('  ·  ') : 'Free'}
          </Text>
        </View>
      ))}
    </Section>
  );
}

function Section({ title, icon: Icon, count, action, children }) {
  return (
    <View style={st.section}>
      <View style={st.sectionHead}>
        {Icon && <Icon size={16} color={T.ink} strokeWidth={2.4} />}
        <Text style={st.sectionTitle}>{title}</Text>
        {count != null && <Text style={st.sectionCount}>{count}</Text>}
        {action && (
          <Pressable onPress={action.onPress} hitSlop={8} accessibilityRole="button" accessibilityLabel={action.label}
            style={({ pressed }) => [st.sectionAction, pressed && { opacity: 0.7 }]}>
            {action.icon && <action.icon size={14} color={T.ink} strokeWidth={2.4} />}
            <Text style={st.sectionActionText}>{action.label}</Text>
          </Pressable>
        )}
      </View>
      <View style={st.card}>{children}</View>
    </View>
  );
}

const st = StyleSheet.create({
  safe: { flex: 1, backgroundColor: T.page },
  top: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: SPACING.md + 4, paddingTop: SPACING.sm, paddingBottom: SPACING.md, backgroundColor: T.page },
  tabs: { flexDirection: 'row', marginHorizontal: SPACING.md + 4, marginBottom: SPACING.md, padding: 4, borderRadius: RADIUS.full, backgroundColor: T.fill },
  tab: { flex: 1, height: 40, paddingHorizontal: 6, borderRadius: RADIUS.full, alignItems: 'center', justifyContent: 'center' },
  tabOn: { backgroundColor: T.black },
  tabText: { fontFamily: F.bold, fontSize: 14, color: T.soft },
  tabTextOn: { color: T.white },
  toast: { position: 'absolute', left: SPACING.lg, right: SPACING.lg, bottom: SPACING.xl, backgroundColor: T.black, borderRadius: RADIUS.md, paddingVertical: 12, paddingHorizontal: SPACING.md, alignItems: 'center' },
  toastText: { fontFamily: F.bold, fontSize: 14, color: T.white },
  hello: { fontFamily: F.xbold, fontSize: 23, color: T.ink },
  date: { fontFamily: F.med, fontSize: 14, color: T.soft, marginTop: 2 },
  logout: { width: 38, height: 38, borderRadius: 19, backgroundColor: T.card, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: T.edge },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  scroll: { paddingHorizontal: SPACING.md + 4, paddingBottom: SPACING.xxl },

  // Home's hero: flat #FFBA07, radius 24, violet-tinted shadow, black CTA.
  hero: {
    backgroundColor: T.hero, borderRadius: 24, padding: 18, marginBottom: SPACING.lg,
    shadowColor: T.ink, shadowOpacity: 0.1, shadowRadius: 16, shadowOffset: { width: 0, height: 6 }, elevation: 4,
  },
  heroEmpty: { ...CARD, borderRadius: 24, shadowColor: CARD.shadowColor, shadowOpacity: CARD.shadowOpacity, shadowRadius: CARD.shadowRadius, shadowOffset: CARD.shadowOffset, elevation: CARD.elevation },
  heroHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: SPACING.sm },
  heroKicker: { fontFamily: F.bold, fontSize: 11, letterSpacing: 1.1, color: T.heroInk, backgroundColor: T.heroChip, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 100, overflow: 'hidden' },
  heroEmptyText: { fontFamily: F.med, fontSize: 15, color: T.soft, marginTop: 4 },
  whenPill: { backgroundColor: T.heroChip, borderRadius: RADIUS.full, paddingHorizontal: 10, paddingVertical: 4 },
  whenPillLive: { backgroundColor: T.black },
  whenText: { fontFamily: F.bold, fontSize: 13, color: T.heroInk },
  whenTextLive: { color: T.white },
  heroName: { fontFamily: F.xbold, fontSize: 24, color: T.heroInk, lineHeight: 30 },
  heroSub: { fontFamily: F.semi, fontSize: 15, color: T.heroInk, opacity: 0.75, marginTop: 2 },
  heroTime: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: SPACING.sm + 2, marginBottom: SPACING.md },
  heroTimeText: { fontFamily: F.bold, fontSize: 15, color: T.heroInk },
  heroMove: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, marginTop: SPACING.sm + 4, paddingVertical: 4 },
  heroMoveText: { fontFamily: F.bold, fontSize: 14, color: T.heroInk },

  joinBig: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, height: 46, borderRadius: 12 },
  joinBigOff: { backgroundColor: 'rgba(255,255,255,0.55)' },
  joinBigOffText: { color: 'rgba(0,0,0,0.6)' },
  joinSmall: { flexDirection: 'row', alignItems: 'center', gap: 5, height: 34, paddingHorizontal: 14, borderRadius: RADIUS.full },
  joinOn: { backgroundColor: T.black },
  joinOff: { backgroundColor: T.fill, borderWidth: 1, borderColor: T.edge },
  joinBigText: { fontFamily: F.bold, fontSize: 16 },
  joinSmallText: { fontFamily: F.bold, fontSize: 13 },
  joinOnText: { color: T.white },
  joinOffText: { color: T.dim },

  section: { marginBottom: SPACING.lg },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: SPACING.sm },
  sectionTitle: { fontFamily: F.xbold, fontSize: 17, color: T.ink },
  sectionCount: { fontFamily: F.semi, fontSize: 13, color: T.dim },
  sectionAction: { flexDirection: 'row', alignItems: 'center', gap: 5, marginLeft: 'auto', height: 30, paddingHorizontal: 12, borderRadius: RADIUS.full, backgroundColor: T.card, borderWidth: 1, borderColor: T.edge },
  sectionActionText: { fontFamily: F.bold, fontSize: 13, color: T.ink },
  card: { ...CARD, paddingHorizontal: SPACING.md, paddingVertical: 4 },
  empty: { fontFamily: F.med, fontSize: 14, color: T.soft, paddingVertical: SPACING.md },
  hint: { fontFamily: F.reg, fontSize: 12, color: T.dim, paddingBottom: SPACING.sm + 2, paddingTop: 2 },

  row: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm + 4, paddingVertical: SPACING.sm + 4, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: T.edge },
  rowOver: { opacity: 0.75 },
  rowTime: { width: 66, fontFamily: F.bold, fontSize: 14, color: T.ink },
  rowMain: { flex: 1, minWidth: 0 },
  rowTitle: { fontFamily: F.semi, fontSize: 15, color: T.ink },
  rowSub: { fontFamily: F.reg, fontSize: 13, color: T.soft, marginTop: 1 },
  rowNext: { fontFamily: F.semi, fontSize: 13, color: T.violet, marginTop: 2 },
  // Quieter than everything above it: the link is reference material, not the thing a
  // teacher scans the row for.
  rowLink: { fontFamily: F.reg, fontSize: 11, color: T.dim, marginTop: 4 },
  rowLast: { borderBottomWidth: 0 },
  muted: { color: T.dim },
  room: { flexDirection: 'row', alignItems: 'center', gap: 5, height: 32, paddingHorizontal: 12, borderRadius: RADIUS.full, backgroundColor: T.yellowSoft, borderWidth: 1, borderColor: T.yellowEdge },
  roomText: { fontFamily: F.bold, fontSize: 13, color: T.ink },

  weekRow: { flexDirection: 'row', alignItems: 'center', gap: SPACING.md, paddingVertical: SPACING.sm + 2, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: T.edge },
  weekDay: { width: 74 },
  weekLabel: { fontFamily: F.bold, fontSize: 14, color: T.ink },
  weekDate: { fontFamily: F.reg, fontSize: 12, color: T.dim },
  weekLessons: { flex: 1, fontFamily: F.med, fontSize: 13, color: T.ink },

  error: { backgroundColor: T.redSoft, borderRadius: RADIUS.md, padding: SPACING.md, marginBottom: SPACING.md },
  errorText: { fontFamily: F.med, fontSize: 14, color: T.red },
  retry: { alignSelf: 'flex-start', marginTop: SPACING.sm, paddingVertical: 6, paddingHorizontal: 12, borderRadius: RADIUS.full, backgroundColor: T.black },
  retryText: { fontFamily: F.bold, fontSize: 13, color: T.white },
});
