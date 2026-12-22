// src/screens/AITeacherScreen.js
// The AI Teacher feature. This file is now STATE AND FLOW ONLY — it owns four states and
// hands each one to a screen that draws it:
//
//   landing  → src/screens/aiteacher/AITeacherHome.js   (light palette)
//   ask      → KnowledgeAskScreen                        (grounded RAG over uploads)
//   insights → StudyInsightsScreen                       (plan / revise / progress)
//   lesson   → LiveTeachingPlayer                        (the live classroom)
//
// The landing was the night-palette lesson library; it moved to the light design and
// took its markup with it, which is why nothing but the classroom's backdrop is styled
// here any more. Every flow it carried survived the move — generation, resume/restore,
// the library with its filters, "Your learning", the three Study Insights entries — they
// are wired through props in the landing block below.
//
// The library's progress rings are REAL: GET /api/ai/lessons/progress returns a stored
// `percent` per lesson (written by updateLessonProgress on a 15s timer while a lesson is
// open), so a ring is the student's actual position, not a guess.
import React, { useCallback, useState, useEffect, useMemo, useRef } from 'react';
import { View, StyleSheet, Platform, Animated, Easing, BackHandler } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import StatusBar from '../components/FocusStatusBar';
import { useAuth } from '../context/AuthContext';
import {
  generateLesson, askAgent, askAgentStream, getResumeContext, getLesson,
  updateLessonProgress, getLessonsProgress, TEACHING_MODES,
  newProgressId, getLessonBuild, getAiUsage, aiUsageFromError,
} from '../api/aiApi';
import { saveActiveLesson, getActiveLesson, clearActiveLesson, getStudentModel, saveStudentModel } from '../utils/storage';
import { loadLearnerPrefs, prefsForRequest } from '../utils/learnerPrefs';
import { foldOutcome } from '../components/teacher/pedagogyEngine';
import KnowledgeAskScreen from './KnowledgeAskScreen';
import StudyInsightsScreen from './StudyInsightsScreen';
// The landing itself — light palette, src/theme/aiTeacherTheme.js. Everything below the
// landing (this screen's other three states) is still on the night palette.
import AITeacherHome from './aiteacher/AITeacherHome';
import GeneratingOverlay from './aiteacher/sections/GeneratingOverlay';
import RangeSheet from './aiteacher/sections/RangeSheet';
import LiveTeachingPlayer from '../components/teacher/LiveTeachingPlayer';
import useTeacherIdentity from '../components/teacher/useTeacherIdentity';
import { greeting, preparingBeats, preparingHint, resumeTag, emptyState } from '../components/teacher/teacherMoments';
import { stopTeacher, primeTeacherVoice, SPEECH_OK } from '../utils/teacherVoice';
import YourLearning from '../components/teacher/YourLearning';
import { getBooks, getBookChapters, getBookChapter } from '../api/textbooksApi';
import BookGrid from './aiteacher/books/BookGrid';
import ChapterList from './aiteacher/books/ChapterList';
import ChapterTopics from './aiteacher/books/ChapterTopics';

// AI Teacher answers EVERY academic question, so it offers all subjects. Only the
// explanation depth adapts to the student's class (enforced server-side from scope);
// content restriction by stream lives on Practice/Resources, not here.
const SUBJECTS = ['Physics', 'Maths', 'Chemistry', 'Biology', 'English', 'History'];

const RANGES = [
  { key: 'all', label: 'All time',      days: null },
  { key: 'd7',  label: 'Last 7 days',   days: 7 },
  { key: 'd30', label: 'Last 30 days',  days: 30 },
  { key: 'd90', label: 'Last 3 months', days: 90 },
];

const DAY = 86400000;
const ms = (iso) => new Date(iso).getTime();
const fmtDay   = (iso) => new Date(iso).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
const fmtShort = (d)   => d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });

