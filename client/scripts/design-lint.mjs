#!/usr/bin/env node
/**
 * Scroll-craft design guardrail (WF-447-05 / wayfinder #452).
 *
 * The mechanical half of the taste floor codified in docs/DESIGN.md. Scans the
 * React Native sources for refuse-list patterns that can be caught statically;
 * error-level findings fail CI, warnings only print. Behavioural and motion
 * invariants stay in __tests__/motion.test.ts (the ease-in checks here are
 * belt-and-braces with its source audit).
 *
 * Scanned by default (relative to client/): app/, components/, styles/ and
 * utils/theme.ts. __tests__ is never scanned, so the deliberately-bad
 * fixtures under __tests__/fixtures/design-lint stay out of real runs — point
 * the script at them explicitly with --root to exercise it.
 *
 * Usage:
 *   node scripts/design-lint.mjs [--root <dir>] [--allowlist <file>] [--json] [--strict]
 *
 * Allowlist (scripts/design-lint-allowlist.json): an array of
 *   { "file": "app/foo.tsx", "rule": "<rule id>", "reason": "why this exists" }
 * Entries suppress every finding of that rule in that file. An entry without
 * a non-empty `reason` (or with an unknown `rule`) fails the lint, so every
 * exception stays documented.
 *
 * Exit codes: 0 = clean (warnings allowed unless --strict is set),
 * 1 = errors found, warnings found under --strict, allowlist invalid, or unused allowlist entries.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(SCRIPT_DIR, '..');

// ── CLI ──────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
function argValue(flag) {
  const i = argv.indexOf(flag);
  return i !== -1 && i + 1 < argv.length ? argv[i + 1] : undefined;
}
const explicitRoot = argValue('--root');
const ROOT = path.resolve(explicitRoot || DEFAULT_ROOT);
const explicitAllowlist = argValue('--allowlist');
const ALLOWLIST_PATH = path.resolve(
  explicitAllowlist ||
    (explicitRoot
      ? path.join(ROOT, 'scripts', 'design-lint-allowlist.json')
      : path.join(SCRIPT_DIR, 'design-lint-allowlist.json'))
);
const AS_JSON = argv.includes('--json');
const STRICT = argv.includes('--strict');

/** Dirs walked recursively, plus the single token file under utils/. */
const SCAN_DIRS = ['app', 'components', 'styles'];
const SCAN_FILES = ['utils/theme.ts'];
const SCAN_EXT = /\.(ts|tsx)$/;
const SKIP_DIRS = new Set(['node_modules', '__tests__']);

const REGEX_PREV_KEYWORDS = new Set([
  'return',
  'throw',
  'case',
  'in',
  'of',
  'typeof',
  'void',
  'delete',
  'await',
  'yield',
  'else',
  'do',
  'new',
]);

const REGEX_PREV_CHARS = new Set([
  '(',
  '[',
  '{',
  ',',
  ';',
  ':',
  '?',
  '!',
  '=',
  '&',
  '|',
  '^',
  '~',
  '+',
  '-',
  '*',
  '/',
  '%',
]);

const JSX_PREV_CHARS = new Set([
  '(',
  '[',
  '{',
  ',',
  ';',
  ':',
  '?',
  '!',
  '=',
  '&',
  '|',
  '>',
]);

