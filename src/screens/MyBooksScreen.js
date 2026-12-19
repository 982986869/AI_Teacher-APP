// src/screens/MyBooksScreen.js
// "Study Kit" (named "For You" until 2026-12-04). Since 2026-12-04 ONE list, no tabs — it
// used to be two tabs:
//   From teacher   — files, video links and notes an admin gave THIS student (free);
//                    see components/TeacherContentCard.js (TeacherItemsList).
//   Study material — books an admin uploaded and published for this student's class, and
//                    the four kinds of content generated from each chapter (paid plan;
//                    a free account sees an Unlock card on this tab only).
//
// A chapter opens on ONE screen with three tabs (2026-12-04, was a button per part):
//   Notes      summary, folding sections, key terms (tap for the meaning)
//   Practice   10 written questions: write, check the model answer, mark "I got it"
//   Quiz       10 multiple choice on one list, scored as you go, try again at the end
//   (Resources are generated but not shown to students)
//
// Read-only by construction: the API has no student write endpoint, so there is
// nothing here to upload or edit. What appears is entirely an admin's decision —
// each section is published individually, and the book carries its own switch.
//
// Opens full-screen from Home the way Activities and the AI Teacher do: inside the
// tab, no route, so it inherits the dock's paid gate without wiring of its own.
// Motion follows ActivitiesScreen — Animated only, since LayoutAnimation is a no-op
// under the New Architecture.
import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  View, Text, Pressable, StyleSheet, ScrollView,
  ActivityIndicator, Dimensions, Animated, Easing,
} from 'react-native';
import StatusBar from '../components/FocusStatusBar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ChevronLeft, ChevronRight, ChevronDown, NotebookPen, ListChecks, PencilRuler, Library,
  Check, X, RotateCcw, Sparkles,
} from 'lucide-react-native';
import { TeacherItemsList, useMyContent } from '../components/TeacherContentCard';

import { useAuth } from '../context/AuthContext';
import { DAY, DFONT as F } from '../theme/dayTheme';
import { getBooks, getBookChapters, getBookContent } from '../api/booksApi';
import { reportWarn } from '../utils/errorLog';

const { width: W } = Dimensions.get('window');
const PAD = 16;

const T = ({ w = 'reg', s = 14, c = DAY.ink, style, children, ...rest }) => (
  <Text {...rest} style={[{ fontFamily: F[w] || F.reg, fontSize: s, color: c }, style]}>{children}</Text>
);

// The four sub-sections, in the order a student uses them: read, reference, then test.
const SECTIONS = [
  { kind: 'notes',    label: 'Notes',     Icon: NotebookPen, tint: DAY.violetSoft, color: DAY.violet, blurb: 'Summary and key terms' },
  { kind: 'resource', label: 'Resources', Icon: Library,     tint: DAY.greenSoft,  color: DAY.green,  blurb: 'Formulae and definitions' },
  { kind: 'practice', label: 'Practice',  Icon: PencilRuler, tint: DAY.blueSoft,   color: DAY.blue,   blurb: 'Questions with answers' },
  { kind: 'quiz',     label: 'Quiz',      Icon: ListChecks,  tint: DAY.amberSoft,  color: DAY.amber,  blurb: 'Multiple choice, scored' },
];
const sectionFor = (kind) => SECTIONS.find((s) => s.kind === kind) || SECTIONS[0];

// ─── Motion ──────────────────────────────────────────────────────────────────

function Appear({ delay = 0, y = 14, style, children }) {
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(v, { toValue: 1, duration: 360, delay, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [v, delay]);
  return (
    <Animated.View style={[style, { opacity: v, transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [y, 0] }) }] }]}>
      {children}
    </Animated.View>
  );
}

function Squeeze({ onPress, disabled, style, children, to = 0.97, ...rest }) {
  const s = useRef(new Animated.Value(1)).current;
  const go = (v) => Animated.spring(s, { toValue: v, useNativeDriver: true, speed: 40, bounciness: 6 }).start();
  return (
    <Pressable onPress={onPress} disabled={disabled} onPressIn={() => !disabled && go(to)} onPressOut={() => go(1)} {...rest}>
      <Animated.View style={[style, { transform: [{ scale: s }] }]}>{children}</Animated.View>
    </Pressable>
  );
}

