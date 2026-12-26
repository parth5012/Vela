import React, { useMemo } from 'react';
import { View, StyleSheet, Platform, Text, Pressable, ScrollView, type TextStyle } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import Markdown, { MarkdownIt, type ASTNode, type MarkdownProps } from 'react-native-markdown-display';
import { parseContent, parseContentIncrementalFast, findLastBlockBoundary } from '../../utils/latexExtractor';
import { perfTracker } from '../../utils/perfTracker';
import { THEME_COLORS, ACCENT_COLORS, getTypeScale, type ThemeName, type ThemeColors, type FontSizes } from '../../utils/theme';

// Lazy-loaded heavy modules to avoid blocking initial cold launch bundle evaluation
let LazyLatexRenderer: React.ComponentType<any> | null = null;
function getLatexRenderer(): React.ComponentType<any> {
  if (!LazyLatexRenderer) {
    LazyLatexRenderer = require('./LatexRenderer').default;
  }
  return LazyLatexRenderer!;
}

let LazyMermaidRenderer: React.ComponentType<any> | null = null;
function getMermaidRenderer(): React.ComponentType<any> {
  if (!LazyMermaidRenderer) {
    LazyMermaidRenderer = require('./MermaidRenderer').default;
  }
  return LazyMermaidRenderer!;
}

type RichTextFontSize = 'small' | 'medium' | 'large';
type RichTextAccentColor = 'indigo' | 'emerald' | 'rose' | 'amber' | 'violet' | 'pink' | 'orange' | 'blue';
type MarkdownRules = NonNullable<MarkdownProps['rules']>;
type MarkdownStyles = NonNullable<MarkdownProps['style']>;

interface MarkdownRuleNode extends ASTNode {
  sourceInfo?: string;
  info?: string;
}

interface MarkdownStyleBundle {
  markdownStyles: MarkdownStyles;
  plainTextStyle: TextStyle;
}

interface RulesCacheParams {
  theme: ThemeName;
  fontSize: RichTextFontSize;
  accentColor: RichTextAccentColor;
  colors: ThemeColors;
  sizes: FontSizes;
  accentHex: string;
  isStreaming: boolean;
}

const MAX_INNER_CACHE_ENTRIES = 64;
const PLAIN_TEXT_UNSAFE_CHAR_RE = /[\u0000-\u001f\u007f\u2028\u2029"#$%&'()*+\-:<>@[\\\]^_`{|}~=]/;
const PLAIN_TEXT_UNSAFE_SEQ_RE = /\.\.|,,|!!|\?\?|^\d{1,9}\.(?:\s|$)|http|www\./i;

const rulesCache = new WeakMap<ThemeColors, WeakMap<FontSizes, Map<string, MarkdownRules>>>();
const styleBundleCache = new WeakMap<ThemeColors, WeakMap<FontSizes, Map<string, MarkdownStyleBundle>>>();

function getOrCreateInnerMap<V>(
  outer: WeakMap<ThemeColors, WeakMap<FontSizes, Map<string, V>>>,
  colors: ThemeColors,
  sizes: FontSizes,
): Map<string, V> {
  let bySizes = outer.get(colors);
  if (!bySizes) {
    bySizes = new WeakMap<FontSizes, Map<string, V>>();
    outer.set(colors, bySizes);
  }
  let byVariant = bySizes.get(sizes);
  if (!byVariant) {
    byVariant = new Map<string, V>();
    bySizes.set(sizes, byVariant);
  }
  return byVariant;
}

function setBoundedEntry<V>(cache: Map<string, V>, key: string, value: V): void {
  if (cache.size >= MAX_INNER_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) {
      cache.delete(oldest);
    }
  }
  cache.set(key, value);
}

interface MarkdownChunk {
  key: string;
  content: string;
}

interface FenceState {
  char: string | null;
  len: number;
  inMath: boolean;
}

const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

