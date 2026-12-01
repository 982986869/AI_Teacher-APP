import React, { useState, useRef, useMemo, useCallback, useEffect } from 'react';
import {
  View, Text, StyleSheet, Image, Modal, Pressable, Animated, PanResponder, useWindowDimensions, StatusBar,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Maximize2, X } from 'lucide-react-native';
import { F } from './premiumTheme';

// The board card is light paper (LessonBoards' ink colours).
const INK2 = '#5B6472';
import { figureUri } from '../../api/textbooksApi';

// ── The real figure from the student's NCERT book (or a diagram the server drew
// for this slide), on the lesson board ────────────────────────────────────────
// A book figure is one finished picture with its "Figure 6.1" label and caption.
// A drawn diagram that comes in parts BUILDS while she speaks: `step` is the frame
// the Teaching Director chose for this beat (diagramSync.js) — the parts she has
// named so far, the one she is naming highlighted — and each new frame cross-fades
// in over the last. Tapping opens the finished picture full screen with pinch /
// double-tap zoom. If the picture cannot load, `renderFallback()` draws the board the
// slide would have had without it, so the student never looks at an empty card.
export default function FigureBoard({ figure, step, renderFallback }) {
  const [failed, setFailed] = useState(false);
  const [frameFailed, setFrameFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const parts = figure && figure.diagram && Array.isArray(figure.parts) ? figure.parts : [];
  const P = parts.length;
  // The frame for this beat. Before the first beat: the first part of a building
  // diagram, else the finished picture.
  const frame = P ? (Number.isInteger(step) && step >= 0 && step <= 2 * P ? step : (figure.build !== false ? 1 : 0)) : 0;
  const finalUri = figure ? figureUri(figure) : null;
  const uri = figure ? (frameFailed ? finalUri : figureUri(figure, frame)) : null;
  useEffect(() => { setFailed(false); setFrameFailed(false); }, [finalUri]);
  if (!finalUri || failed) return renderFallback ? renderFallback() : null;
  const ratio = figure.width > 0 && figure.height > 0 ? figure.width / figure.height : 4 / 3;
  // The part she is talking about now (frame numbers: diagramSync.js).
  const lit = !P || frame === 0 ? -1 : (figure.build !== false && frame <= P ? frame - 1 : frame - P - 1);
  const litLabel = lit >= 0 && parts[lit] ? parts[lit].label : '';

  return (
    <View style={s.wrap}>
      <View style={s.head}>
        <Text style={s.label}>{figure.label}</Text>
        {!!litLabel && (
          <View style={s.now} accessibilityLiveRegion="polite">
            <Text style={s.nowText} numberOfLines={1}>{litLabel}</Text>
          </View>
        )}
      </View>
      <Pressable
        onPress={() => setOpen(true)}
        accessibilityRole="imagebutton"
        accessibilityLabel={`${figure.label}${figure.text ? `: ${figure.text}` : ''}. Tap to open it full screen and zoom.`}
        style={({ pressed }) => [s.frame, pressed && { opacity: 0.85 }]}
      >
        <CrossFadeImage
          uri={uri}
          // Contain, never crop: a cut-off label is a wrong figure. Tall figures letterbox.
          style={[s.img, { aspectRatio: ratio }]}
          // A missing frame falls back to the finished picture; a missing picture to the board.
          onError={(bad) => { if (bad !== finalUri) setFrameFailed(true); else setFailed(true); }}
        />
        <View style={s.zoomHint} pointerEvents="none">
          <Maximize2 size={13} color="#fff" strokeWidth={2.4} />
        </View>
      </Pressable>
      {!!figure.text && <Text style={s.caption}>{figure.text}</Text>}
      <FigureViewer visible={open} onClose={() => setOpen(false)} uri={finalUri} figure={figure} ratio={ratio} />
    </View>
  );
}

// Two stacked images. A new `uri` loads into the hidden layer and, once it has
// loaded, fades in while the old one fades out — so the board never flashes blank
// between frames (swapping the source of a visible <Image> can show an empty frame
// on Android while it decodes).
const FADE_MS = 320;
function CrossFadeImage({ uri, style, onError }) {
  const [layers, setLayersState] = useState({ a: uri, b: null, front: 'a' });
  const layersRef = useRef(layers);
  const setLayers = (L) => { layersRef.current = L; setLayersState(L); };
  const loaded = useRef({ a: false, b: false });
  const opA = useRef(new Animated.Value(1)).current;
  const opB = useRef(new Animated.Value(0)).current;
  const pending = useRef(null);
  const anim = useRef(null);

  const fadeTo = (layer) => {
    const inV = layer === 'a' ? opA : opB;
    const outV = layer === 'a' ? opB : opA;
    if (anim.current) anim.current.stop();
    anim.current = Animated.parallel([
      Animated.timing(inV, { toValue: 1, duration: FADE_MS, useNativeDriver: true }),
      Animated.timing(outV, { toValue: 0, duration: FADE_MS, useNativeDriver: true }),
    ]);
    // The new layer is the front from now on, even if a newer frame interrupts the fade.
    setLayers({ ...layersRef.current, front: layer });
    anim.current.start();
  };

  useEffect(() => {
    const L = layersRef.current;
    if (uri === L[L.front]) { pending.current = null; return; }
    const back = L.front === 'a' ? 'b' : 'a';
    pending.current = { layer: back, uri };
    if (L[back] === uri && loaded.current[back]) { pending.current = null; fadeTo(back); return; } // already loaded behind
    loaded.current[back] = false;
    setLayers({ ...L, [back]: uri });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uri]);

  useEffect(() => () => { if (anim.current) anim.current.stop(); }, []);

  const onLoad = (layer) => () => {
    loaded.current[layer] = true;
    const p = pending.current;
    if (p && p.layer === layer && layersRef.current[layer] === p.uri) { pending.current = null; fadeTo(layer); }
  };

  return (
    <View style={style}>
      {['a', 'b'].map((layer) => (layers[layer] ? (
        <Animated.Image
          key={layer}
          source={{ uri: layers[layer] }}
          style={[StyleSheet.absoluteFill, { opacity: layer === 'a' ? opA : opB }]}
          resizeMode="contain"
          onLoad={onLoad(layer)}
          onError={() => onError && onError(layers[layer])}
        />
      ) : null))}
    </View>
  );
}

const MIN = 1;
const MAX = 5;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const dist = (t) => Math.hypot(t[0].pageX - t[1].pageX, t[0].pageY - t[1].pageY) || 1;

// Full-screen figure with pinch zoom, one-finger pan while zoomed, and double-tap to
// zoom in / back out. Hand-rolled on PanResponder like the board's own pinch: the app
// has no gesture-handler dependency, and adding one would need a new native build.
function FigureViewer({ visible, onClose, uri, figure, ratio }) {
  const { width: W, height: H } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const scale = useRef(new Animated.Value(1)).current;
  const tx = useRef(new Animated.Value(0)).current;
  const ty = useRef(new Animated.Value(0)).current;
  const cur = useRef({ s: 1, x: 0, y: 0 });
  const start = useRef(null);
  const lastTap = useRef(0);

  // The picture's laid-out box (contain inside the screen minus the caption strip).
  const boxW = W;
  const boxH = Math.max(120, H - insets.top - insets.bottom - 140);
  const fitW = Math.min(boxW, boxH * ratio);
  const fitH = fitW / ratio;

  // Keep the zoomed picture covering the screen: it may not be dragged past its edge.
  const bound = useCallback((x, y, sc) => {
    const mx = Math.max(0, (fitW * sc - boxW) / 2);
    const my = Math.max(0, (fitH * sc - boxH) / 2);
    return { x: clamp(x, -mx, mx), y: clamp(y, -my, my) };
  }, [fitW, fitH, boxW, boxH]);

  const apply = useCallback((sc, x, y, animate) => {
    const b = bound(x, y, sc);
    cur.current = { s: sc, x: b.x, y: b.y };
    if (animate) {
      Animated.parallel([
        Animated.spring(scale, { toValue: sc, useNativeDriver: true, friction: 7 }),
        Animated.spring(tx, { toValue: b.x, useNativeDriver: true, friction: 7 }),
        Animated.spring(ty, { toValue: b.y, useNativeDriver: true, friction: 7 }),
      ]).start();
    } else {
      scale.setValue(sc); tx.setValue(b.x); ty.setValue(b.y);
    }
  }, [bound, scale, tx, ty]);

  useEffect(() => { if (visible) apply(1, 0, 0, false); }, [visible, apply]);

  const responder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderGrant: (e) => {
      const t = e.nativeEvent.touches;
      start.current = t.length >= 2
        ? { pinch: true, d: dist(t), ...cur.current }
        : { pinch: false, px: t[0] ? t[0].pageX : 0, py: t[0] ? t[0].pageY : 0, moved: false, ...cur.current };
    },
    onPanResponderMove: (e) => {
      const t = e.nativeEvent.touches;
      let st = start.current;
      if (!st) return;
      // A second finger landing mid-drag turns the drag into a pinch.
      if (t.length >= 2 && !st.pinch) { st = start.current = { pinch: true, d: dist(t), ...cur.current }; }
      if (st.pinch && t.length >= 2) {
        apply(clamp(st.s * (dist(t) / st.d), MIN, MAX), st.x, st.y, false);
      } else if (!st.pinch && t.length === 1) {
        const dx = t[0].pageX - st.px;
        const dy = t[0].pageY - st.py;
        if (Math.abs(dx) + Math.abs(dy) > 6) st.moved = true;
        if (cur.current.s > 1) apply(cur.current.s, st.x + dx, st.y + dy, false);
      }
    },
    onPanResponderRelease: () => {
      const st = start.current;
      start.current = null;
      // A tap (one finger, no drag): two within 300 ms zoom in, or back out.
      if (st && !st.pinch && !st.moved) {
        const now = Date.now();
        if (now - lastTap.current < 300) {
          lastTap.current = 0;
          apply(cur.current.s > 1.2 ? 1 : 2.5, 0, 0, true);
        } else {
          lastTap.current = now;
        }
        return;
      }
      if (cur.current.s < 1.05) apply(1, 0, 0, true);
    },
    onPanResponderTerminate: () => { start.current = null; },
  }), [apply]);

  return (
    <Modal visible={visible} animationType="fade" onRequestClose={onClose} supportedOrientations={['portrait', 'landscape']} statusBarTranslucent>
      <StatusBar barStyle="light-content" />
      <View style={[v.root, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
        <View style={[v.stage, { height: boxH }]} {...responder.panHandlers}>
          <Animated.View style={{ width: fitW, height: fitH, transform: [{ translateX: tx }, { translateY: ty }, { scale }] }}>
            <Image source={{ uri }} style={{ width: '100%', height: '100%' }} resizeMode="contain" accessibilityLabel={figure.label} />
          </Animated.View>
        </View>
        <View style={v.footer}>
          <Text style={v.label}>{figure.label}</Text>
          {!!figure.text && <Text style={v.caption} numberOfLines={3}>{figure.text}</Text>}
          <Text style={v.hint}>Pinch or double-tap to zoom</Text>
        </View>
        <Pressable onPress={onClose} style={[v.close, { top: insets.top + 10 }]} accessibilityRole="button" accessibilityLabel="Close the figure" hitSlop={12}>
          <X size={22} color="#fff" strokeWidth={2.4} />
        </Pressable>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  wrap: { width: '100%', alignItems: 'stretch' },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 6, minHeight: 20 },
  label: { fontSize: 11, fontFamily: F.black, fontWeight: '900', letterSpacing: 0.8, color: INK2, textTransform: 'uppercase', flexShrink: 0 },
  // The part she is talking about — the same amber as its highlight in the picture.
  now: { flexShrink: 1, backgroundColor: '#FFF0C2', borderColor: '#E09A00', borderWidth: 1, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 2 },
  nowText: { fontSize: 12, fontWeight: '700', color: '#7A4D00', fontFamily: F.bold },
  frame: { borderRadius: 10, borderWidth: 1, borderColor: '#E4E4DF', backgroundColor: '#fff', overflow: 'hidden', padding: 4 },
  img: { width: '100%', maxHeight: 320 },
  zoomHint: { position: 'absolute', right: 6, bottom: 6, width: 24, height: 24, borderRadius: 12, backgroundColor: 'rgba(17,24,39,0.55)', alignItems: 'center', justifyContent: 'center' },
  caption: { marginTop: 6, fontSize: 12, lineHeight: 17, fontStyle: 'italic', color: INK2, fontFamily: F.reg },
});

const v = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0B0D12' },
  stage: { width: '100%', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  footer: { flex: 1, paddingHorizontal: 20, paddingTop: 10, justifyContent: 'flex-start' },
  label: { color: '#fff', fontSize: 13, fontWeight: '900', letterSpacing: 0.6, fontFamily: F.black },
  caption: { color: 'rgba(255,255,255,0.82)', fontSize: 13, lineHeight: 18, marginTop: 4, fontStyle: 'italic', fontFamily: F.reg },
  hint: { color: 'rgba(255,255,255,0.45)', fontSize: 11, marginTop: 8, fontFamily: F.reg },
  close: { position: 'absolute', right: 14, width: 40, height: 40, borderRadius: 20, backgroundColor: 'rgba(255,255,255,0.14)', alignItems: 'center', justifyContent: 'center' },
});