// ── Lexer ────────────────────────────────────────────────────────────────────
function lex(source, isTsx = true) {
  const n = source.length;
  const commentRanges = [];
  const stringRanges = [];
  const templateRanges = [];
  const strings = [];
  const jsxTexts = [];

  const lineAt = (idx) => {
    let line = 1;
    for (let i = 0; i < idx && i < n; i++) if (source[i] === '\n') line++;
    return line;
  };

  function prevNonWsIndex(idx) {
    let k = idx - 1;
    while (k >= 0 && /\s/.test(source[k])) k--;
    return k;
  }

  function prevWordAt(idx) {
    let start = idx;
    while (start > 0 && /[A-Za-z0-9_$]/.test(source[start - 1])) start--;
    return source.slice(start, idx + 1);
  }

  function isRegexStart(slashIdx) {
    if (slashIdx > 0 && source[slashIdx - 1] === '<') return false;
    const prev = prevNonWsIndex(slashIdx);
    if (prev < 0) return true;
    const ch = source[prev];
    if (REGEX_PREV_CHARS.has(ch)) return true;
    if (ch === '>' && prev > 0 && source[prev - 1] === '=') return true; // =>
    if (/[A-Za-z0-9_$]/.test(ch)) {
      return REGEX_PREV_KEYWORDS.has(prevWordAt(prev));
    }
    return false;
  }

  function readRegexLiteral(start, end) {
    let i = start + 1;
    let inClass = false;
    while (i < end) {
      const c = source[i];
      if (c === '\\') { i += 2; continue; }
      if (c === '\n') return i;
      if (c === '[') { inClass = true; i++; continue; }
      if (c === ']') { inClass = false; i++; continue; }
      if (c === '/' && !inClass) {
        i++;
        while (i < end && /[a-zA-Z]/.test(source[i])) i++;
        stringRanges.push([start, i]);
        return i;
      }
      i++;
    }
    return i;
  }

  function isJsxOpeningStart(ltIdx, end) {
    if (!isTsx || ltIdx + 1 >= end) return false;
    const next = source[ltIdx + 1];
    const isFragment = next === '>';
    if (!isFragment && !/[A-Za-z_$]/.test(next)) return false;

    const prev = prevNonWsIndex(ltIdx);
    if (prev >= 0) {
      const ch = source[prev];
      if (JSX_PREV_CHARS.has(ch)) {
        // OK
      } else if (/[A-Za-z0-9_$]/.test(ch)) {
        if (!REGEX_PREV_KEYWORDS.has(prevWordAt(prev))) return false;
      } else {
        return false;
      }
    }

    if (isFragment) return true;

    let j = ltIdx + 1;
    while (j < end && /[A-Za-z0-9_$.]/.test(source[j])) j++;
    while (j < end && /\s/.test(source[j])) j++;
    if (j >= end) return false;
    // Generic arrow `<T,>` or `<T extends ...>` is TS, not JSX.
    if (source[j] === ',') return false;
    if (source.slice(j, j + 7) === 'extends' && /\s/.test(source[j + 7] || '')) return false;
    return true;
  }

  function readQuoted(start, end) {
    let i = start + 1;
    while (i < end) {
      const c = source[i];
      if (c === '\\') { i += 2; continue; }
      if (c === '\n') return i;
      if (c === source[start]) return i + 1;
      i++;
    }
    return i;
  }

  function readBraceBlock(openBraceIdx, end) {
    let depth = 1;
    let j = openBraceIdx + 1;
    while (j < end) {
      const d = source[j];
      if (d === '{') { depth++; j++; continue; }
      if (d === '}') { depth--; if (depth === 0) break; j++; continue; }
      if (d === '`') { j = readTemplate(j, end); continue; }
      if (d === '/' && source[j + 1] === '/') {
        const nl = source.indexOf('\n', j);
        const stop = nl === -1 ? end : Math.min(nl, end);
        commentRanges.push([j, stop]);
        j = stop;
        continue;
      }
      if (d === '/' && source[j + 1] === '*') {
        const close = source.indexOf('*/', j + 2);
        const stop = close === -1 ? end : Math.min(close + 2, end);
        commentRanges.push([j, stop]);
        j = stop;
        continue;
      }
      if (d === "'" && j > openBraceIdx + 1 && /[A-Za-z0-9]/.test(source[j - 1])) {
        j++;
        continue;
      }
      if (d === "'" || d === '"') {
        const litEnd = readQuoted(j, end);
        const text = source.slice(j + 1, Math.min(litEnd - 1, end)).replace(/\\(.)/g, '$1');
        if (text.length > 0) strings.push({ text, line: lineAt(j) });
        stringRanges.push([j, litEnd]);
        j = litEnd;
        continue;
      }
      if (d === '/' && isRegexStart(j)) {
        j = readRegexLiteral(j, end);
        continue;
      }
      if (d === '<' && isJsxOpeningStart(j, end)) {
        j = readJsxElement(j, end);
        continue;
      }
      j++;
    }
    return Math.min(j + 1, end);
  }

  function readJsxElement(start, end) {
    let i = start + 1;
    if (source[i] === '>') {
      i++;
    } else {
      // Read opening tag name + attributes until `>` or `/>`.
      while (i < end) {
        const c = source[i];
        const c2 = source[i + 1];
        if (c === '/' && c2 === '>') {
          return i + 2;
        }
        if (c === '>') {
          i++;
          break;
        }
        if (c === '/' && c2 === '/') {
          const nl = source.indexOf('\n', i);
          const stop = nl === -1 ? end : Math.min(nl, end);
          commentRanges.push([i, stop]);
          i = stop;
          continue;
        }
        if (c === '/' && c2 === '*') {
          const close = source.indexOf('*/', i + 2);
          const stop = close === -1 ? end : Math.min(close + 2, end);
          commentRanges.push([i, stop]);
          i = stop;
          continue;
        }
        if (c === "'" || c === '"') {
          const litEnd = readQuoted(i, end);
          const text = source.slice(i + 1, Math.min(litEnd - 1, end)).replace(/\\(.)/g, '$1');
          if (text.length > 0) strings.push({ text, line: lineAt(i) });
          stringRanges.push([i, litEnd]);
          i = litEnd;
          continue;
        }
        if (c === '`') {
          i = readTemplate(i, end);
          continue;
        }
        if (c === '{') {
          i = readBraceBlock(i, end);
          continue;
        }
        i++;
      }
    }

    // Read JSX children until closing tag `</...>`.
    let textStart = i;
    const flushText = (to) => {
      if (to <= textStart) return;
      const raw = source.slice(textStart, to);
      if (raw.trim().length > 0) {
        jsxTexts.push({ text: raw.trim(), line: lineAt(textStart) });
        stringRanges.push([textStart, to]);
      }
    };

    while (i < end) {
      const c = source[i];
      if (c === '{') {
        flushText(i);
        i = readBraceBlock(i, end);
        textStart = i;
        continue;
      }
      if (c === '<') {
        flushText(i);
        if (source[i + 1] === '/') {
          const closeGt = source.indexOf('>', i + 2);
          return closeGt === -1 ? end : Math.min(closeGt + 1, end);
        }
        if (isJsxOpeningStart(i, end)) {
          i = readJsxElement(i, end);
          textStart = i;
          continue;
        }
      }
      i++;
    }
    flushText(i);
    return i;
  }

  function readTemplate(start, end) {
    const line = lineAt(start);
    const pushChunk = (from, to) => {
      if (to > from) {
        const text = source.slice(from, to).replace(/\\(.)/g, '$1');
        if (text.trim().length > 0) strings.push({ text, line });
      }
    };
    let i = start + 1;
    let chunkStart = i;
    while (i < end) {
      const c = source[i];
      if (c === '\\') { i += 2; continue; }
      if (c === '`') {
        pushChunk(chunkStart, i);
        stringRanges.push([start, i + 1]);
        templateRanges.push({ start, end: i + 1, line });
        return i + 1;
      }
      if (c === '$' && source[i + 1] === '{') {
        pushChunk(chunkStart, i);
        i = readBraceBlock(i + 1, end);
        chunkStart = i;
        continue;
      }
      i++;
    }
    pushChunk(chunkStart, i);
    stringRanges.push([start, i]);
    templateRanges.push({ start, end: i, line });
    return i;
  }

  function scanExpression(start, end) {
    let i = start;
    while (i < end) {
      const c = source[i];
      const c2 = source[i + 1];
      if (c === '/' && c2 === '/') {
        const nl = source.indexOf('\n', i);
        const stop = nl === -1 ? end : Math.min(nl, end);
        commentRanges.push([i, stop]);
        i = stop;
        continue;
      }
      if (c === '/' && c2 === '*') {
        const close = source.indexOf('*/', i + 2);
        const stop = close === -1 ? end : Math.min(close + 2, end);
        commentRanges.push([i, stop]);
        i = stop;
        continue;
      }
      if (c === '/' && isRegexStart(i)) {
        i = readRegexLiteral(i, end);
        continue;
      }
      if (c === "'" && i > start && /[A-Za-z0-9]/.test(source[i - 1])) {
        // Apostrophe inside text (e.g. Don't) — never a valid JS string start.
        i++;
        continue;
      }
      if (c === "'" || c === '"') {
        const litEnd = readQuoted(i, end);
        const text = source.slice(i + 1, Math.min(litEnd - 1, end)).replace(/\\(.)/g, '$1');
        if (text.length > 0) strings.push({ text, line: lineAt(i) });
        stringRanges.push([i, litEnd]);
        i = litEnd;
        continue;
      }
      if (c === '`') { i = readTemplate(i, end); continue; }
      if (c === '<' && isJsxOpeningStart(i, end)) {
        i = readJsxElement(i, end);
        continue;
      }
      i++;
    }
  }

  scanExpression(0, n);

  const blankRanges = (ranges) => {
    const arr = source.split('');
    for (const [from, to] of ranges) {
      for (let i = from; i < to && i < arr.length; i++) {
        if (arr[i] !== '\n') arr[i] = ' ';
      }
    }
    return arr.join('');
  };

  const code = blankRanges(commentRanges);
  const templates = templateRanges.map(({ start, end, line }) => ({
    text: code.slice(start, end),
    line,
  }));

  return {
    code,
    codeNoStrings: blankRanges(commentRanges.concat(stringRanges)),
    strings,
    jsxTexts,
    templates,
  };
}