function useShake() {
  const v = useRef(new Animated.Value(0)).current;
  const shake = useCallback(() => {
    v.setValue(0);
    Animated.sequence([
      Animated.timing(v, { toValue: 1, duration: 55, useNativeDriver: true }),
      Animated.timing(v, { toValue: -1, duration: 55, useNativeDriver: true }),
      Animated.timing(v, { toValue: 0.6, duration: 55, useNativeDriver: true }),
      Animated.timing(v, { toValue: 0, duration: 55, useNativeDriver: true }),
    ]).start();
  }, [v]);
  return [{ transform: [{ translateX: v.interpolate({ inputRange: [-1, 1], outputRange: [-8, 8] }) }] }, shake];
}

// ─── Chrome ──────────────────────────────────────────────────────────────────

/**
 * Why this is near the top of your list.
 *
 * Named gently on purpose. The server hands over the concept this student is
 * measurably weakest on among the ones the chapter covers; "practise" frames that
 * as the next thing to do rather than as a verdict on them.
 */
function WhyChip({ concept }) {
  return (
    <View style={st.whyChip}>
      <Sparkles size={11} color={DAY.violet} strokeWidth={2.4} />
      <T w="semi" s={10.5} c={DAY.violet} numberOfLines={1} style={{ flex: 1 }}>
        Good to practise: {concept}
      </T>
    </View>
  );
}

function Header({ onBack, kicker, title, sub }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[st.header, { paddingTop: insets.top + 8 }]}>
      <Squeeze onPress={onBack} hitSlop={12} style={st.backBtn} accessibilityRole="button" accessibilityLabel="Back">
        <ChevronLeft size={22} color={DAY.inkSoft} />
      </Squeeze>
      <Appear delay={40} y={6} style={{ flex: 1, paddingTop: 4 }}>
        {!!kicker && <T w="bold" s={10} c={DAY.inkSoft} style={st.kicker}>{String(kicker).toUpperCase()}</T>}
        <T w="xbold" s={20} c={DAY.ink} style={{ marginTop: 2 }} numberOfLines={2}>{title}</T>
        {!!sub && <T w="reg" s={13} c={DAY.inkSoft} style={{ marginTop: 3 }}>{sub}</T>}
      </Appear>
    </View>
  );
}

const Centered = ({ children }) => <View style={st.centered}>{children}</View>;
const Card = ({ style, children }) => <View style={[st.card, style]}>{children}</View>;

// ─── 2 · Chapters ────────────────────────────────────────────────────────────

// What a chapter shows a student, in tab order. Resources are not shown in the app (owner,
// 2026-12-04); they are still generated and reviewed in the admin.
const TAB_ORDER = ['notes', 'practice', 'quiz'];

function Chapters({ book, onOpen, onBack }) {
  const [state, setState] = useState({ loading: true, list: [], error: '' });
  useEffect(() => {
    let alive = true;
    getBookChapters(book.id)
      .then((list) => alive && setState({ loading: false, list: list || [], error: '' }))
      .catch(() => alive && setState({ loading: false, list: [], error: 'Could not load this book.' }));
    return () => { alive = false; };
  }, [book.id]);

  return (
    <View style={st.root}>
      <Header onBack={onBack} kicker={book.subject || 'Book'} title={book.title} sub="Choose a chapter" />
      {state.loading ? <Centered><ActivityIndicator color={DAY.violet} /></Centered>
        : state.error ? <Centered><T c={DAY.red}>{state.error}</T></Centered>
        : !state.list.length ? <Centered><T c={DAY.inkSoft}>Nothing has been shared from this book yet.</T></Centered>
        : (
          <ScrollView contentContainerStyle={st.scroll} showsVerticalScrollIndicator={false}>
            {state.list.map((c, i) => {
              const kinds = TAB_ORDER.filter((k) => (c.kinds || []).includes(k));
              return (
                <Appear key={c.id} delay={Math.min(i, 10) * 40} y={10}>
                  <Squeeze onPress={() => onOpen(c, kinds[0])} accessibilityRole="button"
                    accessibilityLabel={`Chapter ${c.position}, ${c.title}`} style={[st.card, st.chRow]}>
                    <View style={st.chNum}><T w="xbold" s={14} c={DAY.violet}>{c.position}</T></View>
                    <View style={{ flex: 1 }}>
                      <T w="bold" s={14.5} c={DAY.ink} numberOfLines={2}>{c.title}</T>
                      <View style={st.chKinds}>
                        {kinds.map((k) => {
                          const s = sectionFor(k);
                          return (
                            <View key={k} style={[st.chKind, { backgroundColor: s.tint }]}>
                              <s.Icon size={11} color={s.color} strokeWidth={2.4} />
                              <T w="bold" s={10.5} c={s.color}>{s.label}</T>
                            </View>
                          );
                        })}
                      </View>
                      {!!c.concept && <WhyChip concept={c.concept} />}
                    </View>
                    <ChevronRight size={18} color={DAY.inkDim} />
                  </Squeeze>
                </Appear>
              );
            })}
          </ScrollView>
        )}
    </View>
  );
}