// STU-010: no subject unless one was picked — a 'Physics' default mislabelled other lessons.
const AITeacherScreen = ({ initialSubject = null, initialTopic = '', onBack }) => {
  const insets = useSafeAreaInsets();
  const teacher = useTeacherIdentity();
  const { user, scope, selectedClass } = useAuth();
  // The class whose textbooks are shown: the student's own, always. Only a tester
  // follows the class chip, because only a tester has one. The server applies the
  // same rule to /api/books, so for a student this is the class it would answer
  // with anyway — computing it here keeps the heading honest rather than letting a
  // stale picked class label someone else's year.
  const browseClass = useMemo(() => {
    if (!scope?.tester) return scope?.classNum || null;
    const m = String(selectedClass || '').match(/\d{1,2}/);
    return m ? parseInt(m[0], 10) : (scope?.classNum || null);
  }, [selectedClass, scope?.classNum, scope?.tester]);
  const firstName = user?.name?.split(' ')[0] || 'Student';
  const subjects = SUBJECTS;

  // Space Grotesk used to be loaded here for the night-palette landing. It is gone with
  // that landing: KnowledgeAskScreen loads the family itself, and StudyInsightsScreen,
  // YourLearning and LiveTeachingPlayer are each on a different one.

  const [activeSubject, setActiveSubject] = useState(initialSubject);
  // 'learn' = generate a lesson; 'ask' = grounded RAG Q&A over uploaded material.
  const [mode, setMode] = useState('learn');
  const [learningOpen, setLearningOpen] = useState(false); // "Your learning" memory sheet
  const [teachMode, setTeachMode] = useState('auto');      // teaching-mode register for the next lesson
  // When set ({ tab }), the Study Insights screen (plan / revision / progress) is shown.
  const [insights, setInsights] = useState(null);
  // "Welcome back" continuity snapshot (null until loaded; dismissible per session).
  const [resume, setResume] = useState(null);
  const [resumeDismissed, setResumeDismissed] = useState(false);
  // A lesson left open in a previous app session (persisted) → offer to resume it.
  const [savedLesson, setSavedLesson] = useState(null);
  const [restoring, setRestoring] = useState(false);
  // Where the live player should start (resume position); 0 for a fresh lesson.
  const [startIndex, setStartIndex] = useState(0);
  // Latest player position, persisted on a timer (decouples scene changes from network).
  const posRef = useRef({ slideIndex: 0, total: 0 });
  // True while tearing down a lesson via "New Lesson" — stops the flush cleanup from
  // re-saving the just-cleared resume pointer (a race that revived stale lessons).
  const clearingRef = useRef(false);

  // ── the library ──
  const [lessons, setLessons] = useState(null); // null = loading
  const [libSubject, setLibSubject] = useState('All');
  const [range, setRange] = useState('all');
  const [rangeOpen, setRangeOpen] = useState(false);
  const [view, setView] = useState('list'); // 'list' | 'grid'

  // ── CROSS-LESSON STUDENT MEMORY ──────────────────────────────────────────────
  // The long-term model the teacher remembers this student by (rolling confidence,
  // accuracy, topics learned, what was tricky). Loaded once, seeded into the live
  // player, and folded forward after each lesson. Keyed per student.
  const studentKey = user?.id || user?._id || user?.email || 'guest';
  const [studentModel, setStudentModel] = useState(null);
  useEffect(() => {
    let alive = true;
    getStudentModel(studentKey).then((m) => { if (alive) setStudentModel(m); }).catch(() => {});
    return () => { alive = false; };
  }, [studentKey]);
  const recordOutcome = async (outcome) => {
    try {
      const next = foldOutcome(studentModel, outcome);
      setStudentModel(next);
      await saveStudentModel(studentKey, next);
    } catch (_) { /* memory is best-effort — never block the lesson */ }
  };

  // Generator
  const [topic, setTopic] = useState(initialTopic);
  const [loading, setLoading] = useState(false);
  // Live build progress from the server while a lesson generates:
  // { percent, phase, slide, slidesExpected } | null (none yet / older server).
  const [genProgress, setGenProgress] = useState(null);
  const genProgressRef = useRef(null); // read by the checklist timer (see below)
  const buildPollRef = useRef(null);
  const stopBuildPoll = () => { clearInterval(buildPollRef.current); buildPollRef.current = null; };
  useEffect(() => stopBuildPoll, []);
  // STU-032: the lesson opens on its first slides while the rest are still written.
  const [building, setBuilding] = useState(false);
  const [playerKey, setPlayerKey] = useState(0);
  const genRunRef = useRef(null);     // the build this screen is waiting for
  const buildIdRef = useRef(null);    // its lesson id, for questions asked meanwhile
  const [genStage, setGenStage] = useState(0);
  const [error, setError] = useState('');

  // Lesson (handed to the live player, which owns all playback state)
  const [lessonId, setLessonId] = useState(null);
  const [lessonTitle, setLessonTitle] = useState('');
  const [slides, setSlides] = useState([]);
  const [keyTerms, setKeyTerms] = useState([]);

  // ── Textbook flow (books → chapters → chapter topics), all inside this screen ──
  // 'home' | 'books' | 'chapters' | 'chapter'. Books load once per screen; the card on
  // the home hides itself while the list is empty or unknown.
  const [bookView, setBookView] = useState('home');
  const [books, setBooks] = useState(null);           // null = not loaded yet
  const [booksErr, setBooksErr] = useState('');
  const [bookSel, setBookSel] = useState(null);       // { book, chapters } for the chapter list
  const [chapterSel, setChapterSel] = useState(null); // getBookChapter() result
  const [bookBusy, setBookBusy] = useState(false);
  const [bookErr, setBookErr] = useState('');
  const [sourceLabel, setSourceLabel] = useState(''); // "Ch. 7 · 7.2, 7.3" while generating
  const [lessonSource, setLessonSource] = useState(null); // the server's lesson.source, for the player header

  const loadBooks = async () => {
    setBooksErr('');
    try { setBooks(await getBooks(browseClass)); } catch (e) { setBooks([]); setBooksErr(e?.response?.data?.error || e?.message || 'Could not load your books.'); }
  };
  // Reloaded whenever the student's class changes (Profile → Edit Profile), not just on
  // mount: this screen stays mounted inside the Home tab, so a one-time load left the
  // old class's books — and an open chapter list from them — on screen after the change.
  useEffect(() => { setBookView('home'); setBookSel(null); setChapterSel(null); loadBooks(); }, [browseClass]); // eslint-disable-line react-hooks/exhaustive-deps

  // Phone Back inside the textbooks: one step (chapter → chapters → books → home), not
  // straight to the app's Home. While a lesson is open or being made, Back is not ours.
  useFocusEffect(useCallback(() => {
    if (bookView === 'home' || slides.length || loading) return undefined;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setError('');
      setBookView({ chapter: 'chapters', chapters: 'books' }[bookView] || 'home');
      return true;
    });
    return () => sub.remove();
  }, [bookView, slides.length, loading]));

  const openBook = async (book) => {
    setBookBusy(true); setBookErr(''); setBookView('chapters'); setBookSel({ book, chapters: [] });
    try { setBookSel(await getBookChapters(book.id)); } catch (e) { setBookErr(e?.response?.data?.error || e?.message || 'Could not load chapters.'); } finally { setBookBusy(false); }
  };
  const openChapter = async (chapter) => {
    setBookBusy(true); setBookErr(''); setBookView('chapter'); setChapterSel(null);
    try { setChapterSel(await getBookChapter(chapter.id)); } catch (e) { setBookErr(e?.response?.data?.error || e?.message || 'Could not load this chapter.'); } finally { setBookBusy(false); }
  };

  // Rolling doubt history for the agent (multi-turn context), capped to keep it light.
  const historyRef = useRef([]);
  // Carries the agent's quiz / understanding-check state to the next turn so the
  // teaching loops (grade my answer, "did you understand?") work across messages.
  const pendingRef = useRef(null);

  // Guards async setState after the screen is unmounted (back-navigation while a
  // lesson is still generating / restoring) — prevents stale-state warnings + leaks.
  // The ref MUST be re-armed on mount: an effect cleanup also runs on Fast Refresh
  // (and under StrictMode's double-invoke), and refs survive it — so a setup that
  // only ever clears the flag leaves it false forever, and every guarded setState
  // below turns into a silent no-op (lesson generates server-side but never opens).
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // ── today's AI Teacher budget ──────────────────────────────────────────────
  // What the server has charged this student today, drawn by sections/TimeBudget.js.
  // null until the first read, and null is also the "nothing to report" answer — a
  // failed read, the cap switched off, or an exempt account all leave the meter hidden
  // rather than guessing at a number.
  //
  // It is REFRESHED FROM THE SERVER rather than decremented locally after a request.
  // The charge is not a fixed price the app could predict: a question inside an active
  // burst costs the real gap since the last one, a question after a long pause costs the
  // floor, and a lesson costs a flat 60s. Only the server knows which happened.
  const [usage, setUsage] = useState(null);
  //
  // A FAILED read keeps the last figure rather than clearing it. getAiUsage() resolves
  // null on any error, and clearing on null would make the meter vanish exactly when it
  // matters most — right after a 429, where the refresh below runs and a flaky network
  // would wipe the one reading that explains why the request was refused.
  const refreshUsage = React.useCallback(async () => {
    const u = await getAiUsage();
    if (u && mountedRef.current) setUsage(u);
  }, []);

  useEffect(() => { primeTeacherVoice(); }, []);
  // Load the "Welcome back" snapshot once on mount (best-effort — never blocks the UI).
  useEffect(() => {
    let alive = true;
    getResumeContext().then((r) => { if (alive && r && r.hasHistory) setResume(r); }).catch(() => {});
    // Restore a lesson left open in a previous app session (session restoration).
    getActiveLesson().then((l) => { if (alive && l && l.lessonId) setSavedLesson(l); }).catch(() => {});
    return () => { alive = false; };
  }, []);

  // The library — refetched whenever we come back to the landing (a lesson just
  // finished generating or the student exited the classroom), so a new lesson and
  // its progress appear without a manual refresh.
  useEffect(() => {
    if (slides.length > 0) return undefined;
    let alive = true;
    getLessonsProgress()
      .then((d) => { if (alive) setLessons(Array.isArray(d?.lessons) ? d.lessons : []); })
      .catch(() => { if (alive) setLessons([]); });
    // The budget is read on the same trigger: landing on this screen, and again on
    // leaving the classroom — where the doubts just asked were charged. The meter is
    // then correct the moment it is next on screen, without polling for it.
    refreshUsage();
    return () => { alive = false; };
  }, [slides.length, refreshUsage]);

  // Player position → ref (persisted on a timer below, not on every scene change).
  const handleProgress = ({ slideIndex, total, completed }) => {
    posRef.current = { slideIndex: Number(slideIndex) || 0, total: Number(total) || 0, completed: !!completed };
    if (completed) clearActiveLesson(); // STU-090: a finished lesson is not one to continue
  };

  // While a lesson is open, persist progress + study time every 15s (and a final
  // flush on unmount/leave). This fills lesson_progress → resume, completed lessons,
  // chapter %, and Study Insights study-time all become real.
  useEffect(() => {
    if (!lessonId || slides.length === 0) return undefined;
    const flush = (secs) => {
      const { slideIndex, total } = posRef.current;
      updateLessonProgress(lessonId, { slideIndex, total, studyTimeSeconds: secs, concept: lessonTitle }).catch(() => {});
      // Don't revive the resume pointer if the lesson is being intentionally cleared.
      if (!clearingRef.current && !posRef.current.completed) saveActiveLesson({ lessonId, title: lessonTitle, subject: activeSubject, slideIndex });
    };
    const id = setInterval(() => flush(15), 15000);
    return () => { clearInterval(id); flush(3); };
  }, [lessonId, slides.length, lessonTitle, activeSubject]);

  // Pull a lesson into the player by id, resuming at `startAt`. Shared by the saved
  // "continue" pointer and by any row tapped in the library.
  const openLesson = async ({ id, title, startAt = 0 }) => {
    if (!id || restoring) return;
    setRestoring(true);
    setError('');
    try {
      const { lesson } = await getLesson(id);
      if (!mountedRef.current) return;
      if (!lesson || !Array.isArray(lesson.slides) || lesson.slides.length === 0) throw new Error('empty');
      if (lesson.subject) setActiveSubject(lesson.subject);
      clearingRef.current = false;
      setStartIndex(Number(startAt) || 0); // resume at saved position
      setLessonId(id);
      setLessonTitle(lesson.lessonTitle || title || '');
      setSlides(lesson.slides);
      setKeyTerms(lesson.keyTerms || []);
      setLessonSource(lesson.source || null); // GET /lesson/:id carries no source today → plain header
      historyRef.current = [];
      pendingRef.current = null;
      return true;
    } catch (e) {
      if (mountedRef.current) setError('That lesson could not be opened — it may still be generating.');
      return false;
    } finally {
      if (mountedRef.current) setRestoring(false);
    }
  };

  // The persisted "continue where you left off" pointer. A failure here means the
  // lesson is gone, so drop the pointer rather than offering it again.
  const resumeSavedLesson = async () => {
    if (!savedLesson || restoring) return;
    const ok = await openLesson({
      id: savedLesson.lessonId,
      title: savedLesson.title,
      startAt: savedLesson.slideIndex,
    });
    if (ok === false) {
      await clearActiveLesson();
      if (mountedRef.current) { setSavedLesson(null); setError('That lesson is no longer available. Start a new one below.'); }
    }
  };

  useEffect(() => {
    if (!loading) { setGenStage(0); return undefined; }
    // Timer-driven checklist — only until the server reports real progress (below
    // takes over then), so an older server without the endpoint still animates.
    const id = setInterval(() => setGenStage((s) => (genProgressRef.current ? s : Math.min(prepStages.length - 1, s + 1))), 2600);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading]);

  const handleBack = () => { stopTeacher(); onBack && onBack(); };

  // The agent returns action:'end_lesson' when the student has said they want to
  // stop. Closing the screen the instant that arrives would cut the teacher off
  // mid-goodbye and read as a crash, so the sign-off is allowed to finish first.
  //
  // The timer is cleared on the next question, so a student who changes their mind
  // and asks something else stays in the lesson — the exit is a consequence of
  // silence, not an irreversible decision taken on one sentence.
  const endTimerRef = useRef(null);
  useEffect(() => () => clearTimeout(endTimerRef.current), []);
  const maybeEndLesson = (res) => {
    clearTimeout(endTimerRef.current);
    if (!res || res.action !== 'end_lesson') return;
    endTimerRef.current = setTimeout(handleBack, 4500);
  };

  // Put a just-written lesson's header into the player. `playing`: its first slides are
  // already being taught, so the position is left alone.
  const openFresh = (lesson, playing = false) => {
    // A textbook lesson's subject comes from the book ("Mathematics", "Science"); map
    // it onto this screen's subject names where one matches so the player's header
    // and the library tile agree ("Maths"), else keep the book's own name.
    const name = String(lesson.subject || '');
    const subject = !name ? activeSubject
      : SUBJECTS.find((x) => x.toLowerCase() === name.toLowerCase())
        || (/^math/i.test(name) && SUBJECTS.find((x) => /^math/i.test(x)))
        || name;
    const title = lesson.lessonTitle || topic.trim() || lesson.topic || 'Lesson';
    if (lesson.source && lesson.subject) setActiveSubject(subject);
    setLessonTitle(title);
    setKeyTerms(lesson.keyTerms || []);
    setLessonSource(lesson.source || null);
    if (!playing) {
      setStartIndex(0);
      posRef.current = { slideIndex: 0, total: 0 };
      clearingRef.current = false;
    }
    return { title, subject };
  };

  // `source` (optional) is a textbook scope from ChapterTopics — then the typed topic
  // is ignored and the server derives topic/subject from the book.
  const handleGenerate = async (source = null) => {
    const t = topic.trim();
    if ((!t && !source) || loading) return;
    setLoading(true);
    setError('');
    setGenProgress(null);
    historyRef.current = [];
    pendingRef.current = null;
    // Poll the server for how far along the lesson is while the generate request
    // runs. Percent only moves forward on screen, even if a poll answers late.
    const progressId = newProgressId();
    stopBuildPoll();
    genRunRef.current = progressId;
    let early = []; // slides already on screen before the lesson is complete
    buildPollRef.current = setInterval(async () => {
      const p = await getLessonBuild(progressId, early.length);
      if (!p || !mountedRef.current || !buildPollRef.current || genRunRef.current !== progressId) return;
      if (p.lesson && p.lesson.slides.length > early.length) {
        if (!early.length) {
          buildIdRef.current = p.lesson.id;
          openFresh(p.lesson);
          setBuilding(true);
          setLoading(false);
        }
        early = p.lesson.slides;
        setSlides(early);
      }
      if (early.length) return; // the progress bar is gone
      setGenProgress((prev) => (prev && prev.percent > p.percent ? { ...p, percent: prev.percent } : p));
    }, 1500);
    try {
      // The backend is authoritative on grade (from the student's profile); we send
      // the saved class for clarity but it cannot be used to request another class.
      // Read the latest saved learning preferences (edited in "Your learning") and
      // send them along so the lesson matches how this student likes to learn.
      const prefs = prefsForRequest(await loadLearnerPrefs());
      const gradeLevel = scope?.classNum ? String(scope.classNum) : (user?.grade || '');
      const payload = source
        ? { gradeLevel, mode: teachMode, prefs, source, progressId }
        : { topic: t, subject: activeSubject, gradeLevel, mode: teachMode, prefs, progressId };
      const { lessonId: id, lesson } = await generateLesson(payload);
      if (!mountedRef.current || genRunRef.current !== progressId) return;
      stopBuildPoll();
      const done = lesson.slides || [];
      const { title: shownTitle, subject: shownSubject } = openFresh(lesson, early.length > 0);
      // A retry on the server writes a different lesson: start that one from the top.
      if (early.some((s, i) => s.slideTitle !== done[i]?.slideTitle)) {
        stopTeacher();
        posRef.current = { slideIndex: 0, total: 0 };
        setPlayerKey((k) => k + 1);
      }
      setBuilding(false);
      setLessonId(id);
      setSlides(done);
      // Persist so this lesson can be resumed if the app is closed mid-way.
      saveActiveLesson({ lessonId: id, title: shownTitle, subject: shownSubject, slideIndex: posRef.current.slideIndex });
      setSavedLesson(null);
      setBookView('home');
    } catch (e) {
      // A refused request carries the budget with it, and it is the freshest reading
      // there is — so the meter is corrected from the failure rather than by asking
      // again. The server's own wording ("You have used all 20 minutes…") is what the
      // student reads; it names the number and when it comes back, which a generic
      // "could not generate" would not.
      const spent = aiUsageFromError(e);
      if (mountedRef.current && genRunRef.current === progressId) {
        // Failed after its first slides were shown: back to the landing, with the reason.
        if (early.length) { stopTeacher(); setSlides([]); setBuilding(false); }
        if (spent) setUsage(spent);
        setError(e?.response?.data?.error || e?.response?.data?.message || e?.message || 'I couldn’t put that lesson together just now — let’s try again.');
      }
    } finally {
      if (genRunRef.current === progressId) {
        stopBuildPoll();
        genRunRef.current = null;
        buildIdRef.current = null;
        if (mountedRef.current) { setLoading(false); setGenProgress(null); }
      }
      // Generating a lesson costs a flat 60s, so the meter moves even when the request
      // itself failed late — the charge happens before the handler runs.
      refreshUsage();
    }
  };

  const newLesson = () => { genRunRef.current = null; stopBuildPoll(); setBuilding(false); setGenProgress(null); clearingRef.current = true; stopTeacher(); setSlides([]); setLessonId(null); historyRef.current = []; pendingRef.current = null; clearActiveLesson(); setSavedLesson(null); setSourceLabel(''); setLessonSource(null); };

  // From ChapterTopics: label the wait ("Ch. 7 · 7.2, 7.3") and generate from the book.
  const lastSourceRef = useRef(null); // STU-007: what Retry regenerates after a failed lesson
  const teachFromBook = (source) => {
    lastSourceRef.current = source;
    const ch = chapterSel?.chapter;
    const picked = source.kind === 'topics'
      ? (chapterSel?.topics || []).filter((x) => source.topicIds.includes(x.id)).map((x) => x.number).join(', ')
      : 'summary';
    setSourceLabel(ch ? `Ch. ${ch.number} · ${picked}` : '');
    return handleGenerate(source);
  };

  // Stable lesson object so the player's buildScenes() memo isn't invalidated on
  // every re-render of this screen.
  const lessonObj = useMemo(() => ({ lessonTitle, slides, keyTerms, grade: scope?.classNum || user?.grade || null, source: lessonSource, building }), [lessonTitle, slides, keyTerms, scope?.classNum, user?.grade, lessonSource, building]);

  // ── Human moments around the lesson (presentation copy — Ms. Nova's warmth on
  // the landing + while she prepares). Frames the REAL continuity data (resume /
  // saved lesson); never fabricates it. See teacherMoments.js. ──
  const greet = useMemo(() => greeting({ name: firstName, returning: !!resume, hasSaved: !!savedLesson }), [firstName, resume, savedLesson]);
  const isNewStudent = !resume && !savedLesson;
  const prepStages = useMemo(() => preparingBeats(sourceLabel || topic), [topic, sourceLabel]);

  // With real progress, the checklist follows the percentage instead of the clock:
  // the last beat ("Almost ready — polishing it") lights up only once the lesson
  // is actually being saved.
  // ⚠ Must stay BELOW `prepStages`: its dependency list reads prepStages.length
  // during render, and reading a `const` before its line throws — that was the
  // black screen on opening the AI Teacher.
  useEffect(() => {
    genProgressRef.current = genProgress;
    if (!genProgress || !prepStages.length) return;
    const last = prepStages.length - 1;
    const stage = genProgress.phase === 'saving' || genProgress.phase === 'done'
      ? last
      : Math.min(last - 1, Math.floor((genProgress.percent / 92) * last));
    setGenStage((s) => Math.max(s, stage));
  }, [genProgress, prepStages.length]);
  // The long tail of generation (30–90s) used to sit on one static reassurance line —
  // a minute of the same line reads as hung. Rotate it on a calm cadence (distinct from
  // the stage ticker) so the wait stays alive and honest.
  const [prepHint, setPrepHint] = useState(preparingHint);
  useEffect(() => {
    if (!loading) return undefined;
    const id = setInterval(() => setPrepHint(preparingHint()), 4500);
    return () => clearInterval(id);
  }, [loading]);
  // Gently fade the full-screen preparing overlay in instead of hard-snapping it over
  // the screen when the student taps Start.
  const genFade = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!loading) { genFade.setValue(0); return undefined; }
    const anim = Animated.timing(genFade, { toValue: 1, duration: 280, easing: Easing.out(Easing.cubic), useNativeDriver: true });
    anim.start();
    return () => anim.stop();
  }, [loading, genFade]);
  const resumeCardTag = useMemo(() => resumeTag(), [savedLesson]);
  const emptyHint = useMemo(() => emptyState('insights'), []);

  // ── library derivations ──
  const rows = useMemo(() => lessons || [], [lessons]);
  const titleOf = (l) => l.lessonTitle || l.topic || 'Untitled lesson';
  const now = Date.now();

  const libSubjects = useMemo(() => {
    const set = [];
    rows.forEach((l) => { if (l.subject && !set.includes(l.subject)) set.push(l.subject); });
    return ['All', ...set];
  }, [rows]);

  // Keep the chip valid if the list changes under it.
  useEffect(() => {
    if (libSubject !== 'All' && !libSubjects.includes(libSubject)) setLibSubject('All');
  }, [libSubjects, libSubject]);

  const activeRange = RANGES.find((r) => r.key === range) || RANGES[0];
  const rangeLabel = activeRange.days
    ? `${fmtShort(new Date(now - activeRange.days * DAY))} – ${fmtShort(new Date(now))}`
    : 'All time';

  const library = useMemo(() => rows
    .filter((l) => libSubject === 'All' || l.subject === libSubject)
    .filter((l) => !activeRange.days || ms(l.createdAt) >= now - activeRange.days * DAY)
    .sort((a, b) => ms(b.createdAt) - ms(a.createdAt)),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [rows, libSubject, activeRange]);

  const filtersActive = libSubject !== 'All' || range !== 'all';
  // The hero continues the saved pointer if there is one; otherwise the most recent
  // lesson the student has started but not finished.
  const heroLesson = rows.find((l) => l.percent > 0 && !l.completed) || null;

  // No font gate here any more. Space Grotesk falls back to the system font until it
  // lands, so holding the first paint would make this the only screen with a splash.

  // ── Study Insights (plan / revision / progress) — self-contained screen ──
  if (insights) {
    return (
      <StudyInsightsScreen
        initialSubject={activeSubject}
        initialTab={insights.tab}
        onBack={() => { setInsights(null); refreshUsage(); }}
      />
    );
  }

  // ── Ask-the-material (grounded RAG) — self-contained screen ──
  if (slides.length === 0 && mode === 'ask') {
    return <KnowledgeAskScreen initialSubject={activeSubject} onBack={() => setMode('learn')} />;
  }

  // ── Landing: the light AI Teacher home ──
  // All of it is presentation — see src/screens/aiteacher/AITeacherHome.js. This block
  // only maps this screen's state onto that layout's props, so the landing can be
  // re-designed without any of the logic above moving.
  if (slides.length === 0) {
    // ── Textbook sub-views (books → chapters → topics). The generating overlay rides
    // on each so a lesson started from a chapter page shows the same wait as the home.
    if (bookView === 'books') {
      return (
        <View style={{ flex: 1 }}>
          <BookGrid
            books={books || []}
            loading={books === null}
            error={booksErr}
            classLabel={browseClass ? `Class ${browseClass}` : (scope?.className || '')}
            onOpenBook={openBook}
            onBack={() => setBookView('home')}
            onRetry={loadBooks}
          />
          <GeneratingOverlay visible={loading} opacity={genFade} stages={prepStages} stage={genStage} hint={prepHint} progress={genProgress} />
        </View>
      );
    }
    if (bookView === 'chapters') {
      return (
        <View style={{ flex: 1 }}>
          <ChapterList
            book={bookSel?.book}
            chapters={bookSel?.chapters || []}
            loading={bookBusy}
            error={bookErr}
            onOpenChapter={openChapter}
            onBack={() => setBookView('books')}
            onRetry={() => bookSel?.book && openBook(bookSel.book)}
          />
          <GeneratingOverlay visible={loading} opacity={genFade} stages={prepStages} stage={genStage} hint={prepHint} progress={genProgress} />
        </View>
      );
    }
    if (bookView === 'chapter') {
      return (
        <View style={{ flex: 1 }}>
          <ChapterTopics
            data={chapterSel}
            loading={bookBusy}
            error={bookErr || error}
            generating={loading}
            onTeach={teachFromBook}
            onBack={() => { setError(''); setBookView('chapters'); }}
            // STU-007: a failed lesson generation retries the lesson, not just the chapter load.
            onRetry={() => {
              const regen = error && !bookErr && lastSourceRef.current;
              setError('');
              if (regen) teachFromBook(lastSourceRef.current);
              else if (chapterSel?.chapter) openChapter(chapterSel.chapter);
              else setBookView('chapters');
            }}
          />
          <GeneratingOverlay visible={loading} opacity={genFade} stages={prepStages} stage={genStage} hint={prepHint} progress={genProgress} />
        </View>
      );
    }

    // The library rows, flattened to what the section renders. `startAt` rides along so
    // opening a lesson still resumes at the stored slide.
    const libraryRows = library.map((l) => ({
      id: l.id,
      subject: l.subject,
      title: titleOf(l),
      meta: [fmtDay(l.createdAt), l.estimatedDuration].filter(Boolean).join('  •  '),
      percent: l.percent,
      startAt: l.lastSlideIndex,
    }));

    // "Jump back in" — the saved pointer if there is one, else the newest unfinished
    // lesson, else nothing at all (the section removes itself).
    const jumpBackIn = savedLesson
      ? {
          subject: savedLesson.subject || activeSubject,
          title: savedLesson.title || 'Continue where you left off',
          detail: resumeCardTag,
          percent: 0,
        }
      : heroLesson
        ? {
            subject: heroLesson.subject || activeSubject,
            title: titleOf(heroLesson),
            detail: `${Math.round(heroLesson.percent)}% complete`,
            percent: heroLesson.percent,
          }
        : null;

    const continueLesson = () => (savedLesson
      ? resumeSavedLesson()
      : heroLesson && openLesson({ id: heroLesson.id, title: titleOf(heroLesson), startAt: heroLesson.lastSlideIndex }));

    return (
      <View style={{ flex: 1 }}>
        <AITeacherHome
          // identity — the design's "Hey <name>" line carries the name, so the warm
          // half of greeting() lands as the subtitle beneath it.
          userName={firstName}
          photoUrl={user?.photo || user?.avatar || null}
          greetingLine={greet.prompt}

          // today's budget — the meter hides itself when there is nothing to report
          usage={usage}

          // topic composer
          topic={topic}
          onChangeTopic={setTopic}
          onGenerate={() => handleGenerate()}
          generating={loading}
          error={error}

          // subject + register for the next lesson
          subjects={subjects}
          subject={activeSubject}
          onSelectSubject={setActiveSubject}
          teachingStyles={TEACHING_MODES.map((m) => ({ key: m.key, label: m.short }))}
          teachingStyle={teachMode}
          onSelectTeachingStyle={setTeachMode}

          // the teacher. One coach exists today; the section renders a list so a second
          // one needs no layout change.
          instructors={[{ id: 'nova', name: teacher.name, role: 'Your AI Teacher', photo: teacher.hasOwnArt ? teacher.headshot : null }]}
          onCustomizeCoach={() => setLearningOpen(true)}

          // continuity
          welcomeBack={resume && !resumeDismissed ? resume : null}
          onRevise={() => {
            if (resume?.last?.subject && SUBJECTS.includes(resume.last.subject)) setActiveSubject(resume.last.subject);
            setInsights({ tab: 'revise' });
          }}
          onRelearn={(chapter) => {
            setTopic(chapter);
            if (resume?.last?.subject && SUBJECTS.includes(resume.last.subject)) setActiveSubject(resume.last.subject);
          }}
          onDismissWelcome={() => setResumeDismissed(true)}
          currentLesson={jumpBackIn}
          resuming={restoring}
          onContinueLesson={continueLesson}

          // the library
          lessons={lessons === null ? null : libraryRows}
          librarySubjects={libSubjects}
          librarySubject={libSubject}
          libraryView={view}
          rangeLabel={rangeLabel}
          filtersActive={filtersActive}
          onSelectLibrarySubject={setLibSubject}
          onToggleLibraryView={setView}
          onOpenRange={() => setRangeOpen(true)}
          onOpenLesson={(l) => openLesson({ id: l.id, title: l.title, startAt: l.startAt })}

          // the rest
          onSelectPersonalized={(tab) => setInsights({ tab })}
          emptyHint={isNewStudent ? emptyHint : ''}
          voiceOff={!SPEECH_OK}

          onBack={handleBack}
          onSettings={() => setLearningOpen(true)}
          onAskMaterial={() => setMode('ask')}

          // the textbooks (card hidden until the class's books are known and non-empty)
          textbookCount={Array.isArray(books) ? books.length : 0}
          onOpenTextbooks={() => setBookView('books')}
        />

        <GeneratingOverlay
          visible={loading}
          opacity={genFade}
          stages={prepStages}
          stage={genStage}
          hint={prepHint}
          progress={genProgress}
        />

        <RangeSheet
          visible={rangeOpen}
          ranges={RANGES}
          value={range}
          onSelect={(k) => { setRange(k); setRangeOpen(false); }}
          onClose={() => setRangeOpen(false)}
        />

        <YourLearning visible={learningOpen} onClose={() => setLearningOpen(false)} />
      </View>
    );
  }

  // ── Live classroom ──
  // Dark violet "room" (matches LiveTeachingPlayer's ROOM_GRAD/V.ground) — this must
  // match or a light seam shows at the screen edges.
  return (
    <View style={ns.safeRoom}>
      <StatusBar barStyle="light-content" backgroundColor="#14103F" />
      {Platform.OS === 'android' && <View style={{ height: Math.max(insets.top, 24), backgroundColor: '#14103F' }} />}
      <LiveTeachingPlayer
        key={playerKey}
        lesson={lessonObj}
        building={building}
        subject={activeSubject}
        // Minutes left in today's budget, for the pill beside the session clock. null
        // whenever there is no budget to report (cap off, exempt, or the read failed) —
        // the player then draws nothing rather than a zero.
        budgetLeftSeconds={usage && usage.enabled !== false && !usage.exempt && usage.limitSeconds
          ? Math.max(0, Number(usage.remainingSeconds) || 0)
          : null}
        ttsOk={SPEECH_OK}
        startIndex={startIndex}
        priorModel={studentModel}
        onOutcome={recordOutcome}
        onProgress={handleProgress}
        onAsk={async (q, i) => {
          // Route doubts through the AI Teacher agent: intent → RAG grounding →
          // teacher-style answer → quality guard. `pending` carries the quiz /
          // understanding-check state so those loops continue across turns.
          const res = await askAgent({
            text: q,
            subject: activeSubject,
            gradeLevel: user?.grade || '8',
            lessonId: lessonId || buildIdRef.current,
            slideIndex: i,
            history: historyRef.current,
            pending: pendingRef.current,
          });
          pendingRef.current = res.pending || null;
          historyRef.current = [
            ...historyRef.current,
            { role: 'USER', content: q },
            { role: 'ASSISTANT', content: res.answer },
          ].slice(-12);
          maybeEndLesson(res);
          refreshUsage();
          // Return the full response so the player can surface retrieval metadata
          // (concept, prerequisites, confidence) alongside the answer text.
          return res;
        }}
        onAskStream={async (q, i, { onDelta, onBoard }) => {
          // Streaming variant — the player speaks sentences as they arrive, and with
          // `board` the teacher may also draw: `onBoard` receives each shape in order.
          const res = await askAgentStream({
            text: q,
            subject: activeSubject,
            gradeLevel: user?.grade || '8',
            lessonId: lessonId || buildIdRef.current,
            slideIndex: i,
            history: historyRef.current,
            pending: pendingRef.current,
            board: true,
          }, { onDelta, onBoard });
          pendingRef.current = res.pending || null;
          historyRef.current = [
            ...historyRef.current,
            { role: 'USER', content: q },
            { role: 'ASSISTANT', content: res.answer || '' },
          ].slice(-12);
          maybeEndLesson(res);
          refreshUsage();
          return res;
        }}
        onExit={handleBack}
        onNewLesson={newLesson}
      />
    </View>
  );
};

// Only the live classroom is still drawn here; the landing moved to
// src/screens/aiteacher/ and brought its own light styles with it.
const ns = StyleSheet.create({
  // The live classroom is a dark violet "room" (LiveTeachingPlayer's own V.ground) —
  // this must match it or a light seam shows at the screen edges.
  safeRoom: { flex: 1, backgroundColor: '#0C0936' },
});

export default AITeacherScreen;