// ── Colour helpers ───────────────────────────────────────────────────────────
function hexToRgb(hex) {
  const clean = hex.replace('#', '');
  if (clean.length === 3) {
    return [0, 1, 2].map((i) => parseInt(clean[i] + clean[i], 16));
  }
  if (clean.length >= 6) {
    return [0, 2, 4].map((i) => parseInt(clean.slice(i, i + 2), 16));
  }
  return null;
}

function rgbToHsl(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  const delta = max - min;
  if (delta === 0) return { s: 0, l };
  const s = delta / (1 - Math.abs(2 * l - 1));
  return { s, l };
}

function parseColorLiteral(raw) {
  const value = raw.trim().toLowerCase();
  let rgb = null;
  let a = 1;
  if (value.startsWith('#')) {
    rgb = hexToRgb(value);
  } else {
    const m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(value);
    if (m) {
      rgb = [Number(m[1]), Number(m[2]), Number(m[3])];
      if (m[4] !== undefined) a = Number(m[4]);
    }
  }
  if (!rgb || rgb.some((v) => Number.isNaN(v))) return null;
  const { s, l } = rgbToHsl(rgb[0], rgb[1], rgb[2]);
  return { s, l, a };
}

const NEON_MIN_SATURATION = 0.5;
const NEON_MIN_LIGHTNESS = 0.4;
const NEON_MIN_ALPHA = 0.35;
function isNeon(color) {
  return (
    color !== null &&
    color.a >= NEON_MIN_ALPHA &&
    color.s >= NEON_MIN_SATURATION &&
    color.l >= NEON_MIN_LIGHTNESS
  );
}