// ─── 3 · One chapter: Notes · Practice · Quiz ────────────────────────────────
//
// One screen per chapter with its four parts as tabs, so a student moves from reading to
// practising to testing without going back to the chapter list. Each part is fetched the
// first time its tab opens and kept while the chapter is open.

function ChapterView({ book, chapter, initialKind, onBack }) {
  const kinds = TAB_ORDER.filter((k) => (chapter.kinds || []).includes(k));
  const [kind, setKind] = useState(kinds.includes(initialKind) ? initialKind : kinds[0]);
  const [cache, setCache] = useState({});   // kind -> { data } | { error }

  useEffect(() => {
    if (!kind || cache[kind]) return;
    let alive = true;
    getBookContent(chapter.id, kind)
      .then((row) => alive && setCache((c) => ({ ...c, [kind]: { data: row && row.payload } })))
      .catch((e) => {
        reportWarn('screens/MyBooksScreen.js:ChapterView', e, { chapterId: chapter.id, kind });
        alive && setCache((c) => ({ ...c, [kind]: { error: 'This part is not available right now.' } }));
      });
    return () => { alive = false; };
  }, [chapter.id, kind, cache]);

  const got = cache[kind];
  const s = sectionFor(kind);
  return (
    <View style={st.root}>
      <Header onBack={onBack} kicker={`${book?.subject ? book.subject + ' · ' : ''}Chapter ${chapter.position}`} title={chapter.title} />
      <View style={st.segs} accessibilityRole="tablist">
        {kinds.map((k) => {
          const on = k === kind;
          const ks = sectionFor(k);
          return (
            <Pressable key={k} onPress={() => setKind(k)} accessibilityRole="tab" accessibilityState={{ selected: on }}
              accessibilityLabel={ks.label} style={[st.seg, on && st.segOn]}>
              <ks.Icon size={14} color={on ? '#fff' : DAY.inkSoft} strokeWidth={2.3} />
              <T w="bold" s={12} c={on ? '#fff' : DAY.inkSoft} numberOfLines={1}>{ks.label}</T>
            </Pressable>
          );
        })}
      </View>
      <Appear key={kind} y={8} style={{ flex: 1 }}>
        {!kind ? <Centered><T c={DAY.inkSoft}>Nothing here yet.</T></Centered>
          : !got ? <Centered><ActivityIndicator color={s.color} /></Centered>
          : got.error || !got.data ? <Centered><T c={DAY.inkSoft}>{got.error || 'Nothing here yet.'}</T></Centered>
          : kind === 'notes' ? <Notes data={got.data} />
          : kind === 'practice' ? <Practice data={got.data} />
          : <Quiz data={got.data} />}
      </Appear>
    </View>
  );
}

