// src/components/TeacherContentCard.js
// Files, video links and notes an admin gave THIS student (admin web → Student Content).
// Data: GET /api/my-content, POST /api/my-content/:id/opened (so the admin sees "Opened").
//
//   default export  TeacherContentCard — the small Home card: ONLY items not opened yet
//                   (hidden when there are none), with "See all" → For You, tab 1.
//   TeacherItemsList — the whole Study Kit: ONE list of what the teacher gave plus the
//                   books shared with the student (each thing once — see mergeWithBooks),
//                   filter chips, subject chips, search, newest/unopened first, pull to refresh.
//   ContentDetail   — one item full screen, with Open (image viewer / phone's own app).
// A PDF may carry AI study material (item.bookId — set only once an admin reviewed and
// published it): a "Study material" tag, and a button that opens its notes/practice/quiz.
import React, { useCallback, useMemo, useRef, useState } from 'react';
import { View, Text, StyleSheet, Pressable, Modal, ScrollView, Linking, TextInput, RefreshControl, ActivityIndicator } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import { Gift, FileText, Image as ImageIcon, CirclePlay, StickyNote, ChevronRight, X, ExternalLink, Search, Inbox, Sparkles, BookOpen, Lock } from 'lucide-react-native';
import { getMyContent, markContentOpened } from '../api/teachingApi';
import { PhotoViewer } from './HomeworkPhotos';
import { uploadUrl } from '../constants/config';
import { DAY, DFONT as F } from '../theme/dayTheme';
import { isImage, kindLabel, visibleItems, newCount, sortItems, whenLabel, mergeWithBooks } from '../screens/forYou';

const HOME_SHOW = 2;

// One accent for every kind — the app's violet, as on Home's cards (owner, 2026-12-04:
// "app ki theme ke according"). The kind is told apart by the icon's shape, not a colour.
export function iconFor(it) {
  const label = kindLabel(it);
  const Icon = it.kind === 'book' ? BookOpen : it.kind === 'link' ? CirclePlay : it.kind === 'note' ? StickyNote : isImage(it) ? ImageIcon : FileText;
  return { Icon, color: DAY.violet, bg: DAY.violetSoft, label };
}