// ── Rules ────────────────────────────────────────────────────────────────────
const RULES = [
  {
    id: 'no-pure-black-background',
    severity: 'error',
    description: "background/backgroundColor set to '#000' or '#000000' — grounds are tinted, never pure black",
  },
  {
    id: 'no-black-shadow',
    severity: 'error',
    description: "shadowColor '#000'/'#000000' — shadows are tinted to the canvas hue via utils/elevation.ts",
  },
  {
    id: 'no-ease-in',
    severity: 'error',
    description: "Easing.in(/Easing.inOut( or 'ease-in' — ease-out curves only (mirrors __tests__/motion.test.ts)",
  },
  {
    id: 'no-transition-all',
    severity: 'error',
    description: "transition: 'all' — transitions name the property they animate",
  },
  {
    id: 'no-neon-glow-text',
    severity: 'error',
    description: 'textShadowRadius > 0 with a bright saturated textShadowColor — glowing text is refused',
  },
  {
    id: 'no-gradient-text',
    severity: 'error',
    description: 'MaskedView + LinearGradient in one component recipe — gradient text is refused',
  },
  {
    id: 'emoji-standalone-label',
    severity: 'warn',
    description: 'emoji as a standalone label/icon slot — use text labels or a real icon set',
  },
  {
    id: 'copy-filler-verb',
    severity: 'warn',
    description: 'filler verbs in string copy: elevate/seamless/unleash/next-gen/revolutionize/supercharge',
  },
  {
    id: 'copy-em-dash',
    severity: 'warn',
    description: 'em dash (—) inside user-facing copy — prefers period or comma',
  },
  {
    id: 'left-border-overkill',
    severity: 'warn',
    description: 'borderLeftWidth > 1 — left accent bars on cards are refused',
  },
  {
    id: 'no-pure-black-anywhere',
    severity: 'error',
    description: "color/borderColor/tintColor/textShadowColor set to '#000' or '#000000' — pure black is refused (scrim rgba(0,0,0,...) stays exempt)",
  },
  {
    id: 'no-raw-shadow-literal',
    severity: 'warn',
    description: 'shadowColor set to raw hex/rgb literal outside utils/elevation.ts or utils/theme.ts — tint via utils/elevation.ts',
  },
  {
    id: 'no-off-scale-elevation',
    severity: 'warn',
    description: 'numeric elevation not in {0, 2, 4, 8} — stay on the elevation scale',
  },
  {
    id: 'no-native-driver-false',
    severity: 'error',
    description: 'useNativeDriver: false or omitted on Animated.timing/spring — run transform/opacity animations on the native driver',
  },
  {
    id: 'no-long-animation-duration',
    severity: 'warn',
    description: 'duration > 300ms inside an Animated call — keep UI animations <= 300ms',
  },
  {
    id: 'copy-emoji-in-label',
    severity: 'warn',
    description: 'emoji inside short UI string/JSX label (< 60 chars) — use text labels or a real icon set',
  },
  {
    id: 'copy-en-dash-sentence',
    severity: 'warn',
    description: 'spaced en dash ( – ) inside user-facing copy — use a period or comma in prose copy',
  },
  {
    id: 'no-fabricated-metric-precision',
    severity: 'warn',
    description: 'template literal formatting tok/s, fps, or ms with .toFixed(2)+ — avoid fabricated precision',
  },
];
const SEVERITY_OF = Object.fromEntries(RULES.map((r) => [r.id, r.severity]));
const RULE_IDS = new Set(RULES.map((r) => r.id));