function isMatchingFenceClose(line: string, char: string, minLen: number): boolean {
  let i = 0;
  while (i < line.length && i < 3 && line.charCodeAt(i) === 32) {
    i++;
  }
  let count = 0;
  while (i < line.length && line[i] === char) {
    count++;
    i++;
  }
  if (count < minLen) {
    return false;
  }
  while (i < line.length) {
    const code = line.charCodeAt(i);
    if (code !== 32 && code !== 9) {
      return false;
    }
    i++;
  }
  return true;
}

function isBlankLine(text: string, start: number, end: number): boolean {
  for (let i = start; i < end; i++) {
    const code = text.charCodeAt(i);
    if (code !== 32 && code !== 9 && code !== 13) {
      return false;
    }
  }
  return true;
}

function countMathDelimiters(text: string, start: number, end: number): number {
  let count = 0;
  let i = start;
  while (i + 1 < end) {
    if (text.charCodeAt(i) === 36 && text.charCodeAt(i + 1) === 36) {
      count++;
      i += 2;
      continue;
    }
    i++;
  }
  return count;
}

function updateFenceAndMathState(text: string, start: number, end: number, state: FenceState): void {
  if (state.char !== null) {
    if (isMatchingFenceClose(text.slice(start, end), state.char, state.len)) {
      state.char = null;
      state.len = 0;
    }
    return;
  }
  let i = start;
  while (i < end && i - start < 3 && text.charCodeAt(i) === 32) {
    i++;
  }
  const ch = i < end ? text.charCodeAt(i) : 0;
  if (ch === 96 || ch === 126) {
    const fenceMatch = FENCE_OPEN_RE.exec(text.slice(start, end));
    if (fenceMatch) {
      const marker = fenceMatch[1];
      const info = fenceMatch[2];
      if (marker[0] !== '`' || !info.includes('`')) {
        state.char = marker[0];
        state.len = marker.length;
        return;
      }
    }
  }
  if (countMathDelimiters(text, start, end) % 2 === 1) {
    state.inMath = !state.inMath;
  }
}

function splitStreamingMarkdownBlocks(content: string): MarkdownChunk[] | null {
  if (findLastBlockBoundary(content) <= 0) {
    return null;
  }
  const chunks: MarkdownChunk[] = [];
  const state: FenceState = { char: null, len: 0, inMath: false };
  let blockStart = -1;
  let lastNonBlankEnd = -1;
  let pos = 0;
  const len = content.length;

  while (pos < len) {
    const nlIdx = content.indexOf('\n', pos);
    const lineEnd = nlIdx === -1 ? len : nlIdx;
    const nextPos = nlIdx === -1 ? len : nlIdx + 1;
    const rawEnd = lineEnd > pos && content.charCodeAt(lineEnd - 1) === 13 ? lineEnd - 1 : lineEnd;

    if (!isBlankLine(content, pos, rawEnd)) {
      if (blockStart === -1) {
        blockStart = pos;
      }
      lastNonBlankEnd = rawEnd;
      updateFenceAndMathState(content, pos, rawEnd, state);
    } else if (blockStart !== -1 && state.char === null && !state.inMath) {
      chunks.push({ key: String(blockStart), content: content.slice(blockStart, lastNonBlankEnd) });
      blockStart = -1;
      lastNonBlankEnd = -1;
    }

    pos = nextPos;
  }

  if (blockStart !== -1) {
    chunks.push({ key: String(blockStart), content: content.slice(blockStart, lastNonBlankEnd) });
  }

  return chunks.length > 0 ? chunks : null;
}

function isPlainTextMarkdownSegment(content: string): boolean {
  if (content.length === 0 || content !== content.trim()) {
    return false;
  }
  return !PLAIN_TEXT_UNSAFE_CHAR_RE.test(content) && !PLAIN_TEXT_UNSAFE_SEQ_RE.test(content);
}

