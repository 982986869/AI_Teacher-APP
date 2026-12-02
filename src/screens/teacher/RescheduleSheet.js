// src/screens/teacher/RescheduleSheet.js
// "Reschedule class", full screen, one step at a time with a progress bar and Back / Next:
//   (Which class →) New day → New time → Reason & confirm → Reschedule.
// Opened on one lesson (from the calendar or the Next lesson card) that lesson is fixed and
// the flow starts at "New day" — that is also how a missed lesson, or one with no student
// pair, gets moved. Otherwise the teacher first picks a student and one of their classes.
// Busy times (another of the teacher's lessons) and the class's current time cannot be
// picked; past times are not shown.
//
// Saving is real: `onSubmit` calls the server (POST /api/teaching/lessons/:id/reschedule),
// which moves the lesson straight away and emails the student, their parents and the
// teacher. A refusal (e.g. the student has another lesson then) is shown on the last step.
import React, { useEffect, useMemo, useState } from 'react';
import {
  View, Text, StyleSheet, Modal, Pressable, TextInput, ScrollView, KeyboardAvoidingView, Platform, ActivityIndicator, StatusBar,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ArrowLeft, ArrowRight, ArrowDown, CalendarClock, Clock, CircleAlert, X } from 'lucide-react-native';
import { SPACING, RADIUS } from '../../theme/designSystem';
import { T, F, EYEBROW, CARD } from './teacherTheme';
import { timeIST, istKey, shortDateKey } from './teacherTime';
import {
  movableLessons, dayTiles, daySlots, lessonMinutes, relDay, DAYS_AHEAD, rescheduleSteps, canContinue, STEP_TITLES,
} from './reschedule';

const REASON_MAX = 200;
const REASONS = ["I'm not available", 'Student asked', 'Holiday', 'Exam week'];

const dayOf = (iso) => shortDateKey(istKey(Date.parse(iso)));
const span = (startIso, min) => `${timeIST(startIso)} – ${timeIST(new Date(Date.parse(startIso) + min * 60000).toISOString())}`;
const who = (l) => (l && (l.studentName || l.title)) || 'the student';