// Loads the student's items and keeps "opened" in step locally and on the server.
export function useMyContent() {
  const [items, setItems] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const load = useCallback(async (pull = false) => {
    if (pull) setRefreshing(true);
    // Best-effort: a failure (or a server without this feature) reads as "nothing given".
    try { setItems(await getMyContent()); } catch { setItems((x) => x || []); } finally { setRefreshing(false); }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  const markOpened = useCallback((it) => {
    if (!it || it.openedAt) return;
    setItems((all) => (all || []).map((x) => (x.id === it.id ? { ...x, openedAt: new Date().toISOString() } : x)));
    markContentOpened(it.id).catch(() => {});
  }, []);
  return { items, refreshing, load, markOpened };
}

function Row({ it, onPress, first, locked }) {
  const k = iconFor(it);
  const book = it.kind === 'book';
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={`${it.title}. ${k.label}.${it.openedAt ? '' : ' New.'} Open it.`}
      style={({ pressed }) => [tc.row, first && tc.rowFirst, pressed && { opacity: 0.6 }]}>
      <View style={[tc.kind, { backgroundColor: k.bg }]}><k.Icon size={18} color={k.color} strokeWidth={2.2} /></View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={tc.itemTitle} numberOfLines={2}>{it.title}</Text>
        <Text style={tc.meta} numberOfLines={1}>
          {!it.openedAt && <Text style={tc.newTag}>New  ·  </Text>}
          {!!it.bookId && <Text style={tc.aiTag}>+ Notes, practice & quiz  ·  </Text>}
          {book
            ? <Text><Text style={tc.aiTag}>Notes, practice & quiz</Text>{[it.subject, it.chapters ? `${it.chapters} chapter${it.chapters === 1 ? '' : 's'}` : null].filter(Boolean).map((x) => `  ·  ${x}`).join('')}</Text>
            : [k.label, it.subject, whenLabel(it.addedAt)].filter(Boolean).join(' · ')}
        </Text>
      </View>
      {book && locked ? <Lock size={16} color={DAY.inkDim} strokeWidth={2.4} /> : <ChevronRight size={18} color={DAY.inkDim} strokeWidth={2.2} />}
    </Pressable>
  );
}

// ── Home: only what is new ────────────────────────────────────────────────────
// `state` is useMyContent() from Home, which also counts these for the For You tile.
export default function TeacherContentCard({ onSeeAll, state, onOpenBook }) {
  const { items, markOpened } = state;
  const [detailId, setDetailId] = useState(null);
  const fresh = useMemo(() => sortItems(items || []).filter((x) => !x.openedAt), [items]);
  const detail = (items || []).find((x) => x.id === detailId) || null;
  if (!fresh.length && !detail) return null;

  return (
    <View style={tc.card}>
      <View style={tc.head}>
        <View style={tc.icon}><Gift size={20} color={DAY.violet} strokeWidth={2} /></View>
        <View style={{ flex: 1 }}>
          <Text style={tc.eyebrow}>FROM YOUR TEACHER</Text>
          <Text style={tc.title}>{fresh.length} new item{fresh.length === 1 ? '' : 's'} for you</Text>
        </View>
      </View>
      {fresh.slice(0, HOME_SHOW).map((it, i) => (
        <Row key={it.id} it={it} first={i === 0} onPress={() => { setDetailId(it.id); markOpened(it); }} />
      ))}
      {!!onSeeAll && (
        <Pressable onPress={onSeeAll} accessibilityRole="button" style={tc.more}>
          <Text style={tc.moreText}>{fresh.length > HOME_SHOW ? `See all ${fresh.length} new in Study Kit` : 'See everything in Study Kit'}</Text>
          <ChevronRight size={16} color={DAY.violet} strokeWidth={2.4} />
        </Pressable>
      )}
      <ContentDetail item={detail} onClose={() => setDetailId(null)} onOpenBook={onOpenBook} />
    </View>
  );
}

// ── Study Kit: everything, one list ───────────────────────────────────────────
// `state` is useMyContent() from the screen, so its "new" badge and this list agree.
// `books`: the shared books (GET /api/books); `locked`: a free account — books open the
// Unlock sheet instead (onOpenBook decides), the teacher's own items stay free.
// No filter chips for now (owner, 2026-12-04: "bs All rehne do") — one list, newest and
// unopened first, with search once it gets long.

/**
 * One thing from the teacher, as a card. Anything with notes, practice and quiz (a shared
 * book, or a PDF that carries one) gets that as a button ON the card, so it is one tap
 * away instead of behind the item's own page.
 */
function ItemCard({ it, locked, onOpen, onStudy }) {
  const k = iconFor(it);
  const book = it.kind === 'book';
  const study = book || !!it.bookId;
  const fresh = !it.openedAt;
  // Home's card language: the accent stripe, tinted icon and small capital heading all take
  // the app's violet.
  const accent = DAY.violet;
  const tint = DAY.violetSoft;
  const eyebrow = (book
    ? ['Study material', it.chapters ? `${it.chapters} chapter${it.chapters === 1 ? '' : 's'}` : null]
    : [k.label, whenLabel(it.addedAt)]).filter(Boolean).join('  ·  ').toUpperCase();
  return (
    <View style={[tc.itemCard, { borderLeftColor: accent }]}>
      <Pressable onPress={book ? onStudy : onOpen} accessibilityRole="button"
        accessibilityLabel={`${it.title}. ${k.label}.${fresh ? ' New.' : ''}`}
        style={({ pressed }) => [tc.itemMain, pressed && { opacity: 0.65 }]}>
        <View style={[tc.itemIcon, { backgroundColor: tint }]}><k.Icon size={20} color={accent} strokeWidth={2.2} /></View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <View style={tc.titleRow}>
            <Text style={[tc.eyebrowSm, { color: accent }]} numberOfLines={1}>{eyebrow}</Text>
            {fresh && <View style={tc.newPill}><Text style={tc.newPillText}>NEW</Text></View>}
          </View>
          <Text style={tc.cardTitle} numberOfLines={2}>{it.title}</Text>
          {!!it.subject && <Text style={tc.meta} numberOfLines={1}>{it.subject}</Text>}
          {!book && !!it.note && <Text style={tc.notePreview} numberOfLines={2}>{it.note}</Text>}
        </View>
        <ChevronRight size={18} color={DAY.inkDim} strokeWidth={2.2} />
      </Pressable>
      {study && (
        <Pressable onPress={onStudy} accessibilityRole="button" accessibilityLabel={`Notes, practice and quiz for ${it.title}${locked ? ' (full plan)' : ''}`}
          style={({ pressed }) => [tc.studyPill, pressed && { opacity: 0.8 }]}>
          {locked ? <Lock size={14} color={DAY.violet} strokeWidth={2.4} /> : <Sparkles size={14} color={DAY.violet} strokeWidth={2.4} />}
          <Text style={tc.studyText}>Notes  ·  Practice  ·  Quiz</Text>
          <ChevronRight size={15} color={DAY.violet} strokeWidth={2.4} />
        </Pressable>
      )}
    </View>
  );
}

export function TeacherItemsList({ contentStyle, state, onOpenBook, books, locked }) {
  const { items, refreshing, load, markOpened } = state;
  const [query, setQuery] = useState('');
  const [detailId, setDetailId] = useState(null);

  const all = useMemo(() => mergeWithBooks(items || [], books || []), [items, books]);
  const list = useMemo(() => visibleItems(all, { query }), [all, query]);
  const detail = all.find((x) => x.id === detailId) || null;
  const fresh = newCount(all);

  if (!items) return <View style={tc.center}><ActivityIndicator color={DAY.violet} /></View>;

  const study = (it) => {
    if (!onOpenBook) return;
    if (it.kind === 'book') { onOpenBook(it.book); return; }
    markOpened(it);
    onOpenBook({ id: it.bookId, title: it.title, subject: it.subject });
  };

  return (
    <ScrollView contentContainerStyle={contentStyle} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load(true)} />}>
      {!all.length ? (
        <View style={tc.empty}>
          <View style={tc.emptyIcon}><Inbox size={28} color={DAY.violet} strokeWidth={2} /></View>
          <Text style={tc.emptyTitle}>Nothing from your teacher yet</Text>
          <Text style={tc.emptyText}>Worksheets, videos, notes and study material your teacher shares with you will appear here.</Text>
        </View>
      ) : (
        <>
          {all.length > 4 && (
            <View style={tc.search}>
              <Search size={16} color={DAY.inkDim} strokeWidth={2.2} />
              <TextInput value={query} onChangeText={setQuery} placeholder="Search title, subject or note" placeholderTextColor={DAY.inkDim}
                style={tc.searchInput} accessibilityLabel="Search what your teacher sent" returnKeyType="search" />
              {!!query && <Pressable onPress={() => setQuery('')} hitSlop={8} accessibilityLabel="Clear search"><X size={16} color={DAY.inkDim} strokeWidth={2.4} /></Pressable>}
            </View>
          )}
          <View style={tc.listHead}>
            <Text style={tc.listHeadText}>ALL  ·  {all.length}</Text>
            {fresh > 0 && <Text style={tc.listHeadNew}>{fresh} new</Text>}
          </View>
          {!list.length && <Text style={tc.none}>Nothing matches your search.</Text>}
          {list.map((it) => (
            <ItemCard key={it.id} it={it} locked={locked}
              onOpen={() => { setDetailId(it.id); markOpened(it); }}
              onStudy={() => study(it)} />
          ))}
          <Text style={tc.hint}>Only you can see these. Your teacher can see when you open one.</Text>
        </>
      )}
      <ContentDetail item={detail} onClose={() => setDetailId(null)} onOpenBook={onOpenBook} />
    </ScrollView>
  );
}

