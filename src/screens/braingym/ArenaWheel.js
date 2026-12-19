// src/screens/braingym/ArenaWheel.js
// Cuemath ARENA wheel: a 3-segment radar — STRATEGY GAME (top-left, green) ·
// LOGIC PUZZLE (top-right, grey) · SPEED RUSH (bottom). Tap a segment to select it
// (it turns white), then START launches that game. Each segment → a different game.
import React, { useState, useRef, useEffect } from 'react';
import {
  View, Text, StyleSheet, Platform, TouchableOpacity, Dimensions, Animated, Easing,
} from 'react-native';
import StatusBar from '../../components/FocusStatusBar';
import { SafeAreaView } from 'react-native-safe-area-context';
import { BG } from './palette';
import Svg, { Path, Circle, Rect, Line, Polygon, G, Text as SvgText, TextPath, Defs } from 'react-native-svg';
import { useAuth } from '../../context/AuthContext';
import { play } from '../../utils/sound';
import { pressSpring, PRESS_SCALE } from './motion';
import ArcTabs from './ArcTabs';
import { reportWarn } from '../../utils/errorLog';

const { width: SCREEN_W } = Dimensions.get('window');
const WHEEL = Math.min(SCREEN_W - 56, 300);
const VB = 300, C = 150, R = 132, RC = 56, RTEXT = 112, RICON = 86;

const polar = (r, d) => ({ x: C + r * Math.sin((d * Math.PI) / 180), y: C - r * Math.cos((d * Math.PI) / 180) });
const fx = (n) => (+n).toFixed(2);
const slice = (a0, a1) => {
  const p1 = polar(R, a0), p2 = polar(R, a1), lg = a1 - a0 > 180 ? 1 : 0;
  return `M ${C} ${C} L ${fx(p1.x)} ${fx(p1.y)} A ${R} ${R} 0 ${lg} 1 ${fx(p2.x)} ${fx(p2.y)} Z`;
};
const ringArc = (a0, a1, r) => {
  const p1 = polar(r, a0), p2 = polar(r, a1), lg = a1 - a0 > 180 ? 1 : 0;
  return `M ${fx(p1.x)} ${fx(p1.y)} A ${r} ${r} 0 ${lg} 1 ${fx(p2.x)} ${fx(p2.y)}`;
};

// STRATEGY top-left · LOGIC top-right · SPEED RUSH bottom (matches the screenshot)
const SEGS = [
  // `base` is the fill of the segment that is currently selected. It was a green
  // (#1C7A45) that belonged to no other Brain Gym surface; it is the shared accent
  // now, so Arena stops being the one tab that changes the product's colour.
  { key: 'strategy', label: 'STRATEGY GAME', a0: 240, a1: 360, mid: 300, base: BG.accentDeep },
  { key: 'logic',    label: 'LOGIC PUZZLE',  a0: 0,   a1: 120, mid: 60,  base: BG.ring },
  { key: 'sticks',   label: 'MATCHSTICKS',   a0: 120, a1: 240, mid: 180, base: BG.ring },
];
const GAME_NAME = { sticks: 'Matchstick Move', strategy: 'Rectangle It', logic: 'Logic Puzzle' };
const RADAR = [22, 38, 54, 70, 150, 168, 186];

// The START hub is a HEXAGON, as in the reference — the same flat-top helper the
// practice and workout hubs use, so all three centres are the same object.
const hexPath = (cx, cy, r) => Array.from({ length: 6 }, (_, i) => {
  const a = (i * 60) * Math.PI / 180;
  return `${i ? 'L' : 'M'} ${cx + r * Math.cos(a)} ${cy + r * Math.sin(a)}`;
}).join(' ') + ' Z';