// Notes: the summary first, then each section folded so the whole chapter fits on one
// screen and the student opens what they are revising. The first one starts open.
function Notes({ data }) {
  const [open, setOpen] = useState(0);
  const [term, setTerm] = useState(null);
  const terms = data.keyTerms || [];
  return (
    <ScrollView contentContainerStyle={st.scroll} showsVerticalScrollIndicator={false}>
      {!!data.summary && (
        <View style={st.summary}>
          <T w="bold" s={11} c={DAY.violet} style={st.kicker}>IN SHORT</T>
          <T w="reg" s={14} c={DAY.ink} style={{ marginTop: 6, lineHeight: 21 }}>{data.summary}</T>
        </View>
      )}
      {(data.sections || []).map((sec, i) => {
        const on = open === i;
        return (
          <View key={i} style={[st.card, st.acc]}>
            <Pressable onPress={() => setOpen(on ? -1 : i)} accessibilityRole="button" accessibilityState={{ expanded: on }}
              accessibilityLabel={sec.heading} style={st.accHead}>
              <View style={st.accNum}><T w="bold" s={11} c={DAY.violet}>{i + 1}</T></View>
              <T w="bold" s={14.5} c={DAY.ink} style={{ flex: 1 }}>{sec.heading}</T>
              <ChevronDown size={18} color={DAY.inkSoft} style={{ transform: [{ rotate: on ? '180deg' : '0deg' }] }} />
            </Pressable>
            {on && (
              <Appear y={4} style={{ paddingHorizontal: 16, paddingBottom: 14 }}>
                {(sec.points || []).map((p, j) => (
                  <View key={j} style={st.bullet}>
                    <View style={st.dot} />
                    <T w="reg" s={13.5} c={DAY.ink} style={{ flex: 1, lineHeight: 20 }}>{p}</T>
                  </View>
                ))}
              </Appear>
            )}
          </View>
        );
      })}
      {!!terms.length && (
        <View style={{ marginTop: 6 }}>
          <T w="bold" s={11} c={DAY.inkSoft} style={st.kicker}>KEY TERMS · tap one</T>
          <View style={st.terms}>
            {terms.map((t, i) => (
              <Pressable key={i} onPress={() => setTerm(term === i ? null : i)} accessibilityRole="button"
                accessibilityState={{ selected: term === i }} style={[st.termChip, term === i && st.termChipOn]}>
                <T w="bold" s={12.5} c={term === i ? '#fff' : DAY.violet}>{t.term}</T>
              </Pressable>
            ))}
          </View>
          {term != null && terms[term] && (
            <Appear y={4}>
              <View style={st.termBox}>
                <T w="bold" s={13} c={DAY.violet}>{terms[term].term}</T>
                <T w="reg" s={13.5} c={DAY.ink} style={{ marginTop: 3, lineHeight: 20 }}>{terms[term].meaning}</T>
              </View>
            </Appear>
          )}
        </View>
      )}
    </ScrollView>
  );
}

const DIFF_TONE = { easy: DAY.green, medium: DAY.amber, hard: DAY.red };

// Practice: written questions. Write the answer first (notebook), then check it and say
// honestly whether you got it — the count of "got it" is the student's own score.
function Practice({ data }) {
  const qs = data.questions || [];
  const [open, setOpen] = useState({});
  const [mark, setMark] = useState({});   // i -> 'got' | 'again'
  const got = Object.values(mark).filter((m) => m === 'got').length;
  const checked = Object.keys(open).length;
  return (
    <ScrollView contentContainerStyle={st.scroll} showsVerticalScrollIndicator={false}>
      <View style={st.hud}>
        <PencilRuler size={16} color={DAY.blue} strokeWidth={2.2} />
        <T w="semi" s={12.5} c={DAY.inkSoft} style={{ flex: 1 }}>Write your answer first, then check it.</T>
        <T w="bold" s={12.5} c={DAY.ink}>{checked}/{qs.length}</T>
      </View>
      {qs.map((q, i) => {
        const diff = String(q.difficulty || '').toLowerCase();
        return (
          <Card key={i} style={{ marginBottom: 12 }}>
            <View style={st.row}>
              <T w="bold" s={12} c={DAY.blue}>Q{i + 1}</T>
              {q.marks != null && <T w="semi" s={11.5} c={DAY.inkSoft}>{q.marks} mark{q.marks === 1 ? '' : 's'}</T>}
              {!!diff && <T w="bold" s={11} c={DIFF_TONE[diff] || DAY.inkSoft}>· {diff[0].toUpperCase() + diff.slice(1)}</T>}
              {mark[i] === 'got' && <View style={[st.chip, { marginLeft: 'auto' }]}><T w="bold" s={10} c={DAY.green}>GOT IT</T></View>}
            </View>
            <T w="semi" s={14.5} c={DAY.ink} style={{ marginTop: 6, lineHeight: 21 }}>{q.q}</T>
            {open[i] ? (
              <Appear y={6}>
                <View style={st.answerBox}>
                  <T w="bold" s={11} c={DAY.green} style={st.kicker}>MODEL ANSWER</T>
                  <T w="reg" s={13.5} c={DAY.ink} style={{ marginTop: 4, lineHeight: 20 }}>{q.answer}</T>
                </View>
                {!mark[i] && (
                  <View style={[st.row, { marginTop: 10 }]}>
                    <Squeeze onPress={() => setMark((m) => ({ ...m, [i]: 'got' }))} style={[st.selfBtn, { backgroundColor: DAY.greenSoft }]}
                      accessibilityRole="button" accessibilityLabel="I got it right">
                      <Check size={14} color={DAY.green} strokeWidth={2.6} /><T w="bold" s={12.5} c={DAY.green}>I got it</T>
                    </Squeeze>
                    <Squeeze onPress={() => setMark((m) => ({ ...m, [i]: 'again' }))} style={[st.selfBtn, { backgroundColor: DAY.amberSoft }]}
                      accessibilityRole="button" accessibilityLabel="I need to revise this">
                      <RotateCcw size={14} color={DAY.amber} strokeWidth={2.4} /><T w="bold" s={12.5} c={DAY.amber}>Revise this</T>
                    </Squeeze>
                  </View>
                )}
              </Appear>
            ) : (
              <Squeeze onPress={() => setOpen((o) => ({ ...o, [i]: true }))} accessibilityRole="button"
                accessibilityLabel={`Check the answer to question ${i + 1}`} style={st.revealBtn}>
                <T w="bold" s={13} c={DAY.blue}>Check answer</T>
              </Squeeze>
            )}
          </Card>
        );
      })}
      {qs.length > 0 && checked === qs.length && (
        <Card style={st.result}>
          <T w="xbold" s={18} c={DAY.ink}>{got} of {qs.length} right</T>
          <T w="reg" s={13} c={DAY.inkSoft} style={{ marginTop: 4, textAlign: 'center' }}>
            {got === qs.length ? 'All of them — well done.' : 'Read the notes for the ones marked "Revise this", then try them again.'}
          </T>
        </Card>
      )}
    </ScrollView>
  );
}