function buildMarkdownRules({
  theme,
  fontSize,
  accentColor,
  colors,
  sizes,
  accentHex,
  isStreaming,
}: RulesCacheParams): MarkdownRules {
  return {
    fence: (node: MarkdownRuleNode) => {
      const codeText = node.content || '';
      const lang = node.sourceInfo || node.info || '';

      if (lang.toLowerCase().trim() === 'mermaid') {
        if (isStreaming) {
          return (
            <View
              key={node.key}
              testID="streaming-mermaid-placeholder"
              style={[
                styles.codeBlockWrapper,
                styles.streamingMermaidWrapper,
                { backgroundColor: colors.codeBg || colors.background, borderColor: colors.border },
              ]}
            >
              <View style={[styles.codeBlockHeader, { borderBottomColor: colors.border, backgroundColor: 'rgba(0, 0, 0, 0.25)' }]}>
                <Text style={[styles.codeBlockLang, { color: accentHex }]}>
                  MERMAID (STREAMING…)
                </Text>
              </View>
              <ScrollView horizontal={true} showsHorizontalScrollIndicator={false} style={{ width: '100%' }} contentContainerStyle={{ flexGrow: 1 }}>
                <Text style={[styles.codeText, { color: colors.textMuted, fontSize: sizes.text - 1, fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace' }]}>
                  {codeText.replace(/\n$/, '')}
                </Text>
              </ScrollView>
            </View>
          );
        }

        const Mermaid = getMermaidRenderer();
        return (
          <Mermaid
            key={node.key}
            graph={codeText}
            theme={theme}
            fontSize={fontSize}
            accentColor={accentColor}
          />
        );
      }

      return (
        <View key={node.key} style={[styles.codeBlockWrapper, { backgroundColor: colors.codeBg || colors.background, borderColor: colors.border }]}>
          <View style={[styles.codeBlockHeader, { borderBottomColor: colors.border, backgroundColor: 'rgba(0, 0, 0, 0.25)' }]}>
            <Text style={[styles.codeBlockLang, { color: colors.textDark }]}>
              {lang.toUpperCase() || 'CODE'}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Copy code block"
              style={({ pressed }) => [styles.codeCopyBtn, { borderColor: colors.glassBorder }, pressed && { opacity: 0.7, transform: [{ scale: 0.96 }] }]}
              onPress={async () => {
                await Clipboard.setStringAsync(codeText);
              }}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Text style={{ color: colors.textMuted, fontSize: sizes.sub - 1, fontWeight: '700', letterSpacing: 0.2 }}>Copy</Text>
            </Pressable>
          </View>
          <ScrollView horizontal={true} showsHorizontalScrollIndicator={true} style={{ width: '100%', maxWidth: '100%' }} contentContainerStyle={{ flexGrow: 1 }}>
            <Text style={[styles.codeText, { color: colors.codeFg || colors.text, fontSize: sizes.text - 1, fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace' }]}>
              {codeText.replace(/\n$/, '')}
            </Text>
          </ScrollView>
        </View>
      );
    },
    code_block: (node: MarkdownRuleNode) => {
      const codeText = node.content || '';
      return (
        <View key={node.key} style={[styles.codeBlockWrapper, { backgroundColor: colors.codeBg || colors.background, borderColor: colors.border }]}>
          <View style={[styles.codeBlockHeader, { borderBottomColor: colors.border, backgroundColor: 'rgba(0, 0, 0, 0.25)' }]}>
            <Text style={[styles.codeBlockLang, { color: colors.textDark }]}>CODE</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Copy code block"
              style={({ pressed }) => [styles.codeCopyBtn, { borderColor: colors.glassBorder }, pressed && { opacity: 0.7, transform: [{ scale: 0.96 }] }]}
              onPress={async () => {
                await Clipboard.setStringAsync(codeText);
              }}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Text style={{ color: colors.textMuted, fontSize: sizes.sub - 1, fontWeight: '700', letterSpacing: 0.2 }}>Copy</Text>
            </Pressable>
          </View>
          <ScrollView horizontal={true} showsHorizontalScrollIndicator={true} style={{ width: '100%', maxWidth: '100%' }} contentContainerStyle={{ flexGrow: 1 }}>
            <Text style={[styles.codeText, { color: colors.codeFg || colors.text, fontSize: sizes.text - 1, fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace' }]}>
              {codeText.replace(/\n$/, '')}
            </Text>
          </ScrollView>
        </View>
      );
    },
  };
}

function getMarkdownRules(params: RulesCacheParams): MarkdownRules {
  const byVariant = getOrCreateInnerMap(rulesCache, params.colors, params.sizes);
  const key = `${params.accentHex}\0${params.isStreaming ? '1' : '0'}\0${params.theme}\0${params.fontSize}\0${params.accentColor}`;
  const cached = byVariant.get(key);
  if (cached) {
    return cached;
  }
  const built = buildMarkdownRules(params);
  setBoundedEntry(byVariant, key, built);
  return built;
}

function buildMarkdownStyleBundle(
  colors: ThemeColors,
  sizes: FontSizes,
  accentHex: string,
): MarkdownStyleBundle {
  const markdownStyles: MarkdownStyles = {
    body: {
      color: colors.text,
      fontSize: sizes.text,
      lineHeight: sizes.lineHeight,
      letterSpacing: sizes.letterSpacing,
      fontWeight: sizes.fontWeight,
    },
    link: {
      color: accentHex,
      textDecorationLine: 'underline',
    },
    code_inline: {
      backgroundColor: 'rgba(0, 0, 0, 0.25)',
      color: colors.text,
      fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace',
      paddingHorizontal: 6,
      paddingVertical: 2,
      borderRadius: 6,
      borderWidth: 1,
      borderColor: colors.glassBorder,
      fontSize: sizes.text - 1,
    },
    code_block: {
      backgroundColor: colors.codeBg || colors.background,
      borderColor: colors.border,
      borderWidth: 1,
      borderRadius: 14,
      padding: 14,
      marginVertical: 10,
      color: colors.codeFg || colors.text,
      fontSize: sizes.text - 1,
    },
    fence: {
      backgroundColor: colors.codeBg || colors.background,
      borderColor: colors.border,
      borderWidth: 1,
      borderRadius: 14,
      padding: 14,
      marginVertical: 10,
      color: colors.codeFg || colors.text,
      fontSize: sizes.text - 1,
    },
    blockquote: {
      backgroundColor: colors.bubbleAssistant || 'rgba(217, 169, 109, 0.05)',
      borderColor: accentHex,
      borderLeftWidth: 3,
      paddingHorizontal: 14,
      paddingVertical: 8,
      marginVertical: 10,
      borderRadius: 8,
      color: colors.textMuted,
      fontSize: sizes.text,
    },
    heading1: {
      color: colors.text,
      fontSize: sizes.title + 2,
      lineHeight: Math.round((sizes.title + 2) * 1.25),
      letterSpacing: sizes.titleLetterSpacing,
      fontWeight: 'bold',
      marginTop: 16,
      marginBottom: 8,
    },
    heading2: {
      color: colors.text,
      fontSize: sizes.title,
      lineHeight: Math.round(sizes.title * 1.25),
      letterSpacing: sizes.titleLetterSpacing,
      fontWeight: 'bold',
      marginTop: 14,
      marginBottom: 8,
    },
    heading3: {
      color: colors.text,
      fontSize: sizes.title - 2,
      lineHeight: Math.round((sizes.title - 2) * 1.25),
      letterSpacing: sizes.titleLetterSpacing,
      fontWeight: 'bold',
      marginTop: 12,
      marginBottom: 6,
    },
    bullet_list: {
      marginVertical: 8,
    },
    ordered_list: {
      marginVertical: 8,
    },
    list_item: {
      color: colors.text,
      marginVertical: 2,
      fontSize: sizes.text,
      lineHeight: sizes.lineHeight,
      letterSpacing: sizes.letterSpacing,
      fontWeight: sizes.fontWeight,
    },
    paragraph: {
      marginTop: 0,
      marginBottom: 8,
      flexWrap: 'wrap',
    },
    text: {
      flexWrap: 'wrap',
      color: colors.text,
      fontSize: sizes.text,
      lineHeight: sizes.lineHeight,
      letterSpacing: sizes.letterSpacing,
      fontWeight: sizes.fontWeight,
    },
    table: {
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 6,
      marginVertical: 8,
      overflow: 'hidden',
    },
    tableHeader: {
      backgroundColor: colors.card,
      borderBottomWidth: 1,
      borderColor: colors.border,
    },
    tr: {
      borderBottomWidth: 1,
      borderColor: colors.border,
      flexDirection: 'row',
    },
    td: {
      padding: 6,
    },
    th: {
      padding: 6,
      fontWeight: 'bold',
    },
    strong: {
      fontWeight: 'bold',
      color: colors.text,
    },
    em: {
      fontStyle: 'italic',
    },
  };

  const plainTextStyle: TextStyle = {
    color: colors.text,
    fontSize: sizes.text,
    lineHeight: sizes.lineHeight,
    letterSpacing: sizes.letterSpacing,
    fontWeight: sizes.fontWeight,
    marginTop: 0,
    marginBottom: 8,
  };

  return { markdownStyles, plainTextStyle };
}

function getMarkdownStyleBundle(
  colors: ThemeColors,
  sizes: FontSizes,
  accentHex: string,
): MarkdownStyleBundle {
  const byVariant = getOrCreateInnerMap(styleBundleCache, colors, sizes);
  const cached = byVariant.get(accentHex);
  if (cached) {
    return cached;
  }
  const built = buildMarkdownStyleBundle(colors, sizes, accentHex);
  setBoundedEntry(byVariant, accentHex, built);
  return built;
}

let sharedMarkdownIt: MarkdownProps['markdownit'];
function getSharedMarkdownIt(): MarkdownProps['markdownit'] {
  if (sharedMarkdownIt) {
    return sharedMarkdownIt;
  }
  if (typeof MarkdownIt !== 'function') {
    return undefined;
  }
  sharedMarkdownIt = new MarkdownIt({ typographer: true });
  return sharedMarkdownIt;
}

const MarkdownBlock = React.memo(function MarkdownBlock({
  content,
  rules,
  style,
}: {
  content: string;
  rules: MarkdownRules;
  style: MarkdownStyles;
}) {
  const markdownit = getSharedMarkdownIt();
  return (
    <Markdown rules={rules} style={style} markdownit={markdownit}>
      {content}
    </Markdown>
  );
});

interface RichTextProps {
  content: string;
  theme?: ThemeName;
  fontSize?: RichTextFontSize;
  accentColor?: RichTextAccentColor;
  colors?: ThemeColors;
  sizes?: FontSizes;
  accentHex?: string;
  onCopyText?: (text: string) => void;
  isStreaming?: boolean;
}

interface MarkdownSegmentRenderContext {
  segmentIndex: number;
  content: string;
  isStreaming: boolean;
  styleBundle: MarkdownStyleBundle;
  getRules: () => MarkdownRules;
}

function appendMarkdownSegmentNodes(
  nodes: React.ReactNode[],
  { segmentIndex, content, isStreaming, styleBundle, getRules }: MarkdownSegmentRenderContext,
): void {
  const chunks = isStreaming ? splitStreamingMarkdownBlocks(content) : null;
  const items = chunks ?? [{ key: '0', content }];
  for (const item of items) {
    const itemKey = isStreaming ? `${segmentIndex}:${item.key}` : segmentIndex;
    if (isPlainTextMarkdownSegment(item.content)) {
      nodes.push(
        <Text key={itemKey} style={styleBundle.plainTextStyle}>
          {item.content}
        </Text>
      );
    } else {
      nodes.push(
        <MarkdownBlock
          key={itemKey}
          content={item.content}
          rules={getRules()}
          style={styleBundle.markdownStyles}
        />
      );
    }
  }
}

function renderLatexSegment(
  type: 'latex-inline' | 'latex-block',
  content: string,
  index: number,
  isStreaming: boolean,
  colors: ThemeColors,
  sizes: FontSizes,
  accentHex: string,
): React.ReactNode {
  const isBlock = type === 'latex-block';
  if (!isStreaming) {
    const Latex = getLatexRenderer();
    return <Latex key={index} formula={content} displayMode={isBlock} />;
  }
  const containerStyle = isBlock
    ? [styles.streamingMathBlock, { backgroundColor: colors.codeBg || 'rgba(0, 0, 0, 0.25)', borderColor: colors.border }]
    : [
        styles.streamingMathBadge,
        {
          backgroundColor: colors.codeBg || 'rgba(0, 0, 0, 0.25)',
          borderColor: colors.glassBorder || colors.border,
        },
      ];
  return (
    <View
      key={index}
      testID={isBlock ? 'streaming-latex-block' : 'streaming-latex-inline'}
      style={containerStyle}
    >
      <Text
        style={[
          styles.streamingMathText,
          {
            color: colors.codeFg || accentHex,
            fontSize: isBlock ? sizes.text : sizes.text - 1,
            fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace',
            ...(isBlock ? { textAlign: 'center' as const } : {}),
          },
        ]}
      >
        {isBlock ? `$$\n${content}\n$$` : `$${content}$`}
      </Text>
    </View>
  );
}

export default function RichText({
  content,
  theme = 'berry',
  fontSize = 'medium',
  accentColor = 'indigo',
  colors: colorsOverride,
  sizes: sizesOverride,
  accentHex: accentHexOverride,
  onCopyText,
  isStreaming = false,
}: RichTextProps) {
  const segments = useMemo(() => {
    return perfTracker.measureMarkdownParse(content, () =>
      isStreaming ? parseContentIncrementalFast(content) : parseContent(content)
    );
  }, [content, isStreaming]);
  const colors = colorsOverride || THEME_COLORS[theme] || THEME_COLORS.berry;
  const sizes = sizesOverride || getTypeScale(theme, fontSize);
  const accentHex = accentHexOverride || ACCENT_COLORS[accentColor] || ACCENT_COLORS.indigo;
  const styleBundle = getMarkdownStyleBundle(colors, sizes, accentHex);
  let rules: MarkdownRules | undefined;
  const getRules = (): MarkdownRules => {
    if (!rules) {
      rules = getMarkdownRules({
        theme,
        fontSize,
        accentColor,
        colors,
        sizes,
        accentHex,
        isStreaming,
      });
    }
    return rules;
  };

  const nodes: React.ReactNode[] = [];
  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index];
    if (segment.type === 'markdown') {
      appendMarkdownSegmentNodes(nodes, {
        segmentIndex: index,
        content: segment.content,
        isStreaming,
        styleBundle,
        getRules,
      });
    } else if (segment.type === 'latex-inline' || segment.type === 'latex-block') {
      nodes.push(renderLatexSegment(segment.type, segment.content, index, isStreaming, colors, sizes, accentHex));
    }
  }

  return <View style={styles.container}>{nodes}</View>;
}

const styles = StyleSheet.create({
  container: {
    alignSelf: 'stretch',
    maxWidth: '100%',
    overflow: 'hidden',
  },
  codeBlockWrapper: {
    borderWidth: 1,
    borderRadius: 14,
    marginVertical: 10,
    overflow: 'hidden',
    alignSelf: 'stretch',
    maxWidth: '100%',
  },
  codeBlockHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderBottomWidth: 1,
  },
  codeBlockLang: {
    fontSize: 10,
    fontWeight: 'bold',
    letterSpacing: 1.2,
  },
  codeCopyBtn: {
    paddingVertical: 3,
    paddingHorizontal: 8,
    borderRadius: 6,
    borderWidth: 1,
    backgroundColor: 'rgba(255, 255, 255, 0.06)',
  },
  codeText: {
    padding: 14,
    lineHeight: 20,
  },
  streamingMathBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
    marginVertical: 2,
    alignSelf: 'flex-start',
  },
  streamingMathBlock: {
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    marginVertical: 8,
    alignSelf: 'stretch',
    alignItems: 'center',
  },
  streamingMathText: {
    fontWeight: '500',
  },
  streamingMermaidWrapper: {
    opacity: 0.9,
  },
});