function Icon({ k, x, y, selected }) {
  if (k === 'sticks') {                            // two crossed matchsticks (amber)
    const col = selected ? '#1A1A1F' : '#F2A93B';
    return (
      <G>
        <Rect x={x - 12} y={y - 3} width={24} height={5} rx={2.5} fill={col} transform={`rotate(-18 ${x} ${y})`} />
        <Rect x={x - 12} y={y - 1} width={24} height={5} rx={2.5} fill={col} transform={`rotate(18 ${x} ${y})`} />
      </G>
    );
  }
  if (k === 'strategy') {                          // 2×2 dots (Rectangle It)
    const o = 7;
    const col = selected ? '#1A1A1F' : '#CFF5E0';
    return (
      <G>
        {[[-o, -o], [o, -o], [-o, o], [o, o]].map((d, i) => <Circle key={i} cx={x + d[0]} cy={y + d[1]} r={3} fill={col} />)}
      </G>
    );
  }
  // logic: a small cluster of circles
  const col = selected ? '#1A1A1F' : '#6A6A72';
  return (
    <G>
      <Circle cx={x - 7} cy={y - 2} r={4} fill={col} />
      <Circle cx={x + 5} cy={y - 6} r={4} fill={col} />
      <Circle cx={x + 6} cy={y + 6} r={3.4} fill={col} />
    </G>
  );
}