// One item, full page: title, subject/chapter, the admin's note, and an Open button
// (image → full-screen viewer; PDF, Word and video links → the phone's own app).
export function ContentDetail({ item, onClose, onOpenBook }) {
  const insets = useSafeAreaInsets();
  const [viewing, setViewing] = useState(false);
  // The tap that opened this page must not also press the button that appears under the
  // same finger (seen on web): ignore presses for a moment after it opens.
  const openedAt = useRef(0);
  const shownId = useRef(null);
  // Stamped during render (not in an effect), so even a tap arriving before the first
  // paint is inside the window.
  if (item && shownId.current !== item.id) { shownId.current = item.id; openedAt.current = Date.now(); }
  if (!item) shownId.current = null;
  const settled = () => Date.now() - openedAt.current > 400;
  if (!item) return null;
  const k = iconFor(item);
  const url = item.kind === 'file' ? uploadUrl(item.fileUrl) : item.kind === 'link' ? item.linkUrl : null;

  function openIt() {
    if (!url || !settled()) return;
    if (isImage(item)) setViewing(true);
    else Linking.openURL(url).catch(() => {});
  }

  return (
    <Modal visible animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <View style={[dt.root, { paddingTop: insets.top }]}>
        <View style={dt.bar}>
          <Text style={dt.barTitle}>From your teacher</Text>
          <Pressable onPress={onClose} hitSlop={12} accessibilityRole="button" accessibilityLabel="Close" style={dt.close}>
            <X size={22} color={DAY.ink} strokeWidth={2.4} />
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={{ padding: 20, paddingBottom: insets.bottom + 30 }}>
          <View style={[tc.kind, { backgroundColor: k.bg, width: 48, height: 48, borderRadius: 14 }]}><k.Icon size={24} color={k.color} strokeWidth={2.2} /></View>
          <Text style={dt.title}>{item.title}</Text>
          <Text style={dt.meta}>{[k.label, item.subject, item.chapter, `Given ${whenLabel(item.addedAt).toLowerCase()}`].filter(Boolean).join('  ·  ')}</Text>
          {!!item.note && <Text style={dt.note}>{item.note}</Text>}
          {!!item.bookId && !!onOpenBook && (
            <Pressable onPress={() => { if (!settled()) return; onClose(); onOpenBook({ id: item.bookId, title: item.title, subject: item.subject }); }}
              accessibilityRole="button" style={({ pressed }) => [dt.study, pressed && { opacity: 0.85 }]}>
              <Sparkles size={18} color="#fff" strokeWidth={2.4} />
              <Text style={dt.openText}>Notes, practice & quiz</Text>
            </Pressable>
          )}
          {!!url && (
            <Pressable onPress={openIt} accessibilityRole="button" style={({ pressed }) => [dt.open, pressed && { opacity: 0.8 }]}>
              <ExternalLink size={18} color="#fff" strokeWidth={2.4} />
              <Text style={dt.openText}>{item.kind === 'link' ? 'Open link' : isImage(item) ? 'View image' : `Open ${k.label}`}</Text>
            </Pressable>
          )}
          {item.kind === 'file' && !!item.fileName && <Text style={dt.file} numberOfLines={1}>{item.fileName}</Text>}
        </ScrollView>
      </View>
      {isImage(item) && <PhotoViewer images={[uploadUrl(item.fileUrl)]} index={viewing ? 0 : -1} onClose={() => setViewing(false)} />}
    </Modal>
  );
}

