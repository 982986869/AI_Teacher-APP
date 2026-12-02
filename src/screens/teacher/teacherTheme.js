// src/screens/teacher/teacherTheme.js
// The teacher app wears the app's own theme: the Cuemath-style light system in
// src/theme/nightTheme.js (`N` — misnamed, it is light). The same palette drives the student's
// Sessions screen, the auth flow, AI Teacher and the dock. Yellow #FFC629 is a FILL (hero,
// highlights, chips), buttons are near-black #111111, cards are white with a 16px radius
// and a soft shadow on a #F7F7F8 page, and type is Space Grotesk.
//
// Yellow on white fails contrast as TEXT, so accent-coloured text and icons use N.dot
// (#8A6A00), the same hue darkened. Every teacher screen reads its colours from here, so a
// change to the app theme is one file away.
//
// Fonts: Space Grotesk is NOT loaded app-wide (App.js loads Nunito/Manrope/Poppins/…);
// each screen that uses it loads it. TeacherDashboardScreen does, with TEACHER_FONTS, and
// renders nothing until they are in — so the sheets it hosts get them too.
import {
  SpaceGrotesk_400Regular, SpaceGrotesk_500Medium, SpaceGrotesk_600SemiBold, SpaceGrotesk_700Bold,
} from '@expo-google-fonts/space-grotesk';
import { N, NFONT, NSHADOW } from '../../theme/nightTheme';

export const TEACHER_FONTS = { SpaceGrotesk_400Regular, SpaceGrotesk_500Medium, SpaceGrotesk_600SemiBold, SpaceGrotesk_700Bold };

// reg · med · semi · bold · xbold (Space Grotesk stops at 700, so xbold is 700 too —
// headings separate by size).
export const F = { ...NFONT, xbold: NFONT.bold };

export const T = {
  page: N.page,                // #F7F7F8 — white cards read as raised on it
  card: N.card,
  edge: N.cardEdge,
  fill: N.cardSoft,            // inputs, chips, empty states
  ink: N.ink,
  soft: N.inkSoft,
  dim: N.inkDim,
  // The accent. Kept under the name `violet` so the screens did not have to change:
  // `violet` is the accent as TEXT/ICON (dark gold), `violetSoft` its tint.
  violet: N.dot,
  violetSoft: N.violetSoft,
  hero: N.heroB,               // the yellow "next lesson" card
  heroInk: N.ink,
  heroChip: 'rgba(255,255,255,0.6)',
  black: N.btn,
  white: N.btnInk,
  green: N.green,
  greenSoft: N.greenSoft,
  red: N.red,
  redSoft: N.redSoft,
  amber: N.amber,
  amberSoft: N.amberSoft,
  blue: N.blue,
  blueSoft: N.blueSoft,
  yellowSoft: N.violetSoft,
  yellowEdge: N.orbB,
};

// The card every section sits in.
export const CARD = {
  backgroundColor: N.card, borderRadius: N.radius, borderWidth: 1, borderColor: N.cardEdge,
  ...NSHADOW,
};

// Eyebrow: 11px bold uppercase, in the accent's text colour.
export const EYEBROW = { fontFamily: F.bold, fontSize: 11, letterSpacing: 1.1, color: N.dot, textTransform: 'uppercase' };

// A student's avatar: two initials (first and last word, so "Demo Student A" → "DA") on a
// pastel from the theme's family, picked from the pair id so each student keeps the same
// colour everywhere.
const AVATARS = [
  [N.tintSun, N.tintSunInk], [N.tintMint, N.tintMintInk], [N.tintLilac, N.tintLilacInk],
  [N.tintSky, N.tintSkyInk], [N.tintPeach, N.tintPeachInk],
];
export function avatarTone(key) {
  let h = 0;
  for (const c of String(key || '')) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const [bg, fg] = AVATARS[h % AVATARS.length];
  return { bg, fg };
}
export function initials(name) {
  const w = String(name || '?').trim().split(/\s+/);
  return ((w[0] || '?')[0] + (w.length > 1 ? w[w.length - 1][0] : '')).toUpperCase();
}