export default function ArenaWheel({ stats = null, onStartGame, onTabPress, onBack }) {
  const { user } = useAuth();
  const name = user?.name || 'Player';
  const grade = user?.grade || 'G11';
  const [selected, setSelected] = useState('sticks');

  // ── Motion ──────────────────────────────────────────────────────────────────
  const enter = useRef(new Animated.Value(0)).current;      // one-shot entrance
  const pulse = useRef(new Animated.Value(0)).current;      // gentle START breathing
  const pressStart = useRef(new Animated.Value(1)).current; // START press feedback
  const selScale = useRef(new Animated.Value(1)).current;   // wheel punch on select
  const subPop = useRef(new Animated.Value(1)).current;     // subtitle pop on select
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    Animated.timing(enter, { toValue: 1, duration: 520, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 1, duration: 1200, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
      Animated.timing(pulse, { toValue: 0, duration: 1200, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
    ]));
    loop.start();
    return () => { mounted.current = false; loop.stop(); };
  }, [enter, pulse]);

  // Tap a segment → soft click, a little wheel "punch" and a subtitle pop (never a snap).
  const selectSeg = (key) => {
    if (key === selected) return;
    setSelected(key);
    try { play('tick'); } catch (e) { reportWarn('braingym/ArenaWheel.js:selectSeg', e); }
    selScale.setValue(1);
    Animated.sequence([
      Animated.timing(selScale, { toValue: 1.04, duration: 90, easing: Easing.out(Easing.quad), useNativeDriver: true }),
      Animated.spring(selScale, { toValue: 1, useNativeDriver: true, damping: 9, stiffness: 180, mass: 0.7 }),
    ]).start();
    subPop.setValue(0.82);
    Animated.spring(subPop, { toValue: 1, useNativeDriver: true, damping: 10, stiffness: 200, mass: 0.7 }).start();
  };

  const startGame = () => { try { play('whoosh'); } catch (e) { reportWarn('braingym/ArenaWheel.js:startGame', e); } onStartGame && onStartGame(selected); };

  const enterScale = enter.interpolate({ inputRange: [0, 1], outputRange: [0.88, 1] });
  const pulseScale = pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.05] });
  const subRise = enter.interpolate({ inputRange: [0, 1], outputRange: [10, 0] });

  return (
    <SafeAreaView style={st.safe}>
      <StatusBar barStyle="light-content" backgroundColor="#0B0B0D" />

      {/* header */}
      <View style={st.header}>
        <View style={st.userRow}>
          <TouchableOpacity onPress={onBack} style={st.back} activeOpacity={0.85} accessibilityLabel="Back">
            <Text style={st.backTxt}>‹</Text>
          </TouchableOpacity>
          <View style={st.avatar}><Text style={{ fontSize: 20 }}>😎</Text></View>
          <View>
            <Text style={st.name}>{name}<Text style={st.grade}> {grade}</Text></Text>
            {!!stats && <Text style={st.xp}>{stats.xp} XP</Text>}
          </View>
        </View>
        <View style={st.stats}>
          {!!stats && <View style={st.boltPill} accessibilityLabel={`${stats.streak} day streak`}><Text style={{ fontSize: 12, color: '#FDE68A' }}>🔥 {stats.streak}</Text></View>}
          <View style={st.badge}><Text style={{ fontSize: 13 }}>🏆</Text></View>
        </View>
      </View>

      <View style={st.infoWrap}><View style={st.info}><Text style={st.infoTxt}>i</Text></View></View>

      {/* wheel */}
      <View style={st.wheelWrap}>
        <Animated.View style={{ width: WHEEL, height: WHEEL, opacity: enter, transform: [{ scale: Animated.multiply(enterScale, selScale) }] }}>
          <Svg width={WHEEL} height={WHEEL} viewBox={`0 0 ${VB} ${VB}`}>
            <Defs>
              {SEGS.filter((s) => s.mid !== 180).map((s) => (
                <Path key={'p' + s.key} id={`arc-${s.key}`} d={ringArc(s.a0 + 12, s.a1 - 12, RTEXT)} />
              ))}
            </Defs>

            {RADAR.map((r, i) => (
              <Circle key={i} cx={C} cy={C} r={r} fill="none" stroke={i % 3 === 0 ? '#1C1C22' : '#141418'} strokeWidth={1} />
            ))}

            {/* segments (tappable to select) */}
            {SEGS.map((s) => {
              const sel = s.key === selected;
              return (
                <Path key={s.key} d={slice(s.a0, s.a1)}
                  fill={sel ? '#FFFFFF' : s.base}
                  stroke={sel ? '#FFFFFF' : '#2A2A30'} strokeWidth={sel ? 2 : 1.5}
                  onPress={() => selectSeg(s.key)} />
              );
            })}

            <Circle cx={C} cy={C} r={RC + 6} fill={BG.bg} />
            {/* The hub itself: a soft ring of the accent, then the white plate. */}
            <Path d={hexPath(C, C, RC + 4)} fill={BG.accent} opacity={0.22} />
            <Path d={hexPath(C, C, RC)} fill="#FFFFFF" />

            {/* icons */}
            {SEGS.map((s) => { const p = polar(RICON, s.mid); return <Icon key={'ic' + s.key} k={s.key} x={p.x} y={p.y} selected={s.key === selected} />; })}

            {/* labels */}
            {SEGS.map((s) => {
              const sel = s.key === selected;
              // The unselected label lifts on whichever segment carries the accent.
              // White when selected. This used to take accentInk, which is
              // near-black — fine over a light fill, invisible over the dark
              // segments that Logic and Matchsticks actually have.
              const color = sel ? BG.ink : s.base === BG.accentDeep ? BG.accentLit : BG.sub;
              if (s.mid === 180) {
                const p = polar(RTEXT, 180);
                return <SvgText key={'lbl-' + s.key} x={p.x} y={p.y + 4} fill={color} fontSize={11} fontWeight="800" letterSpacing={2} textAnchor="middle">{s.label}</SvgText>;
              }
              return (
                <SvgText key={'lbl-' + s.key} fill={color} fontSize={10.5} fontWeight="800" letterSpacing={2}>
                  <TextPath href={`#arc-${s.key}`} startOffset="50%" textAnchor="middle">{s.label}</TextPath>
                </SvgText>
              );
            })}
          </Svg>

          {/* START hub */}
          <Animated.View style={[st.start, {
            left: WHEEL / 2, top: WHEEL / 2, width: (WHEEL * 2 * RC) / VB, height: (WHEEL * 2 * RC) / VB,
            marginLeft: -(WHEEL * RC) / VB, marginTop: -(WHEEL * RC) / VB,
            transform: [{ scale: Animated.multiply(pulseScale, pressStart) }],
          }]}>
            <TouchableOpacity activeOpacity={0.9} onPress={startGame}
              onPressIn={() => pressSpring(pressStart, PRESS_SCALE).start()}
              onPressOut={() => pressSpring(pressStart, 1).start()}
              style={st.startInner} accessibilityRole="button" accessibilityLabel={`Start ${GAME_NAME[selected]}`}>
              <Text style={st.startTxt}>START</Text>
            </TouchableOpacity>
          </Animated.View>
        </Animated.View>

        {/* Two-tone, per the reference: the game's first word takes the accent and
            the rest stays white, so the name reads as a title rather than a label.
            Split on the first space; a single-word name simply stays all accent. */}
        <Animated.Text style={[st.subtitle, { opacity: enter, transform: [{ translateY: subRise }, { scale: subPop }] }]}>
          <Text style={{ color: BG.accent }}>{(GAME_NAME[selected] || '').split(' ')[0]}</Text>
          {(GAME_NAME[selected] || '').includes(' ') && (
            <Text>{' ' + (GAME_NAME[selected] || '').split(' ').slice(1).join(' ')}</Text>
          )}
        </Animated.Text>
        <Animated.Text style={[st.hintTap, { opacity: enter }]}>tap a segment to switch game</Animated.Text>
      </View>

      {/* bottom tabs */}
      <ArcTabs active="arena" onTabPress={onTabPress} />
    </SafeAreaView>
  );
}