// students: the teacher's pairs [{ assignmentId, studentName, subject, classLevel }]
// lessons: the teacher's lessons for the next DAYS_AHEAD days (calendar rows) — for the
//   class list and for clashes; plus the pinned lesson if it is outside that window
// presetAssignmentId: open on this student · presetLessonId: open on this class (pinned)
// onSubmit({ lessonId, startsAt, reason }) → Promise (throws the server's refusal)
// onDone(result, { lesson, startsAt, studentName }) after a successful save
export default function RescheduleSheet({
  visible, onClose, onSubmit, onDone, students = [], lessons = [], loading = false,
  presetAssignmentId = null, presetLessonId = null,
}) {
  const [now, setNow] = useState(Date.now());
  const [stepIndex, setStepIndex] = useState(0);
  const [assignmentId, setAssignmentId] = useState(null);
  const [lessonId, setLessonId] = useState(null);
  const [dateKey, setDateKey] = useState(null);
  const [startsAt, setStartsAt] = useState(null);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  const movable = useMemo(() => movableLessons(lessons, now, presetLessonId), [lessons, now, presetLessonId]);
  const ofStudent = (id) => movable.filter((l) => l.assignmentId === id);
  const pinned = presetLessonId ? movable.find((l) => l.id === presetLessonId) || null : null;
  const steps = rescheduleSteps(!!pinned);
  const step = steps[Math.min(stepIndex, steps.length - 1)];

  // A class's day starts on its own day (or today, if that is past); the time is chosen fresh.
  const firstDay = (l, t) => { const k = istKey(Date.parse(l.startsAt)); const today = istKey(t); return k < today ? today : k; };
  const pickLesson = (l) => { setLessonId(l ? l.id : null); setDateKey(l ? firstDay(l, now) : null); setStartsAt(null); setError(null); };
  const pickStudent = (id) => { setAssignmentId(id); pickLesson(ofStudent(id)[0] || null); };

  // Fill the form each time the screen opens (the parent loads `lessons` before opening).
  useEffect(() => {
    if (!visible) return;
    const t = Date.now();
    setNow(t);
    setStepIndex(0);
    setReason('');
    setError(null);
    setSaving(false);
    const list = movableLessons(lessons, t, presetLessonId);
    const pre = presetLessonId ? list.find((l) => l.id === presetLessonId) : null;
    // No preset: start on the student whose class comes first.
    const soonest = list.find((l) => l.assignmentId);
    const id = pre ? pre.assignmentId : presetAssignmentId || (students.length === 1 ? students[0].assignmentId : soonest ? soonest.assignmentId : null);
    setAssignmentId(id);
    const first = pre || list.find((l) => l.assignmentId && l.assignmentId === id) || null;
    setLessonId(first ? first.id : null);
    setDateKey(first ? firstDay(first, t) : null);
    setStartsAt(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, presetAssignmentId, presetLessonId, lessons]);

  const student = students.find((s) => s.assignmentId === assignmentId);
  const lesson = movable.find((l) => l.id === lessonId) || null;
  const classes = assignmentId ? ofStudent(assignmentId) : [];
  const tiles = useMemo(() => dayTiles(now, lessons), [now, lessons]);
  const groups = useMemo(
    () => (lesson && dateKey ? daySlots({ dateKey, lesson, lessons, now }) : []),
    [lesson, dateKey, lessons, now],
  );
  const minutes = lesson ? lessonMinutes(lesson) : 60;
  const name = pinned ? who(pinned) : student?.studentName || who(lesson);
  const isLast = stepIndex >= steps.length - 1;
  const ok = canContinue(step, { lesson, dateKey, startsAt, reason }) && !saving;

  const back = () => {
    if (saving) return;
    setError(null);
    if (stepIndex > 0) setStepIndex(stepIndex - 1); else onClose();
  };
  const next = () => { if (ok && !isLast) { setError(null); setStepIndex(stepIndex + 1); } };

  async function save() {
    if (!ok) return;
    setSaving(true);
    setError(null);
    try {
      const result = await onSubmit({ lessonId: lesson.id, startsAt, reason: reason.trim() });
      onDone && onDone(result, { lesson, startsAt, studentName: name });
      onClose();
    } catch (e) {
      setError(e?.response?.data?.error || e?.response?.data?.message || e?.message || 'Could not move the class. Try again.');
    } finally {
      setSaving(false);
    }
  }

  const buttonLabel = saving ? 'Moving the class…'
    : !isLast ? 'Next'
      : !reason.trim() ? 'Add a reason' : 'Reschedule class';

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={back} statusBarTranslucent={false}>
      <SafeAreaView style={rs.safe} edges={['top', 'bottom']}>
        <StatusBar barStyle="dark-content" backgroundColor={T.page} />
        {/* Header: back (or close on the first step), title, step count, progress */}
        <View style={rs.head}>
          <Pressable onPress={back} disabled={saving} hitSlop={10} accessibilityRole="button"
            accessibilityLabel={stepIndex > 0 ? 'Back' : 'Close'} style={rs.iconBtn}>
            {stepIndex > 0 ? <ArrowLeft size={20} color={T.ink} strokeWidth={2.4} /> : <X size={20} color={T.ink} strokeWidth={2.4} />}
          </Pressable>
          <View style={{ flex: 1 }}>
            <Text style={rs.title}>Reschedule class</Text>
            <Text style={rs.subtitle}>{STEP_TITLES[step]}</Text>
          </View>
          <Text style={rs.count} accessibilityLabel={`Step ${stepIndex + 1} of ${steps.length}`}>{stepIndex + 1} of {steps.length}</Text>
        </View>
        <View style={rs.track} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {steps.map((s, i) => <View key={s} style={[rs.bar, i <= stepIndex && rs.barOn]} />)}
        </View>

        {loading ? (
          <View style={rs.loading}><ActivityIndicator color={T.ink} /></View>
        ) : (
          <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
            <ScrollView style={{ flex: 1 }} contentContainerStyle={rs.body} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
              {/* The class being moved, on every step after it is chosen */}
              {step !== 'class' && !!lesson && (
                <View style={rs.classCard}>
                  <Text style={rs.classEyebrow}>MOVING</Text>
                  <Text style={rs.className} numberOfLines={1}>{name}{lesson.subject ? ` · ${lesson.subject}` : ''}</Text>
                  <Text style={rs.classNow}>
                    Now: {dayOf(lesson.startsAt)} · {span(lesson.startsAt, minutes)}
                    {Date.parse(lesson.endsAt) <= now ? '  (missed)' : ''}
                  </Text>
                  {!!startsAt && step !== 'time' && <Text style={rs.classNew}>New: {dayOf(startsAt)} · {span(startsAt, minutes)}</Text>}
                </View>
              )}

              {step === 'class' && (
                <>
                  <Text style={rs.lead}>Pick the student, then the class to move.</Text>
                  {students.length === 0 ? (
                    <Text style={rs.fixed}>You have no students yet.</Text>
                  ) : (
                    <View style={rs.chips}>
                      {students.map((s) => {
                        const on = s.assignmentId === assignmentId;
                        const count = ofStudent(s.assignmentId).length;
                        return (
                          <Pressable key={s.assignmentId} onPress={() => pickStudent(s.assignmentId)}
                            accessibilityRole="radio" accessibilityState={{ selected: on }}
                            accessibilityLabel={`${s.studentName}, ${s.subject}, ${count} upcoming`}
                            style={[rs.chip, on && rs.chipOn]}>
                            <Text style={[rs.chipText, on && rs.chipTextOn]} numberOfLines={1}>{s.studentName}{s.subject ? ` · ${s.subject}` : ''}</Text>
                            {count > 0 && <View style={[rs.badge, on && rs.badgeOn]}><Text style={[rs.badgeText, on && rs.badgeTextOn]}>{count}</Text></View>}
                          </Pressable>
                        );
                      })}
                    </View>
                  )}
                  {!!student && (
                    <View style={{ gap: SPACING.sm, marginTop: SPACING.lg }}>
                      {classes.length === 0 ? (
                        <View style={rs.none}>
                          <CalendarClock size={18} color={T.dim} strokeWidth={2.2} />
                          <Text style={rs.noneText}>No upcoming class with {student.studentName} in the next {DAYS_AHEAD} days. Open an older or later one from the Calendar tab.</Text>
                        </View>
                      ) : classes.map((l) => {
                        const on = l.id === lessonId;
                        return (
                          <Pressable key={l.id} onPress={() => pickLesson(l)}
                            accessibilityRole="radio" accessibilityState={{ selected: on }}
                            accessibilityLabel={`${l.subject}, ${dayOf(l.startsAt)}, ${span(l.startsAt, lessonMinutes(l))}`}
                            style={[rs.lesson, on && rs.lessonOn]}>
                            <View style={[rs.radio, on && rs.radioOn]}>{on && <View style={rs.radioDot} />}</View>
                            <View style={{ flex: 1, minWidth: 0 }}>
                              <Text style={rs.lessonDay}>{dayOf(l.startsAt)}</Text>
                              <Text style={rs.lessonTime}>{span(l.startsAt, lessonMinutes(l))} · {l.subject}</Text>
                            </View>
                            <Text style={rs.lessonWhen} numberOfLines={1}>{relDay(l.startsAt, now)}</Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  )}
                </>
              )}

              {step === 'day' && !!lesson && (
                <>
                  <Text style={rs.lead}>Pick a new day.</Text>
                  <View style={rs.days}>
                    {tiles.map((d) => {
                      const on = d.key === dateKey;
                      return (
                        <View key={d.key} style={rs.dayCell}>
                          <Pressable onPress={() => { setDateKey(d.key); setStartsAt(null); setError(null); }}
                            accessibilityRole="radio" accessibilityState={{ selected: on }}
                            accessibilityLabel={`${shortDateKey(d.key)}${d.busy ? `, ${d.busy} class${d.busy > 1 ? 'es' : ''} booked` : ''}`}
                            style={[rs.day, on && rs.dayOn]}>
                            <Text style={[rs.dayTop, on && rs.dayTextOn]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>{d.top}</Text>
                            <Text style={[rs.dayNum, on && rs.dayTextOn]}>{d.day}</Text>
                            <Text style={[rs.dayMonth, on && rs.dayTextOn]}>{d.month}</Text>
                            <View style={rs.dots}>
                              {Array.from({ length: Math.min(d.busy, 3) }, (_, i) => (
                                <View key={i} style={[rs.dot, on && { backgroundColor: T.hero }]} />
                              ))}
                            </View>
                          </Pressable>
                        </View>
                      );
                    })}
                  </View>
                  <Text style={rs.hint}>Dots show classes you already have that day.</Text>
                </>
              )}

              {step === 'time' && !!lesson && (
                <>
                  <View style={rs.timeHead}>
                    <Text style={rs.lead}>Pick a time on {dateKey ? shortDateKey(dateKey) : ''}.</Text>
                    <Text style={rs.extra}>{minutes} min class</Text>
                  </View>
                  {groups.length === 0 ? (
                    <View style={rs.none}>
                      <Clock size={18} color={T.dim} strokeWidth={2.2} />
                      <Text style={rs.noneText}>No time left on this day. Go back and pick another day.</Text>
                    </View>
                  ) : groups.map((g) => (
                    <View key={g.title} style={{ marginBottom: SPACING.md }}>
                      <Text style={rs.group}>{g.title}</Text>
                      <View style={rs.slots}>
                        {g.slots.map((s) => {
                          const on = s.startsAt === startsAt;
                          const off = s.state !== 'free';
                          return (
                            <Pressable key={s.mins} onPress={() => { if (!off) { setStartsAt(s.startsAt); setError(null); } }} disabled={off}
                              accessibilityRole="radio" accessibilityState={{ selected: on, disabled: off }}
                              accessibilityLabel={`${s.label}${s.state === 'busy' ? `, busy with ${s.busyWith}` : s.state === 'current' ? ', current time' : ''}`}
                              style={[rs.slot, s.state === 'busy' && rs.slotBusy, s.state === 'current' && rs.slotCurrent, on && rs.slotOn]}>
                              <Text style={[rs.slotText, s.state === 'busy' && rs.slotBusyText, s.state === 'current' && rs.slotCurrentText, on && rs.slotTextOn]}>{s.label}</Text>
                              {s.state !== 'free' && (
                                <Text style={[rs.slotTag, s.state === 'current' && { color: T.violet }]} numberOfLines={1}>
                                  {s.state === 'current' ? 'Now' : s.busyWith || 'Busy'}
                                </Text>
                              )}
                            </Pressable>
                          );
                        })}
                      </View>
                    </View>
                  ))}
                </>
              )}

              {step === 'confirm' && !!lesson && !!startsAt && (
                <>
                  <Text style={rs.lead}>Why are you moving it? The student sees this in the email.</Text>
                  <View style={rs.chips}>
                    {REASONS.map((r) => {
                      const on = reason === r;
                      return (
                        <Pressable key={r} onPress={() => { setReason(on ? '' : r); setError(null); }} accessibilityRole="radio" accessibilityState={{ selected: on }}
                          style={[rs.chip, rs.chipSmall, on && rs.chipOn]}>
                          <Text style={[rs.chipText, rs.chipTextSmall, on && rs.chipTextOn]}>{r}</Text>
                        </Pressable>
                      );
                    })}
                  </View>
                  <TextInput
                    value={reason} onChangeText={(t) => { setReason(t.slice(0, REASON_MAX)); setError(null); }}
                    placeholder="Or write a short note for the student" placeholderTextColor={T.dim}
                    style={[rs.input, { marginTop: SPACING.sm }]} maxLength={REASON_MAX} multiline
                    accessibilityLabel="Reason for moving the class"
                  />

                  <View style={rs.summary} accessibilityLabel={`Moving ${name}'s class from ${dayOf(lesson.startsAt)} ${timeIST(lesson.startsAt)} to ${dayOf(startsAt)} ${timeIST(startsAt)}`}>
                    <Text style={rs.sumEyebrow}>FROM</Text>
                    <Text style={rs.sumOld}>{dayOf(lesson.startsAt)} · {span(lesson.startsAt, minutes)}</Text>
                    <View style={rs.sumArrow}><ArrowDown size={16} color={T.heroInk} strokeWidth={2.6} /></View>
                    <Text style={rs.sumEyebrow}>TO</Text>
                    <Text style={rs.sumNew}>{dayOf(startsAt)} · {span(startsAt, minutes)}</Text>
                    <Text style={rs.sumNote}>
                      {lesson.studentId || lesson.assignmentId
                        ? `${name} and their parents get an email with the new time and your reason. The room link stays the same.`
                        : 'The class moves on your calendar and the admin’s straight away.'}
                    </Text>
                  </View>
                </>
              )}
            </ScrollView>

            {/* Footer: the error (if any) and the one button */}
            <View style={rs.foot}>
              {!!error && (
                <View style={rs.error} accessibilityLiveRegion="polite">
                  <CircleAlert size={16} color={T.red} strokeWidth={2.4} />
                  <Text style={rs.errorText}>{error}</Text>
                </View>
              )}
              <Pressable onPress={isLast ? save : next} disabled={!ok} accessibilityRole="button"
                accessibilityLabel={isLast && ok ? `Reschedule ${name}'s class` : buttonLabel}
                style={({ pressed }) => [rs.save, !ok && !saving && rs.saveOff, pressed && ok && { opacity: 0.85 }]}>
                {saving ? <ActivityIndicator color={T.white} />
                  : isLast ? <CalendarClock size={18} color={ok ? T.white : T.dim} strokeWidth={2.4} /> : null}
                <Text style={[rs.saveText, !ok && !saving && { color: T.dim }]}>{buttonLabel}</Text>
                {!isLast && !saving && <ArrowRight size={18} color={ok ? T.white : T.dim} strokeWidth={2.4} />}
              </Pressable>
            </View>
          </KeyboardAvoidingView>
        )}
      </SafeAreaView>
    </Modal>
  );
}

const rs = StyleSheet.create({
  safe: { flex: 1, backgroundColor: T.page },
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  head: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm + 4, paddingHorizontal: SPACING.md + 4, paddingTop: SPACING.sm, paddingBottom: SPACING.sm },
  iconBtn: { width: 40, height: 40, borderRadius: 20, backgroundColor: T.card, borderWidth: 1, borderColor: T.edge, alignItems: 'center', justifyContent: 'center' },
  title: { fontFamily: F.xbold, fontSize: 20, color: T.ink },
  subtitle: { fontFamily: F.med, fontSize: 13, color: T.soft, marginTop: 1 },
  count: { fontFamily: F.bold, fontSize: 13, color: T.soft },
  track: { flexDirection: 'row', gap: 6, paddingHorizontal: SPACING.md + 4, marginBottom: SPACING.sm },
  bar: { flex: 1, height: 5, borderRadius: 3, backgroundColor: T.fill },
  barOn: { backgroundColor: T.black },
  body: { paddingHorizontal: SPACING.md + 4, paddingTop: SPACING.sm, paddingBottom: SPACING.lg },
  lead: { fontFamily: F.bold, fontSize: 17, color: T.ink, marginBottom: SPACING.md },
  extra: { fontFamily: F.reg, fontSize: 13, color: T.dim, marginBottom: SPACING.md },
  fixed: { fontFamily: F.med, fontSize: 15, color: T.soft },
  hint: { fontFamily: F.reg, fontSize: 12, color: T.dim, marginTop: SPACING.sm },
  timeHead: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: SPACING.sm },

  classCard: { ...CARD, padding: SPACING.md, marginBottom: SPACING.lg },
  classEyebrow: { ...EYEBROW, color: T.violet, marginBottom: 4 },
  className: { fontFamily: F.xbold, fontSize: 17, color: T.ink },
  classNow: { fontFamily: F.med, fontSize: 14, color: T.soft, marginTop: 3 },
  classNew: { fontFamily: F.bold, fontSize: 14, color: T.ink, marginTop: 3 },

  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACING.sm },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, paddingVertical: 10, borderRadius: RADIUS.full, backgroundColor: T.card, borderWidth: 1, borderColor: T.edge, maxWidth: '100%' },
  chipSmall: { paddingHorizontal: 12, paddingVertical: 8 },
  chipOn: { backgroundColor: T.black, borderColor: T.black },
  chipText: { fontFamily: F.semi, fontSize: 14, color: T.ink, flexShrink: 1 },
  chipTextSmall: { fontSize: 13 },
  chipTextOn: { color: T.white },
  badge: { minWidth: 20, height: 20, borderRadius: 10, paddingHorizontal: 5, backgroundColor: T.fill, borderWidth: 1, borderColor: T.edge, alignItems: 'center', justifyContent: 'center' },
  badgeOn: { backgroundColor: T.hero, borderColor: T.hero },
  badgeText: { fontFamily: F.bold, fontSize: 11, color: T.soft },
  badgeTextOn: { color: T.heroInk },

  none: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: SPACING.md, borderRadius: 14, backgroundColor: T.fill },
  noneText: { flex: 1, fontFamily: F.med, fontSize: 14, color: T.soft },

  lesson: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: 16, backgroundColor: T.card, borderWidth: 1, borderColor: T.edge },
  lessonOn: { borderColor: T.black, borderWidth: 2, padding: 13, backgroundColor: T.yellowSoft },
  radio: { width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: T.edge, alignItems: 'center', justifyContent: 'center' },
  radioOn: { borderColor: T.black },
  radioDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: T.black },
  lessonDay: { fontFamily: F.bold, fontSize: 15, color: T.ink },
  lessonTime: { fontFamily: F.reg, fontSize: 13, color: T.soft, marginTop: 1 },
  lessonWhen: { fontFamily: F.semi, fontSize: 12, color: T.violet, maxWidth: 110 },

  // Two weeks as two rows of 7, like a calendar: every tile the same size, no sideways scrolling.
  days: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -3 },
  dayCell: { width: `${100 / 7}%`, padding: 3 },
  day: { paddingVertical: 9, paddingHorizontal: 2, borderRadius: 14, backgroundColor: T.card, borderWidth: 1, borderColor: T.edge, alignItems: 'center' },
  dayOn: { backgroundColor: T.black, borderColor: T.black },
  dayTop: { fontFamily: F.semi, fontSize: 11, color: T.soft },
  dayNum: { fontFamily: F.xbold, fontSize: 19, color: T.ink, lineHeight: 25 },
  dayMonth: { fontFamily: F.med, fontSize: 11, color: T.soft },
  dayTextOn: { color: T.white },
  dots: { flexDirection: 'row', gap: 3, height: 5, marginTop: 4 },
  dot: { width: 5, height: 5, borderRadius: 3, backgroundColor: T.violet },

  group: { ...EYEBROW, color: T.dim, marginBottom: 8 },
  slots: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACING.sm },
  slot: { width: '31.5%', minHeight: 48, paddingVertical: 6, borderRadius: 12, backgroundColor: T.card, borderWidth: 1, borderColor: T.edge, alignItems: 'center', justifyContent: 'center' },
  slotOn: { backgroundColor: T.black, borderColor: T.black },
  slotBusy: { backgroundColor: T.page, borderStyle: 'dashed' },
  slotCurrent: { backgroundColor: T.violetSoft, borderColor: T.violetSoft },
  slotText: { fontFamily: F.bold, fontSize: 14, color: T.ink },
  slotTextOn: { color: T.white },
  slotBusyText: { color: T.dim, textDecorationLine: 'line-through' },
  slotCurrentText: { color: T.violet },
  slotTag: { fontFamily: F.med, fontSize: 10, color: T.dim, marginTop: 1, maxWidth: '90%' },

  input: { fontFamily: F.med, fontSize: 15, color: T.ink, backgroundColor: T.card, borderRadius: RADIUS.md, borderWidth: 1, borderColor: T.edge, paddingHorizontal: 14, paddingVertical: 12, minHeight: 52, textAlignVertical: 'top' },

  summary: { marginTop: SPACING.lg, padding: SPACING.md, borderRadius: 20, backgroundColor: T.hero },
  sumEyebrow: { fontFamily: F.bold, fontSize: 11, letterSpacing: 1.1, color: 'rgba(0,0,0,0.6)' },
  sumOld: { fontFamily: F.semi, fontSize: 15, color: 'rgba(0,0,0,0.55)', textDecorationLine: 'line-through', marginTop: 2 },
  sumArrow: { width: 28, height: 28, borderRadius: 14, backgroundColor: T.heroChip, alignItems: 'center', justifyContent: 'center', marginVertical: 8 },
  sumNew: { fontFamily: F.xbold, fontSize: 18, color: T.heroInk, marginTop: 2 },
  sumNote: { fontFamily: F.med, fontSize: 13, color: 'rgba(0,0,0,0.72)', marginTop: SPACING.sm + 2, lineHeight: 19 },

  foot: { paddingHorizontal: SPACING.md + 4, paddingTop: SPACING.sm, paddingBottom: SPACING.md, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: T.edge, backgroundColor: T.page },
  error: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: SPACING.sm, padding: 12, borderRadius: RADIUS.md, backgroundColor: T.redSoft },
  errorText: { flex: 1, fontFamily: F.semi, fontSize: 14, color: T.red },
  save: { flexDirection: 'row', gap: 8, height: 54, borderRadius: RADIUS.lg, backgroundColor: T.black, alignItems: 'center', justifyContent: 'center' },
  saveOff: { backgroundColor: T.fill, borderWidth: 1, borderColor: T.edge },
  saveText: { fontFamily: F.bold, fontSize: 16, color: T.white },
});
