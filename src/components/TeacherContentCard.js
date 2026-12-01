// src/components/TeacherContentCard.js
// "From your teacher" on Home: files, video links and notes an admin gave THIS student
// (admin web → Student Content). Hidden entirely when there is none — a section with
// nothing in it is never shown. New items carry a "New" tag until opened; opening one
// tells the server, so the admin sees "Opened".
// Data: GET /api/my-content, POST /api/my-content/:id/opened.
import React, { useCallback, useState } from 'react';
import { View, Text, StyleSheet, Pressable, Modal, ScrollView, Linking } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import { Gift, FileText, Image as ImageIcon, CirclePlay, StickyNote, ChevronDown, ChevronUp, ChevronRight, X, ExternalLink } from 'lucide-react-native';
import { getMyContent, markContentOpened } from '../api/teachingApi';
import { PhotoViewer } from './HomeworkPhotos';
import { DAY, DFONT as F } from '../theme/dayTheme';

const SHOW = 3;
const isImage = (it) => it.kind === 'file' && /^image\//.test(it.fileMime || '');

function iconFor(it) {
  if (it.kind === 'link') return { Icon: CirclePlay, color: DAY.red, bg: DAY.redSoft, label: 'Video / link' };
  if (it.kind === 'note') return { Icon: StickyNote, color: DAY.amber, bg: DAY.amberSoft, label: 'Note' };
  if (isImage(it)) return { Icon: ImageIcon, color: DAY.green, bg: DAY.greenSoft, label: 'Image' };
  return { Icon: FileText, color: DAY.blue, bg: DAY.blueSoft, label: (it.fileMime || '').includes('pdf') ? 'PDF' : 'File' };
}