// Quiz: every question on one scrolling list, as it was before the 2026-12-04 chapter
// screen (the owner preferred it to one-at-a-time). Tap an option; the right one turns
// green, a wrong pick red with a shake, the reason appears, and the score fills at the top.
function QuizItem({ item, index, onAnswer }) {
  const [picked, setPicked] = useState(null);
  const [shakeStyle, shake] = useShake();
  const choose = (i) => {
    if (picked != null) return;
    setPicked(i);
    if (i !== item.answer) shake();
    onAnswer(i === item.answer);
  };
  return (
    <Card style={{ marginBottom: 12 }}>
      <T w="bold" s={12} c={DAY.amber}>Q{index + 1}</T>
      <T w="semi" s={14} c={DAY.ink} style={{ marginTop: 4, lineHeight: 20 }}>{item.q}</T>
      <Animated.View style={[st.opts, shakeStyle]}>
        {(item.options || []).map((o, i) => {
          const right = picked != null && i === item.answer;
          const wrong = picked === i && i !== item.answer;
          return (
            <Squeeze key={i} onPress={() => choose(i)} disabled={picked != null} accessibilityRole="button" accessibilityLabel={String(o)}
              style={[st.opt, right && st.optRight, wrong && st.optWrong]}>
              <T w="med" s={13} c={right ? DAY.green : wrong ? DAY.red : DAY.ink}>{o}</T>
            </Squeeze>
          );
        })}
      </Animated.View>
      {picked != null && !!item.explanation && (
        <Appear y={4}>
          <T w="reg" s={12.5} c={DAY.inkSoft} style={{ marginTop: 8, lineHeight: 18 }}>{item.explanation}</T>
        </Appear>
      )}
    </Card>
  );
}