// Count for the Home tile without drawing anything.
export { newCount };

const tc = StyleSheet.create({
  card: {
    backgroundColor: DAY.card, borderRadius: 20, borderWidth: 1, borderColor: DAY.cardEdge, padding: 16, marginTop: 16,
    borderLeftWidth: 4, borderLeftColor: DAY.violet,
    shadowColor: DAY.shadow, shadowOpacity: DAY.shadowOpacity, shadowRadius: 8, shadowOffset: { width: 0, height: 2 }, elevation: 2,
  },
  listCard: { marginTop: 8, paddingVertical: 4, borderLeftWidth: 1, borderLeftColor: DAY.cardEdge },
  head: { flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 6 },
  icon: { width: 44, height: 44, borderRadius: 12, backgroundColor: DAY.violetSoft, alignItems: 'center', justifyContent: 'center' },
  eyebrow: { fontFamily: F.bold, fontSize: 11, color: DAY.violet, letterSpacing: 1.1 },
  title: { fontFamily: F.xbold, fontSize: 15, color: DAY.ink, marginTop: 3 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 11, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: DAY.cardEdge },
  rowFirst: { borderTopWidth: 0 },
  kind: { width: 36, height: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  itemTitle: { fontFamily: F.bold, fontSize: 14, color: DAY.ink, lineHeight: 19 },
  meta: { fontFamily: F.reg, fontSize: 12, color: DAY.inkSoft, marginTop: 3 },
  newTag: { color: DAY.violet, fontFamily: F.bold },
  aiTag: { color: DAY.violet, fontFamily: F.bold },
  more: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, paddingTop: 10, marginTop: 2, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: DAY.cardEdge },
  moreText: { fontFamily: F.bold, fontSize: 13, color: DAY.violet },

  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 40 },
  empty: { alignItems: 'center', paddingVertical: 48, paddingHorizontal: 24 },
  emptyIcon: { width: 60, height: 60, borderRadius: 18, backgroundColor: DAY.violetSoft, alignItems: 'center', justifyContent: 'center' },
  emptyTitle: { fontFamily: F.bold, fontSize: 16, color: DAY.ink, marginTop: 12, textAlign: 'center' },
  emptyText: { fontFamily: F.reg, fontSize: 13, color: DAY.inkSoft, marginTop: 6, textAlign: 'center', lineHeight: 19 },
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: DAY.card, borderRadius: 14, borderWidth: 1, borderColor: DAY.cardEdge, paddingHorizontal: 12, height: 44, marginBottom: 4 },
  searchInput: { flex: 1, fontFamily: F.reg, fontSize: 14, color: DAY.ink, paddingVertical: 0 },
  chips: { gap: 8, paddingVertical: 8 },
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, backgroundColor: DAY.card, borderWidth: 1, borderColor: DAY.cardEdge },
  chipOn: { backgroundColor: DAY.ink, borderColor: DAY.ink },
  chipNew: { borderColor: DAY.violet, backgroundColor: DAY.violetSoft },
  chipText: { fontFamily: F.semi, fontSize: 13, color: DAY.ink },
  chipTextOn: { color: '#fff' },
  subChip: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, backgroundColor: DAY.cardSoft },
  subChipOn: { backgroundColor: DAY.violetSoft },
  subChipText: { fontFamily: F.med, fontSize: 12.5, color: DAY.inkSoft },
  // Study Kit cards
  listHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 6, marginBottom: 10, paddingHorizontal: 2 },
  listHeadText: { fontFamily: F.bold, fontSize: 11, color: DAY.inkSoft, letterSpacing: 1.2 },
  listHeadNew: { fontFamily: F.bold, fontSize: 12, color: DAY.violet },
  itemCard: {
    backgroundColor: DAY.card, borderRadius: 20, borderWidth: 1, borderColor: DAY.cardEdge, borderLeftWidth: 4,
    marginBottom: 14, overflow: 'hidden',
    shadowColor: DAY.shadow, shadowOpacity: DAY.shadowOpacity, shadowRadius: 8, shadowOffset: { width: 0, height: 2 }, elevation: 2,
  },
  itemMain: { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 16 },
  itemIcon: { width: 44, height: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  eyebrowSm: { flexShrink: 1, fontFamily: F.bold, fontSize: 11, letterSpacing: 1.1 },
  cardTitle: { fontFamily: F.xbold, fontSize: 15, color: DAY.ink, lineHeight: 20, marginTop: 3 },
  newPill: { backgroundColor: DAY.violet, borderRadius: 999, paddingHorizontal: 7, paddingVertical: 2 },
  newPillText: { fontFamily: F.bold, fontSize: 9.5, color: '#fff', letterSpacing: 0.6 },
  notePreview: { fontFamily: F.reg, fontSize: 12.5, color: DAY.inkSoft, marginTop: 5, lineHeight: 17 },
  studyPill: {
    flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, marginHorizontal: 16, marginBottom: 14, marginTop: -2,
    paddingHorizontal: 14, borderRadius: 999, backgroundColor: DAY.violetSoft,
  },
  studyText: { flex: 1, fontFamily: F.bold, fontSize: 13.5, color: DAY.violet },
  none: { fontFamily: F.reg, fontSize: 13, color: DAY.inkSoft, paddingVertical: 16, textAlign: 'center' },
  hint: { fontFamily: F.reg, fontSize: 12, color: DAY.inkDim, marginTop: 10, textAlign: 'center' },
});

const dt = StyleSheet.create({
  root: { flex: 1, backgroundColor: DAY.bg },
  bar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: DAY.cardEdge },
  barTitle: { flex: 1, fontFamily: F.bold, fontSize: 16, color: DAY.ink },
  close: { padding: 4 },
  title: { fontFamily: F.xbold, fontSize: 22, color: DAY.ink, marginTop: 16, lineHeight: 28 },
  meta: { fontFamily: F.reg, fontSize: 13, color: DAY.inkSoft, marginTop: 6 },
  note: { fontFamily: F.reg, fontSize: 15, color: DAY.ink, marginTop: 18, lineHeight: 23 },
  open: { marginTop: 24, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: DAY.violet, borderRadius: 14, paddingVertical: 14 },
  openText: { fontFamily: F.bold, fontSize: 15, color: '#fff' },
  study: { marginTop: 24, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: DAY.violet, borderRadius: 14, paddingVertical: 14 },
  file: { fontFamily: F.reg, fontSize: 12, color: DAY.inkSoft, marginTop: 8, textAlign: 'center' },
});