const EMOJI_CLASS = '[\\u{1F000}-\\u{1FAFF}\\u{2600}-\\u{26FF}]';
const HAS_EMOJI = new RegExp(EMOJI_CLASS, 'u');
const EMOJI_COPY_CHAR = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/u;
const TYPOGRAPHIC_GLYPHS = /[✓✕◀▶⟳‹›·•]/g;
const EMOJI_NODE_CONTENT = `(?:\\s|${EMOJI_CLASS}|\\u{FE0F}|\\u{200D})`;
const EMOJI_ONLY = new RegExp(`^${EMOJI_NODE_CONTENT}+$`, 'u');

const PURE_BLACK_BG = /background(?:Color)?\s*:\s*(['"])#(?:000000|000)\1/g;
const PURE_BLACK_SHADOW = /shadowColor\s*:\s*(['"])#(?:000000|000)\1/g;
const PURE_BLACK_ANYWHERE = /\b(color|border(?:Top|Bottom|Left|Right|Start|End)?Color|tintColor|textShadowColor)\s*(?::|=\s*\{?)\s*(['"])#(?:000000|000)\2/gi;
const RAW_SHADOW_LITERAL = /\bshadowColor\s*:\s*(['"])(?:#[0-9a-fA-F]{3,8}|rgba?\s*\([^'"]+\))\1/gi;
const SHADOW_LITERAL_EXEMPT = new Set(['utils/elevation.ts', 'utils/theme.ts']);
const ELEVATION_PROP = /\belevation\s*(?::\s*|=\s*\{\s*)(-?\d+(?:\.\d+)?)\b(?:\s*\})?/g;
const ALLOWED_ELEVATIONS = new Set([0, 2, 4, 8]);
const NATIVE_DRIVER_FALSE = /\buseNativeDriver\s*:\s*false\b/g;
const ANIMATED_CALL_START = /\bAnimated\.(?:timing|spring)\s*\(/g;
const ANIMATED_DURATION = /\bduration\s*:\s*(\d+(?:\.\d+)?)\b/g;
const MAX_ANIMATION_DURATION_MS = 300;
const HIGH_PRECISION_TO_FIXED = /\.toFixed\s*\(\s*(?:[2-9]|\d{2,})\s*\)/;
const METRIC_UNIT = /\b(?:tok\/s|fps|ms)\b/i;
const BANNED_CURVE_API = /Easing\.in(?:Out)?\s*\(/g;
const TRANSITION_ALL = /transition\s*:\s*(['"])all\b\1?/g;
const TEXT_SHADOW_RADIUS = /textShadowRadius\s*:\s*(\d+(?:\.\d+)?)/g;
const TEXT_SHADOW_COLOR = /textShadowColor\s*:\s*(['"])([^'"]+)\1/g;
const LEFT_BORDER = /borderLeftWidth\s*:\s*(\d+(?:\.\d+)?)/g;
const FILLER_VERB = /\b(elevate|elevates|elevated|elevating|seamless|seamlessly|unleash|unleashes|unleashing|next-gen|nextgen|revolutionize|revolutionizes|revolutionized|revolutionizing|revolutionary|supercharge|supercharges|supercharged|supercharging)\b/gi;
const LINE_OF = (code, idx) => code.slice(0, idx).split('\n').length;

function isInsideAnimatedCall(src, idx) {
  let parenDepth = 0;
  const limit = Math.max(0, idx - 500);
  for (let i = idx - 1; i >= limit; i--) {
    const ch = src[i];
    if (ch === ';') return false;
    if (ch === ')') {
      parenDepth++;
    } else if (ch === '(') {
      parenDepth--;
      if (parenDepth < 0) {
        const before = src.slice(Math.max(0, i - 40), i);
        return /\bAnimated\.\w+\s*$/.test(before);
      }
    }
  }
  return false;
}

function findEnclosingObjectBounds(src, idx) {
  let depth = 0;
  let start = -1;
  for (let i = idx - 1; i >= 0; i--) {
    const ch = src[i];
    if (ch === '}') depth++;
    else if (ch === '{') {
      if (depth === 0) {
        start = i;
        break;
      }
      depth--;
    }
  }
  if (start === -1) return null;
  depth = 0;
  for (let i = start; i < src.length; i++) {
    const ch = src[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return [start, i + 1];
    }
  }
  return null;
}

function findSecondArgObjectRange(src, openParenIdx) {
  let parenDepth = 1;
  let braceDepth = 0;
  let bracketDepth = 0;
  let i = openParenIdx + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '(') parenDepth++;
    else if (ch === ')') {
      parenDepth--;
      if (parenDepth === 0) return null;
    } else if (ch === '{') braceDepth++;
    else if (ch === '}') braceDepth--;
    else if (ch === '[') bracketDepth++;
    else if (ch === ']') bracketDepth--;
    else if (ch === ',' && parenDepth === 1 && braceDepth === 0 && bracketDepth === 0) {
      i++;
      while (i < src.length && /\s/.test(src[i])) i++;
      if (src[i] !== '{') return null;
      const objStart = i;
      let d = 0;
      while (i < src.length) {
        if (src[i] === '{') d++;
        else if (src[i] === '}') {
          d--;
          if (d === 0) return [objStart, i + 1];
        }
        i++;
      }
      return null;
    }
    i++;
  }
  return null;
}

function findMaskedViewSpans(src) {
  const spans = [];
  const openRe = /<MaskedView\b/g;
  for (const m of src.matchAll(openRe)) {
    const start = m.index;
    const closeIdx = src.indexOf('</MaskedView>', start);
    let end = closeIdx !== -1 ? closeIdx + '</MaskedView>'.length : -1;
    if (end === -1) {
      // Self-closing `<MaskedView ... />`
      let braceDepth = 0;
      for (let i = start + '<MaskedView'.length; i < src.length - 1; i++) {
        if (src[i] === '{') braceDepth++;
        else if (src[i] === '}') braceDepth--;
        else if (braceDepth === 0 && src[i] === '/' && src[i + 1] === '>') {
          end = i + 2;
          break;
        }
      }
    }
    if (end !== -1) {
      spans.push({ start, text: src.slice(start, end) });
    }
  }
  return spans;
}

/** Scan one file; returns unsuppressed findings. */
function scanFile(absPath, relPath) {
  const source = fs.readFileSync(absPath, 'utf8');
  const isTsx = relPath.endsWith('.tsx') || relPath.endsWith('.jsx');
  const { code, codeNoStrings, strings, jsxTexts, templates } = lex(source, isTsx);
  const findings = [];
  const add = (rule, line, message) =>
    findings.push({ rule, severity: SEVERITY_OF[rule], file: relPath, line, message });

  for (const m of code.matchAll(PURE_BLACK_BG)) {
    add('no-pure-black-background', LINE_OF(code, m.index), `pure black ground '${m[0].trim().slice(0, 40)}'`);
  }
  for (const m of code.matchAll(PURE_BLACK_SHADOW)) {
    add('no-black-shadow', LINE_OF(code, m.index), `black shadow '${m[0].trim().slice(0, 40)}'`);
  }
  for (const m of code.matchAll(PURE_BLACK_ANYWHERE)) {
    add('no-pure-black-anywhere', LINE_OF(code, m.index), `pure black colour '${m[0].trim().slice(0, 40)}'`);
  }
  if (!SHADOW_LITERAL_EXEMPT.has(relPath)) {
    for (const m of code.matchAll(RAW_SHADOW_LITERAL)) {
      add('no-raw-shadow-literal', LINE_OF(code, m.index), `raw shadowColor literal '${m[0].trim().slice(0, 40)}'`);
    }
  }
  for (const m of code.matchAll(TRANSITION_ALL)) {
    add('no-transition-all', LINE_OF(code, m.index), `'${m[0].trim().slice(0, 40)}' animates everything`);
  }

  for (const m of codeNoStrings.matchAll(ELEVATION_PROP)) {
    if (!ALLOWED_ELEVATIONS.has(Number(m[1]))) {
      add('no-off-scale-elevation', LINE_OF(code, m.index), `elevation ${m[1]} not in {0, 2, 4, 8}`);
    }
  }
  for (const m of codeNoStrings.matchAll(NATIVE_DRIVER_FALSE)) {
    add('no-native-driver-false', LINE_OF(code, m.index), 'useNativeDriver: false runs animation on JS thread');
  }
  for (const m of codeNoStrings.matchAll(ANIMATED_CALL_START)) {
    const openParenIdx = m.index + m[0].length - 1;
    const objRange = findSecondArgObjectRange(codeNoStrings, openParenIdx);
    if (objRange) {
      const configText = codeNoStrings.slice(objRange[0], objRange[1]);
      if (!/\buseNativeDriver\b/.test(configText) && !/\.\.\./.test(configText)) {
        add('no-native-driver-false', LINE_OF(code, m.index), 'Animated.timing/spring config omits useNativeDriver');
      }
    }
  }
  for (const m of codeNoStrings.matchAll(ANIMATED_DURATION)) {
    if (Number(m[1]) > MAX_ANIMATION_DURATION_MS && isInsideAnimatedCall(codeNoStrings, m.index)) {
      add('no-long-animation-duration', LINE_OF(code, m.index), `Animated duration ${m[1]}ms exceeds ${MAX_ANIMATION_DURATION_MS}ms cap`);
    }
  }

  for (const m of codeNoStrings.matchAll(BANNED_CURVE_API)) {
    add('no-ease-in', LINE_OF(code, m.index), `${m[0].trim()} accelerates — use EASING.out`);
  }
  for (const s of strings) {
    if (/\bease-in\b/.test(s.text)) {
      add('no-ease-in', s.line, `'ease-in' inside a string literal — use EASING.out`);
    }
  }

  // no-neon-glow-text — pair each non-zero textShadowRadius with textShadowColor
  // inside the SAME enclosing { ... } style object.
  const radii = [...code.matchAll(TEXT_SHADOW_RADIUS)];
  const colors = [...code.matchAll(TEXT_SHADOW_COLOR)];
  for (const r of radii) {
    if (Number(r[1]) <= 0) continue;
    const bounds = findEnclosingObjectBounds(code, r.index);
    if (!bounds) continue;
    const [blockStart, blockEnd] = bounds;
    const matchColor = colors.find((c) => c.index > blockStart && c.index < blockEnd);
    if (!matchColor) continue;
    const color = parseColorLiteral(matchColor[2]);
    if (isNeon(color)) {
      add(
        'no-neon-glow-text',
        LINE_OF(code, r.index),
        `glowing text: textShadowRadius ${r[1]} with neon textShadowColor '${matchColor[2]}'`
      );
    }
  }

  // no-gradient-text — LinearGradient inside a MaskedView JSX element block.
  for (const span of findMaskedViewSpans(codeNoStrings)) {
    if (/\bLinearGradient\b/.test(span.text)) {
      add('no-gradient-text', LINE_OF(code, span.start), 'MaskedView + LinearGradient — gradient-filled text recipe');
    }
  }

  const scanCopyText = (text, line, { allowStandaloneEmoji }) => {
    if (allowStandaloneEmoji && HAS_EMOJI.test(text) && EMOJI_ONLY.test(text)) {
      add('emoji-standalone-label', line, `emoji-only string '${text.trim()}' used as a label/icon slot`);
    } else if (text.length < 60) {
      const stripped = text.replace(TYPOGRAPHIC_GLYPHS, '');
      if (EMOJI_COPY_CHAR.test(stripped)) {
        add('copy-emoji-in-label', line, `emoji inside short label '${text.trim()}'`);
      }
    }
    for (const m of text.matchAll(FILLER_VERB)) {
      add('copy-filler-verb', line, `filler verb '${m[0]}' in copy`);
    }
    if (text.includes('\u2014')) {
      add('copy-em-dash', line, 'em dash in copy');
    }
    if (text.includes(' \u2013 ')) {
      add('copy-en-dash-sentence', line, 'spaced en dash in copy');
    }
  };

  for (const s of strings) {
    scanCopyText(s.text, s.line, { allowStandaloneEmoji: true });
  }
  for (const node of jsxTexts) {
    scanCopyText(node.text, node.line, { allowStandaloneEmoji: true });
  }

  for (const tpl of templates) {
    if (HIGH_PRECISION_TO_FIXED.test(tpl.text) && METRIC_UNIT.test(tpl.text)) {
      add('no-fabricated-metric-precision', tpl.line, 'high-precision .toFixed(2)+ on rate/duration metric');
    }
  }

  for (const m of code.matchAll(LEFT_BORDER)) {
    if (Number(m[1]) > 1) {
      add('left-border-overkill', LINE_OF(code, m.index), `borderLeftWidth ${m[1]} — card accent bars refused`);
    }
  }

  return findings;
}

/** Walk the scan roots; returns [{ abs, rel }] of .ts/.tsx files. */
function collectFiles() {
  const files = [];
  const walk = (dir, relBase) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const abs = path.join(dir, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(abs, rel);
      else if (SCAN_EXT.test(entry.name)) files.push({ abs, rel });
    }
  };
  for (const dir of SCAN_DIRS) {
    const abs = path.join(ROOT, dir);
    if (fs.existsSync(abs)) walk(abs, dir);
  }
  for (const file of SCAN_FILES) {
    const abs = path.join(ROOT, file);
    if (fs.existsSync(abs)) files.push({ abs, rel: file });
  }
  return files.sort((a, b) => a.rel.localeCompare(b.rel));
}

// ── Allowlist ────────────────────────────────────────────────────────────────
function loadAllowlist() {
  const result = { entries: [], invalid: [] };
  if (!fs.existsSync(ALLOWLIST_PATH)) return result;
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(ALLOWLIST_PATH, 'utf8'));
  } catch (e) {
    result.invalid.push(`allowlist is not valid JSON: ${e.message}`);
    return result;
  }
  if (!Array.isArray(raw)) {
    result.invalid.push('allowlist must be a JSON array of { file, rule, reason }');
    return result;
  }
  raw.forEach((entry, i) => {
    const where = `allowlist entry ${i + 1}`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      result.invalid.push(`${where} is not an object`);
      return;
    }
    if (typeof entry.file !== 'string' || entry.file.length === 0) {
      result.invalid.push(`${where} is missing "file"`);
      return;
    }
    if (typeof entry.rule !== 'string' || !RULE_IDS.has(entry.rule)) {
      result.invalid.push(`${where} (${entry.file}) has unknown rule "${entry.rule}"`);
      return;
    }
    if (typeof entry.reason !== 'string' || entry.reason.trim().length === 0) {
      result.invalid.push(`${where} (${entry.file}, ${entry.rule}) is missing a "reason" — every exception must be documented`);
      return;
    }
    result.entries.push({ file: entry.file.replace(/\\/g, '/'), rule: entry.rule });
  });
  return result;
}

// ── Main ─────────────────────────────────────────────────────────────────────
const files = collectFiles();
const allowlist = loadAllowlist();
const isAllowlisted = (f) =>
  allowlist.entries.some((e) => e.file === f.file && e.rule === f.rule);

const allFindings = [];
for (const { abs, rel } of files) {
  allFindings.push(...scanFile(abs, rel));
}

const usedEntries = new Set();
const suppressed = [];
const unsuppressed = allFindings.filter((f) => {
  if (!isAllowlisted(f)) return true;
  usedEntries.add(`${f.file}|${f.rule}`);
  suppressed.push(f);
  return false;
});

const errors = unsuppressed.filter((f) => f.severity === 'error');
const warnings = unsuppressed.filter((f) => f.severity === 'warn');
const unusedEntries = allowlist.entries
  .filter((e) => !usedEntries.has(`${e.file}|${e.rule}`))
  .map((e) => `${e.file} (${e.rule})`);

const report = {
  root: ROOT,
  strict: STRICT,
  filesScanned: files.length,
  errors,
  warnings,
  allowlist: { invalid: allowlist.invalid, unused: unusedEntries, suppressed: suppressed.length },
  summary: { errors: errors.length, warnings: warnings.length },
};

const ok =
  errors.length === 0 &&
  allowlist.invalid.length === 0 &&
  unusedEntries.length === 0 &&
  (!STRICT || warnings.length === 0);

for (const inv of allowlist.invalid) console.error(`design-lint: ${inv}`);

if (AS_JSON) {
  console.log(JSON.stringify(report, null, 2));
} else {
  const scanDesc = `${files.length} file${files.length === 1 ? '' : 's'} under ${SCAN_DIRS.join(', ')} + ${SCAN_FILES.join(', ')}`;
  console.log(`design-lint: scanned ${scanDesc} (root: ${path.relative(process.cwd(), ROOT) || '.'})`);
  if (errors.length > 0) {
    console.log(`\nERRORS (${errors.length}) — refuse-list violations; fix or allowlist with a reason:`);
    for (const f of errors) console.log(`  ${f.file}:${f.line}  [${f.rule}]  ${f.message}`);
  }
  if (warnings.length > 0) {
    console.log(`\nWarnings (${warnings.length}) — visible, non-blocking:`);
    for (const f of warnings) console.log(`  ${f.file}:${f.line}  [${f.rule}]  ${f.message}`);
  }
  if (suppressed.length > 0) {
    console.log(`\nAllowlisted (documented exceptions): ${suppressed.length} finding(s) suppressed`);
  }
  if (unusedEntries.length > 0) {
    console.log('\nUnused allowlist entries (stale exceptions — remove them):');
    for (const u of unusedEntries) console.log(`  ${u}`);
  }
  console.log(
    ok
      ? `\ndesign-lint: OK (${errors.length} errors, ${warnings.length} warnings)`
      : STRICT && errors.length === 0 && allowlist.invalid.length === 0 && unusedEntries.length === 0
      ? `\ndesign-lint: FAILED in --strict mode (${warnings.length} warning(s)) — see docs/DESIGN.md`
      : `\ndesign-lint: FAILED (${errors.length} error(s), ${allowlist.invalid.length} allowlist problem(s), ${unusedEntries.length} unused allowlist entry(ies)) — see docs/DESIGN.md refuse list`
  );
}

process.exit(ok ? 0 : 1);