function Quiz({ data }) {
  const questions = data.questions || [];
  const [score, setScore] = useState(0);
  const [done, setDone] = useState(0);
  const [run, setRun] = useState(0);   // remount to retake
  const finished = done >= questions.length && questions.length > 0;
  const pct = questions.length ? Math.round((score / questions.length) * 100) : 0;

  return (
    <ScrollView contentContainerStyle={st.scroll} showsVerticalScrollIndicator={false}>
      <Appear delay={40} y={-8}>
        <View style={st.hud}>
          <T w="bold" s={14} c={DAY.amber}>⭐ {score}/{questions.length}</T>
          <View style={st.track}>
            <View style={[st.fill, { width: `${questions.length ? (done / questions.length) * 100 : 0}%` }]} />
          </View>
          <T s={18}>{finished ? (pct >= 70 ? '🏆' : '📘') : '✏️'}</T>
        </View>
      </Appear>

      {questions.map((q, i) => (
        <Appear key={`${run}-${i}`} delay={80 + i * 50} y={10}>
          <QuizItem item={q} index={i} onAnswer={(ok) => { if (ok) setScore((s) => s + 1); setDone((d) => d + 1); }} />
        </Appear>
      ))}

      {finished && (
        <Appear y={12}>
          <Card style={st.result}>
            <T s={34}>{pct >= 70 ? '🏆' : pct >= 40 ? '📘' : '🌱'}</T>
            <T w="xbold" s={18} c={DAY.ink} style={{ marginTop: 6 }}>{score} / {questions.length}</T>
            <T w="reg" s={13} c={DAY.inkSoft} style={{ marginTop: 4, textAlign: 'center' }}>
              {pct >= 70 ? 'Strong — you know this chapter.' : pct >= 40 ? 'Getting there. Re-read the notes and try again.' : 'Start with the notes, then come back.'}
            </T>
            <Squeeze onPress={() => { setScore(0); setDone(0); setRun((r) => r + 1); }} accessibilityRole="button"
              accessibilityLabel="Try the quiz again" style={st.retake}>
              <RotateCcw size={16} color={DAY.ctaFg} strokeWidth={2.2} />
              <T w="bold" s={15} c={DAY.ctaFg}>Try again</T>
            </Squeeze>
          </Card>
        </Appear>
      )}
    </ScrollView>
  );
}

// ─── Root ────────────────────────────────────────────────────────────────────

// Study Kit: ONE list (2026-12-04 — was two tabs, "From teacher" and "Study material",
// which showed a PDF's book twice). Files, links and notes the teacher gave, and the books
// shared with this student, each once; the "Study material" chip narrows it to the ones with
// notes, practice and quiz. Teacher items are free; opening a book needs the full plan.
function StudyKitHome({ mine, books, locked, onUnlock, onPick, onBack, classLevel }) {
  const openBook = (b) => (locked ? onUnlock() : onPick(b));
  return (
    <View style={st.root}>
      <Header onBack={onBack} kicker={classLevel || 'Study Kit'} title="Study Kit" sub="Everything your teacher shared with you" />
      <View style={{ flex: 1 }}>
        <TeacherItemsList state={mine} books={books} locked={locked} contentStyle={st.scroll} onOpenBook={openBook} />
      </View>
    </View>
  );
}

// `initialTab` is still accepted from Home for compatibility and ignored: there is one list.
const MyBooksScreen = ({ onBack, initialBook }) => {
  const { selectedClass, isLocked, showLock } = useAuth();
  const mine = useMyContent();
  const [books, setBooks] = useState(null);
  const [book, setBook] = useState(initialBook || null);
  const [open, setOpen] = useState(null);   // { chapter, kind }

  useEffect(() => {
    let alive = true;
    getBooks(selectedClass).then((list) => alive && setBooks(list || [])).catch(() => alive && setBooks([]));
    return () => { alive = false; };
  }, [selectedClass]);

  let body;
  if (open) body = <ChapterView book={book} chapter={open.chapter} initialKind={open.kind} onBack={() => setOpen(null)} />;
  else if (book) body = <Chapters book={book} onOpen={(chapter, kind) => setOpen({ chapter, kind })} onBack={() => setBook(null)} />;
  else body = (
    <StudyKitHome mine={mine} books={books} locked={isLocked} onUnlock={showLock}
      onPick={setBook} onBack={onBack} classLevel={selectedClass} />
  );

  return (
    <View style={st.root}>
      <StatusBar barStyle="dark-content" backgroundColor={DAY.bgTop} translucent={false} />
      <Appear key={open ? `c-${open.chapter.id}` : book ? `b-${book.id}` : 'for-you'} y={14} style={{ flex: 1 }}>{body}</Appear>
    </View>
  );
};

