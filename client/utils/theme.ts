import { Platform } from 'react-native';

// ─────────────────────────────────────────────────────────────────────────────
// VELA DESIGN LANGUAGE — "Flair"
// Complete redesign. Replaces the old Aurora glass theme system entirely.
//
// Five schemes built from tonal Material-style palettes:
//   berry · citrus · aquatic · sunset · noir (AMOLED)
// Four light schemes + one true-black dark scheme. Same token API as before
// (skyTop/skyBottom/glass/aurora1/aurora2/bubbles/…) so every screen across the
// app picks up the new look through the existing theme plumbing.
// ─────────────────────────────────────────────────────────────────────────────

export const ACCENT_COLORS = {
  berry: '#801D78',
  amber: '#f59e0b',
  orange: '#ea580c',
  emerald: '#10b981',
  teal: '#0d9488',
  indigo: '#6366f1',
  rose: '#f43f5e',
  blue: '#0284c7',
  violet: '#801D78',
  pink: '#f43f5e',
};

// Accent "energy": two-stop gradient that tints the send button and active
// states. Curated as vivid, saturated pairs that stay legible on light and
// dark surfaces.
export const ACCENT_AURORA: Record<keyof typeof ACCENT_COLORS, [string, string]> = {
  berry: ['#801D78', '#C97EB6'],
  amber: ['#ea8b0d', '#fbd788'],
  orange: ['#e65a1c', '#ffb488'],
  emerald: ['#0c9d6e', '#7ae2bf'],
  teal: ['#0d9488', '#5eead4'],
  indigo: ['#5457ec', '#a4afff'],
  rose: ['#e01a4d', '#fb9fb9'],
  blue: ['#0a70d4', '#7ec8fb'],
  violet: ['#801D78', '#C97EB6'],
  pink: ['#e01a4d', '#fb9fb9'],
};

export function hexToRgba(hex: string, alpha: number): string {
  const [r, g, b] = parseHex(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function parseHex(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim();
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
      return [r, g, b];
    }
  } else if (clean.length >= 6) {
    const r = parseInt(clean.substring(0, 2), 16);
    const g = parseInt(clean.substring(2, 4), 16);
    const b = parseInt(clean.substring(4, 6), 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
      return [r, g, b];
    }
  }
  return [0, 0, 0];
}