function when(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const days = Math.floor((Date.now() - d.getTime()) / 86400000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return `${days} days ago`;
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

export default function TeacherContentCard() {
  const [items, setItems] = useState(null);
  const [open, setOpen] = useState(false);
  const [detailId, setDetailId] = useState(null);

  const load = useCallback(() => {
    let alive = true;
    // Best-effort: a failed load (or a server without this feature yet) just hides the card.
    getMyContent().then((list) => { if (alive) setItems(list); }).catch(() => { if (alive) setItems([]); });
    return () => { alive = false; };
  }, []);
  useFocusEffect(load);

  if (!items || !items.length) return null;

  const fresh = items.filter((x) => !x.openedAt).length;
  const list = open ? items : items.slice(0, SHOW);

  function markOpened(it) {
    if (it.openedAt) return;
    setItems((all) => all.map((x) => (x.id === it.id ? { ...x, openedAt: new Date().toISOString() } : x)));
    markContentOpened(it.id).catch(() => {});
  }
  function show(it) { setDetailId(it.id); markOpened(it); }

  return (
    <View style={tc.card}>
      <View style={tc.head}>
        <View style={tc.icon}><Gift size={20} color={DAY.blue} strokeWidth={2} /></View>
        <View style={{ flex: 1 }}>
          <Text style={tc.eyebrow}>FROM YOUR TEACHER</Text>
          <Text style={tc.title}>
            {items.length} item{items.length === 1 ? '' : 's'} for you
            {fresh ? <Text style={{ color: DAY.blue }}>{`  ·  ${fresh} new`}</Text> : null}
          </Text>
        </View>
      </View>

      {list.map((it) => {
        const k = iconFor(it);
        return (
          <Pressable key={it.id} onPress={() => show(it)} accessibilityRole="button" accessibilityLabel={`${it.title}. ${k.label}. Open it.`}
            style={({ pressed }) => [tc.row, pressed && { opacity: 0.6 }]}>
            <View style={[tc.kind, { backgroundColor: k.bg }]}><k.Icon size={18} color={k.color} strokeWidth={2.2} /></View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={tc.itemTitle} numberOfLines={2}>{it.title}</Text>
              <Text style={tc.meta} numberOfLines={1}>
                {!it.openedAt && <Text style={{ color: DAY.blue, fontFamily: F.bold }}>New  ·  </Text>}
                {[k.label, it.subject, when(it.addedAt)].filter(Boolean).join(' · ')}
              </Text>
            </View>
            <ChevronRight size={18} color={DAY.inkDim} strokeWidth={2.2} />
          </Pressable>
        );
      })}

      {items.length > SHOW && (
        <Pressable onPress={() => setOpen((o) => !o)} accessibilityRole="button" style={tc.more}>
          <Text style={tc.moreText}>{open ? 'Show less' : `Show all (${items.length})`}</Text>
          {open ? <ChevronUp size={16} color={DAY.blue} strokeWidth={2.4} /> : <ChevronDown size={16} color={DAY.blue} strokeWidth={2.4} />}
        </Pressable>
      )}

      <ContentDetail item={items.find((x) => x.id === detailId) || null} onClose={() => setDetailId(null)} />
    </View>
  );
}

// One item, full page: title, subject/chapter, the admin's note, and an Open button
// (image → full-screen viewer; PDF, Word and video links → the phone's own app).
function ContentDetail({ item, onClose }) {
  const insets = useSafeAreaInsets();
  const [viewing, setViewing] = useState(false);
  if (!item) return null;
  const k = iconFor(item);
  const url = item.kind === 'file' ? item.fileUrl : item.kind === 'link' ? item.linkUrl : null;

  function openIt() {
    if (!url) return;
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
          <Text style={dt.meta}>{[k.label, item.subject, item.chapter, `Given ${when(item.addedAt).toLowerCase()}`].filter(Boolean).join('  ·  ')}</Text>
          {!!item.note && <Text style={dt.note}>{item.note}</Text>}
          {!!url && (
            <Pressable onPress={openIt} accessibilityRole="button" style={({ pressed }) => [dt.open, pressed && { opacity: 0.8 }]}>
              <ExternalLink size={18} color="#fff" strokeWidth={2.4} />
              <Text style={dt.openText}>{item.kind === 'link' ? 'Open link' : isImage(item) ? 'View image' : `Open ${k.label}`}</Text>
            </Pressable>
          )}
          {item.kind === 'file' && !!item.fileName && <Text style={dt.file} numberOfLines={1}>{item.fileName}</Text>}
        </ScrollView>
      </View>
      {isImage(item) && <PhotoViewer images={[item.fileUrl]} index={viewing ? 0 : -1} onClose={() => setViewing(false)} />}
    </Modal>
  );
}

const tc = StyleSheet.create({
  card: {
    backgroundColor: DAY.card, borderRadius: 20, borderWidth: 1, borderColor: DAY.cardEdge, padding: 16, marginTop: 16,
    borderLeftWidth: 4, borderLeftColor: DAY.blue,
    shadowColor: DAY.shadow, shadowOpacity: DAY.shadowOpacity, shadowRadius: 8, shadowOffset: { width: 0, height: 2 }, elevation: 2,
  },
  head: { flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 6 },
  icon: { width: 44, height: 44, borderRadius: 12, backgroundColor: DAY.blueSoft, alignItems: 'center', justifyContent: 'center' },
  eyebrow: { fontFamily: F.bold, fontSize: 11, color: DAY.blue, letterSpacing: 1.1 },
  title: { fontFamily: F.xbold, fontSize: 15, color: DAY.ink, marginTop: 3 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: DAY.cardEdge },
  kind: { width: 36, height: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  itemTitle: { fontFamily: F.bold, fontSize: 14, color: DAY.ink, lineHeight: 19 },
  meta: { fontFamily: F.reg, fontSize: 12, color: DAY.inkSoft, marginTop: 3 },
  more: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: DAY.cardEdge },
  moreText: { fontFamily: F.bold, fontSize: 13, color: DAY.blue },
});

const dt = StyleSheet.create({
  root: { flex: 1, backgroundColor: DAY.bg },
  bar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: DAY.cardEdge },
  barTitle: { flex: 1, fontFamily: F.bold, fontSize: 16, color: DAY.ink },
  close: { padding: 4 },
  title: { fontFamily: F.xbold, fontSize: 22, color: DAY.ink, marginTop: 16, lineHeight: 28 },
  meta: { fontFamily: F.reg, fontSize: 13, color: DAY.inkSoft, marginTop: 6 },
  note: { fontFamily: F.reg, fontSize: 15, color: DAY.ink, marginTop: 18, lineHeight: 23 },
  open: { marginTop: 24, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: DAY.blue, borderRadius: 14, paddingVertical: 14 },
  openText: { fontFamily: F.bold, fontSize: 15, color: '#fff' },
  file: { fontFamily: F.reg, fontSize: 12, color: DAY.inkSoft, marginTop: 8, textAlign: 'center' },
});