const st = StyleSheet.create({
  root: { flex: 1, backgroundColor: DAY.bg },
  scroll: { paddingHorizontal: PAD, paddingBottom: 100, paddingTop: 4 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  kicker: { letterSpacing: 1.2 },

  header: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingHorizontal: PAD, paddingBottom: 12 },
  backBtn: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center', backgroundColor: DAY.cardSoft, borderWidth: 1, borderColor: DAY.cardEdge },

  card: {
    backgroundColor: DAY.card, borderRadius: 18, borderWidth: 1, borderColor: DAY.cardEdge, padding: 16,
    shadowColor: DAY.shadow, shadowOpacity: DAY.shadowOpacity, shadowRadius: 8, shadowOffset: { width: 0, height: 2 }, elevation: 2,
  },


  whyChip: {
    flexDirection: 'row', alignItems: 'center', gap: 5, alignSelf: 'flex-start',
    marginTop: 7, paddingVertical: 4, paddingHorizontal: 8,
    borderRadius: 99, backgroundColor: DAY.violetSoft, maxWidth: '100%',
  },

  chRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 12 },
  chNum: { width: 36, height: 36, borderRadius: 11, backgroundColor: DAY.violetSoft, alignItems: 'center', justifyContent: 'center' },
  chKinds: { flexDirection: 'row', flexWrap: 'wrap', gap: 5, marginTop: 7 },
  chKind: { flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 999, paddingVertical: 3, paddingHorizontal: 8 },

  segs: { flexDirection: 'row', gap: 4, marginHorizontal: PAD, marginBottom: 12, padding: 4, borderRadius: 14, backgroundColor: DAY.cardSoft, borderWidth: 1, borderColor: DAY.cardEdge },
  seg: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, height: 40, borderRadius: 10, paddingHorizontal: 2 },
  segOn: { backgroundColor: DAY.ink },

  acc: { marginBottom: 10, padding: 0, overflow: 'hidden' },
  accHead: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52, paddingHorizontal: 14 },
  accNum: { width: 24, height: 24, borderRadius: 8, backgroundColor: DAY.violetSoft, alignItems: 'center', justifyContent: 'center' },
  terms: { flexDirection: 'row', flexWrap: 'wrap', gap: 7, marginTop: 8 },
  termChip: { borderRadius: 999, paddingVertical: 8, paddingHorizontal: 13, backgroundColor: DAY.violetSoft },
  termChipOn: { backgroundColor: DAY.violet },
  termBox: { marginTop: 10, backgroundColor: DAY.bannerBg, borderRadius: 12, padding: 12 },

  summary: { backgroundColor: DAY.bannerBg, borderLeftWidth: 4, borderLeftColor: DAY.violet, borderRadius: 12, padding: 14, marginBottom: 14 },
  bullet: { flexDirection: 'row', gap: 10, marginTop: 9 },
  dot: { width: 5, height: 5, borderRadius: 3, backgroundColor: DAY.violet, marginTop: 8 },

  chip: { backgroundColor: DAY.greenSoft, borderRadius: 6, paddingVertical: 3, paddingHorizontal: 7 },

  selfBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: 999, paddingVertical: 9, paddingHorizontal: 14 },
  revealBtn: { alignSelf: 'flex-start', marginTop: 10, backgroundColor: DAY.blueSoft, borderRadius: 999, paddingVertical: 8, paddingHorizontal: 16 },
  answerBox: { marginTop: 10, backgroundColor: DAY.greenSoft, borderRadius: 12, padding: 12, borderLeftWidth: 3, borderLeftColor: DAY.green },

  hud: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: DAY.card, borderWidth: 1, borderColor: DAY.cardEdge, borderRadius: 14, paddingVertical: 8, paddingHorizontal: 14, marginBottom: 12 },
  track: { flex: 1, height: 9, borderRadius: 5, backgroundColor: DAY.track, overflow: 'hidden' },
  fill: { height: '100%', borderRadius: 5, backgroundColor: DAY.heroA },
  opts: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 },
  opt: { backgroundColor: DAY.cardSoft, borderWidth: 1.5, borderColor: DAY.cardEdge, borderRadius: 999, paddingVertical: 8, paddingHorizontal: 14 },
  optRight: { backgroundColor: DAY.greenSoft, borderColor: DAY.green },
  optWrong: { backgroundColor: DAY.redSoft, borderColor: DAY.red },
  result: { alignItems: 'center', paddingVertical: 22, borderWidth: 2, borderColor: DAY.heroA },
  retake: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: DAY.ctaBg, borderRadius: 999, paddingVertical: 13, paddingHorizontal: 24, marginTop: 16, alignSelf: 'stretch' },
});

export default MyBooksScreen;