const st = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#0B0B0D' },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 12 },
  userRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  back: { width: 34, height: 34, borderRadius: 17, backgroundColor: '#16161A', borderWidth: 1.5, borderColor: '#2C2C30', alignItems: 'center', justifyContent: 'center' },
  backTxt: { color: '#fff', fontSize: 22, fontWeight: '900', marginTop: -3 },
  avatar: { width: 40, height: 40, borderRadius: 20, backgroundColor: BG.accent, alignItems: 'center', justifyContent: 'center' },
  name: { color: '#fff', fontSize: 16, fontWeight: '900', letterSpacing: -0.2 },
  grade: { color: '#8E8E93', fontSize: 9, fontWeight: '800' },
  xp: { color: BG.accentLit, fontSize: 12, fontWeight: '800', marginTop: 1 },
  stats: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  boltPill: { borderWidth: 1.5, borderColor: '#5A4A12', backgroundColor: '#231D08', borderRadius: 14, paddingHorizontal: 10, paddingVertical: 5 },
  badge: { width: 32, height: 32, borderRadius: 16, backgroundColor: '#16161A', borderWidth: 1.5, borderColor: '#2C2C30', alignItems: 'center', justifyContent: 'center' },
  badgeRed: { backgroundColor: '#E0322E', borderColor: '#E0322E' },
  badgeRedTxt: { color: '#fff', fontSize: 12, fontWeight: '900' },

  infoWrap: { alignItems: 'flex-end', paddingHorizontal: 20, marginTop: 2 },
  info: { width: 26, height: 26, borderRadius: 13, borderWidth: 1.5, borderColor: '#2C2C30', alignItems: 'center', justifyContent: 'center' },
  infoTxt: { color: '#8E8E93', fontSize: 13, fontWeight: '900', fontStyle: 'italic' },

  wheelWrap: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  // Transparent: the white hexagon is drawn in the SVG behind, so this is only
  // the touch target and the label.
  start: { position: 'absolute', alignItems: 'center', justifyContent: 'center' },
  startInner: { width: '100%', height: '100%', alignItems: 'center', justifyContent: 'center' },
  startTxt: { color: '#0B0B0D', fontSize: 18, fontWeight: '900', letterSpacing: 0.5 },
  subtitle: { color: '#fff', fontSize: 19, fontWeight: '900', marginTop: 22, letterSpacing: -0.2 },
  hintTap: { color: '#6E6E77', fontSize: 11, fontWeight: '700', marginTop: 6 },
});
