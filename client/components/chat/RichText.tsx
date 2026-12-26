import React, { useMemo } from 'react';
import { View, StyleSheet, Platform, Text, Pressable, ScrollView, type TextStyle } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import Markdown, { MarkdownIt, type ASTNode, type MarkdownProps } from 'react-native-markdown-display';
import { parseContent, parseContentIncremental, parseContentIncrementalFast } from '../../utils/latexExtractor';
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

  return (
    <View style={styles.container}>
      {segments.map((segment, index) => {
        if (segment.type === 'markdown') {
          if (isPlainTextMarkdownSegment(segment.content)) {
            return (
              <Text key={index} style={styleBundle.plainTextStyle}>
                {segment.content}
              </Text>
            );
          }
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
          return (
            <MarkdownBlock
              key={index}
              content={segment.content}
              rules={rules}
              style={styleBundle.markdownStyles}
            />
          );
        } else if (segment.type === 'latex-inline') {
          if (isStreaming) {
            return (
              <View
                key={index}
                testID="streaming-latex-inline"
                style={[
                  styles.streamingMathBadge,
                  {
                    backgroundColor: colors.codeBg || 'rgba(0, 0, 0, 0.25)',
                    borderColor: colors.glassBorder || colors.border,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.streamingMathText,
                    {
                      color: colors.codeFg || accentHex,
                      fontSize: sizes.text - 1,
                      fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace',
                    },
                  ]}
                >
                  {`$${segment.content}$`}
                </Text>
              </View>
            );
          }
          const Latex = getLatexRenderer();
          return (
            <Latex
              key={index}
              formula={segment.content}
              displayMode={false}
            />
          );
        } else if (segment.type === 'latex-block') {
          if (isStreaming) {
            return (
              <View
                key={index}
                testID="streaming-latex-block"
                style={[
                  styles.streamingMathBlock,
                  {
                    backgroundColor: colors.codeBg || 'rgba(0, 0, 0, 0.25)',
                    borderColor: colors.border,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.streamingMathText,
                    {
                      color: colors.codeFg || accentHex,
                      fontSize: sizes.text,
                      fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace',
                      textAlign: 'center',
                    },
                  ]}
                >
                  {`$$\n${segment.content}\n$$`}
                </Text>
              </View>
            );
          }
          const Latex = getLatexRenderer();
          return (
            <Latex
              key={index}
              formula={segment.content}
              displayMode={true}
            />
          );
        }
        return null;
      })}
    </View>
  );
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