export function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHex(hex).map((c) => {
    const norm = c / 255;
    return norm <= 0.04045 ? norm / 12.92 : Math.pow((norm + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(hexA: string, hexB: string): number {
  const lumA = relativeLuminance(hexA);
  const lumB = relativeLuminance(hexB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

export function hueOf(hex: string): number {
  const [r, g, b] = parseHex(hex).map((c) => c / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  if (delta === 0) return 0;
  let h = 0;
  if (max === r) {
    h = ((g - b) / delta) % 6;
  } else if (max === g) {
    h = (b - r) / delta + 2;
  } else {
    h = (r - g) / delta + 4;
  }
  h = Math.round(h * 60);
  if (h < 0) h += 360;
  return h % 360;
}

export function hueDiff(hueA: number, hueB: number): number {
  const diff = Math.abs(hueA - hueB) % 360;
  return diff > 180 ? 360 - diff : diff;
}

export function getContrastForeground(hex: string): string {
  const [r, g, b] = parseHex(hex);
  const yiq = (r * 299 + g * 587 + b * 114) / 1000;
  return yiq >= 150 ? '#1D1B20' : '#ffffff';
}

export type AccentName = keyof typeof ACCENT_COLORS;
export type ThemeName = 'berry' | 'citrus' | 'aquatic' | 'sunset' | 'noir' | 'chrome';

// Tone tokens: sky = page gradient, glass = surface, aurora = the scheme's
// signature gradient pair. Bubbles get their own tonal tints.
export interface AuroraTokens {
  skyTop: string;
  skyBottom: string;
  glass: string;
  glassBorder: string;
  aurora1: string;
  aurora2: string;
  glow: string;
  status: string;
  codeBg: string;
  codeFg: string;
}

export interface ThemeColors extends AuroraTokens {
  background: string;
  card: string;
  border: string;
  text: string;
  textMuted: string;
  textDark: string;
  bubbleUser: string;
  bubbleUserBorder: string;
  bubbleAssistant: string;
  bubbleAssistantBorder: string;
  /** Legacy optional field; falls back inside index.tsx when absent. */
  bubbleBack?: string;
}

export const THEME_COLORS: Record<ThemeName, ThemeColors> & { oled: ThemeColors } = {
  // ── Berry · tonal lavender-violet (signature scheme, default) ──
  berry: {
    background: '#FBF7FE',
    card: '#FFFFFF',
    border: '#E8E0F2',
    text: '#1D1B20',
    textMuted: '#4B4654',
    textDark: '#4B4654',
    bubbleUser: '#EFE7FF',
    bubbleUserBorder: '#DACCFA',
    bubbleAssistant: '#F3F0F7',
    bubbleAssistantBorder: '#E6E1EC',
    skyTop: '#F2EAFA',
    skyBottom: '#FBF7FE',
    glass: 'rgba(255, 255, 255, 0.92)',
    glassBorder: '#E8E0F2',
    aurora1: '#801D78',
    aurora2: '#C97EB6',
    glow: 'rgba(128, 29, 120, 0.32)',
    status: '#801D78',
    codeBg: '#221C2C',
    codeFg: '#EBE6F4',
  },
  // ── Citrus · cream + tangerine ──
  citrus: {
    background: '#FFFBF2',
    card: '#FFFFFF',
    border: '#F2E3CC',
    text: '#292018',
    textMuted: '#5D5345',
    textDark: '#6A5D4E',
    bubbleUser: '#FFEED6',
    bubbleUserBorder: '#F5D8A6',
    bubbleAssistant: '#F7F1E7',
    bubbleAssistantBorder: '#EAE0D2',
    skyTop: '#FFF1DA',
    skyBottom: '#FFFBF2',
    glass: 'rgba(255, 255, 255, 0.92)',
    glassBorder: '#F2E3CC',
    aurora1: '#F0740A',
    aurora2: '#FDBD6D',
    glow: 'rgba(240, 116, 10, 0.3)',
    status: '#B45309',
    codeBg: '#2C2317',
    codeFg: '#FFF3DF',
  },
  // ── Aquatic · mint mist + deep teal ──
  aquatic: {
    background: '#F2FAF9',
    card: '#FFFFFF',
    border: '#D5EAE7',
    text: '#112726',
    textMuted: '#4C6866',
    textDark: '#4F7370',
    bubbleUser: '#D2F7EE',
    bubbleUserBorder: '#ABE7DA',
    bubbleAssistant: '#EEF5F4',
    bubbleAssistantBorder: '#E0EAE8',
    skyTop: '#E5F6F4',
    skyBottom: '#F2FAF9',
    glass: 'rgba(255, 255, 255, 0.92)',
    glassBorder: '#D5EAE7',
    aurora1: '#0A8F7F',
    aurora2: '#5BDEC8',
    glow: 'rgba(10, 143, 127, 0.3)',
    status: '#0A8F7F',
    codeBg: '#0F2624',
    codeFg: '#D8F5EF',
  },
  // ── Sunset · blush + coral ember ──
  sunset: {
    background: '#FFF6F4',
    card: '#FFFFFF',
    border: '#F5DCD5',
    text: '#2B1614',
    textMuted: '#6E4C46',
    textDark: '#7A5F59',
    bubbleUser: '#FFE2DA',
    bubbleUserBorder: '#F9C4B8',
    bubbleAssistant: '#F8EFEA',
    bubbleAssistantBorder: '#EBE3DE',
    skyTop: '#FFE6E0',
    skyBottom: '#FFF6F4',
    glass: 'rgba(255, 255, 255, 0.92)',
    glassBorder: '#F5DCD5',
    aurora1: '#D9482B',
    aurora2: '#FFB39F',
    glow: 'rgba(217, 72, 43, 0.3)',
    status: '#C2410C',
    codeBg: '#301713',
    codeFg: '#FFE6DD',
  },
  // ── Noir · dark atmosphere + neon lavender (AMOLED) ──
  noir: {
    background: '#050505',
    card: '#141419',
    border: '#26262E',
    text: '#F1EEF7',
    textMuted: '#A8A5B5',
    textDark: '#5E5B6B',
    bubbleUser: '#1D1B26',
    bubbleUserBorder: '#2D2A3A',
    bubbleAssistant: '#17161D',
    bubbleAssistantBorder: '#26262E',
    skyTop: '#090807',
    skyBottom: '#0B0A10',
    glass: 'rgba(255, 255, 255, 0.05)',
    glassBorder: '#26262E',
    aurora1: '#B87BF2',
    aurora2: '#E3CDFA',
    glow: 'rgba(184, 123, 242, 0.34)',
    status: '#E3CDFA',
    codeBg: '#0A090D',
    codeFg: '#E7E2F2',
  },
  // ── Chrome · cold silver / steel atmosphere ──
  chrome: {
    background: '#0B0D10',
    card: '#14171C',
    border: '#242933',
    text: '#EEF2F7',
    textMuted: '#A9B6C4',
    textDark: '#6F7D8C',
    bubbleUser: '#1C2128',
    bubbleUserBorder: '#2D3540',
    bubbleAssistant: '#15191E',
    bubbleAssistantBorder: '#242933',
    skyTop: '#0E1116',
    skyBottom: '#0B0D10',
    glass: 'rgba(255, 255, 255, 0.05)',
    glassBorder: '#242933',
    aurora1: '#9BAEC2',
    aurora2: '#D2DEEC',
    glow: 'rgba(155, 174, 194, 0.32)',
    status: '#B7C9D9',
    codeBg: '#0D1014',
    codeFg: '#E1E7EE',
  },
  // ── OLED · backward-compatibility alias pointing to warm-black OLED tokens ──
  oled: {
    background: '#050505',
    card: '#141419',
    border: '#26262E',
    text: '#F1EEF7',
    textMuted: '#A8A5B5',
    textDark: '#5E5B6B',
    bubbleUser: '#1D1B26',
    bubbleUserBorder: '#2D2A3A',
    bubbleAssistant: '#17161D',
    bubbleAssistantBorder: '#26262E',
    skyTop: '#090807',
    skyBottom: '#0B0A10',
    glass: 'rgba(255, 255, 255, 0.05)',
    glassBorder: '#26262E',
    aurora1: '#B87BF2',
    aurora2: '#E3CDFA',
    glow: 'rgba(184, 123, 242, 0.34)',
    status: '#E3CDFA',
    codeBg: '#0A090D',
    codeFg: '#E7E2F2',
  },
};

export interface AuroraGradient {
  acc1: string;
  acc2: string;
  glow: string;
  onAccent: string;
}

// Accent = energy override; falls back to the scheme's signature pair.
const auroraCache = new Map<string, AuroraGradient>();

export function getAurora(
  accentColor?: AccentName,
  theme?: ThemeName
): AuroraGradient {
  const cacheKey = `${accentColor ?? ''}::${theme ?? ''}`;
  const cached = auroraCache.get(cacheKey);
  if (cached) return cached;
  let result: AuroraGradient;
  if (accentColor && ACCENT_AURORA[accentColor]) {
    const [acc1, acc2] = ACCENT_AURORA[accentColor];
    result = { acc1, acc2, glow: hexToRgba(acc1, 0.35), onAccent: getContrastForeground(acc1) };
  } else {
    const t = (theme && THEME_COLORS[theme]) || undefined;
    const acc1 = t?.aurora1 ?? THEME_COLORS.berry.aurora1;
    const acc2 = t?.aurora2 ?? THEME_COLORS.berry.aurora2;
    result = {
      acc1,
      acc2,
      glow: t?.glow ?? THEME_COLORS.berry.glow,
      onAccent: getContrastForeground(acc1),
    };
  }
  auroraCache.set(cacheKey, result);
  return result;
}

// ── Scroll-craft type scale ──
// Body sizes carry lineHeight (≥1.5 ratio) and letterSpacing (tracking tightens
// as size grows); display sizes (title/logo) carry their own negative tracking.
export const FONT_SIZES = {
  small: {
    text: 12,
    sub: 10,
    title: 16,
    logo: 24,
    lineHeight: 18,
    subLineHeight: 15,
    letterSpacing: 0.1,
    titleLetterSpacing: -0.1,
    logoLetterSpacing: -0.3,
  },
  medium: {
    text: 14,
    sub: 12,
    title: 20,
    logo: 32,
    lineHeight: 21,
    subLineHeight: 18,
    letterSpacing: 0.1,
    titleLetterSpacing: -0.2,
    logoLetterSpacing: -0.4,
  },
  large: {
    text: 17,
    sub: 14,
    title: 24,
    logo: 38,
    lineHeight: 26,
    subLineHeight: 21,
    letterSpacing: 0,
    titleLetterSpacing: -0.3,
    logoLetterSpacing: -0.5,
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// ASTRYX DESIGN TOKENS (Meta Astryx Design System integration)
// Concentric radius hierarchy & control rhythm
// R_inner = max(0, R_outer - padding)
// ─────────────────────────────────────────────────────────────────────────────
export const ASTRYX_RADII = {
  none: 0,
  inner: 6,      // badges, small tags, nested indicators
  element: 10,   // inputs, compact controls, segmented items
  card: 16,      // standard content cards, messages, popovers
  container: 20, // major sections, modals, empty state cards
  surface: 26,   // screen containers, bottom sheets, composer shells
  full: 9999,    // circular buttons, pills, status dots
} as const;

export const ASTRYX_SPACING = {
  xs: 4,
  sm: 6,
  md: 8,
  base: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  xxxl: 32,
} as const;

export interface FontSizes {
  text: number;
  sub: number;
  title: number;
  logo: number;
  /** Body line-height for `text`, ≥1.5× the text size (dark: +5%). */
  lineHeight: number;
  /** Body line-height for `sub`. */
  subLineHeight: number;
  /** Tracking for body text; tightens as size grows. */
  letterSpacing: number;
  /** Negative tracking for the `title` display size. */
  titleLetterSpacing: number;
  /** Negative tracking for the `logo` display size. */
  logoLetterSpacing: number;
  /** Dark-mode compensation bumps this one step heavier than light. */
  fontWeight?: '400' | '500' | '600' | '700' | '800' | '900';
}

// Two families max: display (headings/brand) and text (body/UI). Do not add a
// third — role is expressed through weight and tracking, not extra families.
export const FONTS: { display: string; text: string } = {
  display: Platform.select({
    ios: 'System',
    android: 'sans-serif',
    web: 'System',
    default: 'sans-serif',
  })!,
  text: Platform.select({
    ios: 'System',
    android: 'sans-serif',
    web: 'System',
    default: 'sans-serif',
  })!,
};

const DARK_THEMES: readonly string[] = ['noir', 'chrome', 'oled'];

/** Dark grounds need airier, roomier text so light-on-dark doesn't look thin. */
export function isDarkTheme(theme: ThemeName | 'oled'): boolean {
  return DARK_THEMES.includes(theme);
}

const WEIGHT_RAMP = ['400', '500', '600', '700', '800', '900'] as const;
type Weight = (typeof WEIGHT_RAMP)[number];

/** One step heavier on the weight ramp (e.g. 400 → 500). */
function heavierWeight(weight: Weight): Weight {
  const idx = WEIGHT_RAMP.indexOf(weight);
  return idx === -1 || idx === WEIGHT_RAMP.length - 1 ? weight : WEIGHT_RAMP[idx + 1];
}

/**
 * Theme-aware type scale. Dark themes compensate: +5% line-height,
 * +0.1 tracking, and a fontWeight one step heavier than the light default.
 * Results are cached per (theme, size) so callers can rely on stable object
 * identity across renders (React.memo comparators compare `sizes`).
 */
const typeScaleCache = new Map<string, FontSizes>();

export function getTypeScale(theme: ThemeName | 'oled', size: keyof typeof FONT_SIZES): FontSizes {
  const cacheKey = `${theme}::${size}`;
  const cached = typeScaleCache.get(cacheKey);
  if (cached) {
    return cached;
  }
  const base = FONT_SIZES[size];
  const lightEntry: FontSizes = { ...base, fontWeight: '400' };
  const computed: FontSizes = isDarkTheme(theme)
    ? (() => {
        const round1 = (v: number) => Math.round(v * 10) / 10;
        return {
          ...base,
          lineHeight: round1(base.lineHeight * 1.05),
          subLineHeight: round1(base.subLineHeight * 1.05),
          letterSpacing: round1(base.letterSpacing + 0.1),
          titleLetterSpacing: round1(base.titleLetterSpacing + 0.1),
          logoLetterSpacing: round1(base.logoLetterSpacing + 0.1),
          fontWeight: heavierWeight('400'),
        };
      })()
    : lightEntry;
  typeScaleCache.set(cacheKey, computed);
  return computed;
}

export interface StatusTone {
  bg: string;
  fg: string;
}

export interface StatusTones {
  success: StatusTone;
  warning: StatusTone;
  danger: StatusTone;
  neutral: StatusTone;
}

export function getStatusTones(dark: boolean): StatusTones {
  return dark
    ? {
        success: { bg: 'rgba(16, 185, 129, 0.16)', fg: '#34D399' },
        warning: { bg: 'rgba(245, 158, 11, 0.16)', fg: '#FBBF24' },
        danger: { bg: 'rgba(239, 68, 68, 0.16)', fg: '#F87171' },
        neutral: { bg: 'rgba(148, 163, 184, 0.16)', fg: '#CBD5E1' },
      }
    : {
        success: { bg: 'rgba(16, 185, 129, 0.14)', fg: '#047857' },
        warning: { bg: 'rgba(245, 158, 11, 0.14)', fg: '#B45309' },
        danger: { bg: 'rgba(239, 68, 68, 0.14)', fg: '#B91C1C' },
        neutral: { bg: 'rgba(100, 116, 139, 0.12)', fg: '#475569' },
      };
}
