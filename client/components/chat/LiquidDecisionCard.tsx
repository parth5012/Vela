import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Modal,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import { useAurora } from '../../hooks/useAurora';
import type {
  BoundingBox,
  BoxAnswer,
  BoxesAnswer,
  LiquidAnswer,
  LiquidDecisionToolEnvelope,
  LiquidQuestion,
  SpanItem,
  SpansAnswer,
} from '../../types/liquidDecisions';
import { formatEstimatedDecisionCost } from '../../utils/liquidDecisionConsent';
import { hexToRgba } from '../../utils/theme';
import PressableScale from '../ui/PressableScale';

export interface LiquidDecisionCardProps {
  status: 'idle' | 'evaluating' | 'completed' | 'cancelled' | 'error';
  envelope?: LiquidDecisionToolEnvelope | null;
  model?: string;
  mode?: 'cloud' | 'local';
  questionCount?: number;
  questionTypes?: string[];
  sourceText?: string;
  sourceImageUri?: string;
  errorMessage?: string;
  compact?: boolean;
  onCancel?: () => void;
  onRetry?: () => void;
  onOpenScreen?: () => void;
  accentColor?: string;
}

interface TextHighlightSegment {
  text: string;
  highlighted: boolean;
  confidence?: number;
}

export function buildHighlightedTextSegments(
  sourceText: string,
  spans: SpanItem[]
): TextHighlightSegment[] {
  if (!sourceText || spans.length === 0) {
    return [{ text: sourceText, highlighted: false }];
  }

  const ranges: { start: number; end: number; confidence?: number }[] = [];
  for (const match of spans) {
    if (
      Array.isArray(match.span) &&
      match.span.length === 2 &&
      Number.isFinite(match.span[0]) &&
      Number.isFinite(match.span[1])
    ) {
      const start = Math.max(0, Math.min(sourceText.length, match.span[0]));
      const end = Math.max(start, Math.min(sourceText.length, match.span[1]));
      if (end > start) {
        ranges.push({ start, end, confidence: match.found });
        continue;
      }
    }
    if (match.text) {
      const idx = sourceText.indexOf(match.text);
      if (idx !== -1) {
        ranges.push({
          start: idx,
          end: idx + match.text.length,
          confidence: match.found,
        });
      }
    }
  }

  if (ranges.length === 0) {
    return [{ text: sourceText, highlighted: false }];
  }

  ranges.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: { start: number; end: number; confidence?: number }[] = [];
  for (const range of ranges) {
    const prev = merged[merged.length - 1];
    if (!prev || range.start >= prev.end) {
      merged.push({ ...range });
    } else if (range.end > prev.end) {
      prev.end = range.end;
    }
  }

  const segments: TextHighlightSegment[] = [];
  let cursor = 0;
  for (const r of merged) {
    if (r.start > cursor) {
      segments.push({ text: sourceText.slice(cursor, r.start), highlighted: false });
    }
    segments.push({
      text: sourceText.slice(r.start, r.end),
      highlighted: true,
      confidence: r.confidence,
    });
    cursor = r.end;
  }
  if (cursor < sourceText.length) {
    segments.push({ text: sourceText.slice(cursor), highlighted: false });
  }
  return segments;
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function formatPct(value: number): string {
  return `${Math.round(clampUnit(value) * 100)}%`;
}

function renderProbabilityRows(
  probabilities: Record<string, number>,
  selectedKeys: string[],
  accent: string,
  textColor: string,
  mutedColor: string,
  trackColor: string
) {
  const selectedSet = new Set(selectedKeys);
  const entries = Object.entries(probabilities).sort((a, b) => b[1] - a[1]);
  return (
    <View style={styles.probList}>
      {entries.map(([label, prob]) => {
        const pct = Math.round(clampUnit(prob) * 100);
        const isSelected = selectedSet.has(label);
        return (
          <View key={label} style={styles.probRow}>
            <View style={styles.probLabelRow}>
              <Text
                style={[
                  styles.probLabel,
                  { color: isSelected ? textColor : mutedColor, fontWeight: isSelected ? '700' : '500' },
                ]}
                numberOfLines={1}
              >
                {label}
              </Text>
              <Text style={[styles.probPct, { color: isSelected ? accent : mutedColor }]}>
                {pct}%
              </Text>
            </View>
            <View style={[styles.probTrack, { backgroundColor: trackColor }]}>
              <View
                style={[
                  styles.probFill,
                  {
                    width: `${pct}%`,
                    backgroundColor: isSelected ? accent : hexToRgba(accent, 0.45),
                  },
                ]}
              />
            </View>
          </View>
        );
      })}
    </View>
  );
}

interface OverlayBoxEntry {
  box: BoundingBox;
  label: string;
  confidence?: number;
}

function BoundingBoxOverlay({
  boxes,
  sourceImageUri,
  width,
  accent,
  onAccent,
  canvasBg,
  borderColor,
  mutedColor,
}: {
  boxes: OverlayBoxEntry[];
  sourceImageUri?: string;
  width: number;
  accent: string;
  onAccent: string;
  canvasBg: string;
  borderColor: string;
  mutedColor: string;
}) {
  const height = Math.max(120, Math.round(width * 0.625));
  return (
    <View style={styles.boxSection}>
      <View
        testID="decision-box-overlay"
        style={[
          styles.boxCanvas,
          { width, height, backgroundColor: canvasBg, borderColor },
        ]}
      >
        {sourceImageUri ? (
          <Image
            source={{ uri: sourceImageUri }}
            style={StyleSheet.absoluteFill}
            resizeMode="contain"
            accessibilityLabel="Evaluated image with bounding boxes"
          />
        ) : (
          <Text style={[styles.boxCanvasLabel, { color: mutedColor }]}>
            Normalized Space (0.0 to 1.0)
          </Text>
        )}

        {boxes.map((entry, idx) => {
          const top = clampUnit(entry.box.top);
          const left = clampUnit(entry.box.left);
          const bottom = clampUnit(entry.box.bottom);
          const right = clampUnit(entry.box.right);
          const boxWidth = Math.max(3, (right - left) * 100);
          const boxHeight = Math.max(3, (bottom - top) * 100);

          return (
            <View
              key={`${entry.label}_${idx}`}
              testID={`decision-box-rect-${idx}`}
              style={[
                styles.boxRect,
                {
                  top: `${top * 100}%`,
                  left: `${left * 100}%`,
                  width: `${Math.min(100 - left * 100, boxWidth)}%`,
                  height: `${Math.min(100 - top * 100, boxHeight)}%`,
                  borderColor: accent,
                  backgroundColor: hexToRgba(accent, 0.16),
                },
              ]}
            >
              <View style={[styles.boxTag, { backgroundColor: accent }]}>
                <Text style={[styles.boxTagText, { color: onAccent }]}>
                  {entry.label}
                  {entry.confidence !== undefined ? ` ${formatPct(entry.confidence)}` : ''}
                </Text>
              </View>
            </View>
          );
        })}
      </View>

      <View style={styles.boxCoordsList}>
        {boxes.map((entry, idx) => {
          const top = clampUnit(entry.box.top);
          const left = clampUnit(entry.box.left);
          const bottom = clampUnit(entry.box.bottom);
          const right = clampUnit(entry.box.right);
          return (
            <Text key={`coord_${idx}`} style={[styles.boxCoordText, { color: mutedColor }]}>
              {`${entry.label}: [${top.toFixed(2)}, ${left.toFixed(2)}, ${bottom.toFixed(2)}, ${right.toFixed(2)}]`}
            </Text>
          );
        })}
      </View>
    </View>
  );
}

export function LiquidDecisionCard({
  status,
  envelope,
  model,
  mode,
  questionCount,
  questionTypes,
  sourceText,
  sourceImageUri,
  errorMessage,
  compact = false,
  onCancel,
  onRetry,
  onOpenScreen,
  accentColor,
}: LiquidDecisionCardProps) {
  const { colors, sizes, aurora } = useAurora();
  const [modalVisible, setModalVisible] = useState(false);
  const [copiedJson, setCopiedJson] = useState(false);
  const [savedSuccess, setSavedSuccess] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const errorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      if (errorTimerRef.current) clearTimeout(errorTimerRef.current);
    };
  }, []);

  const { width: windowWidth } = useWindowDimensions();
  const accent = accentColor || aurora.acc1 || '#801D78';
  const cardWidth = compact
    ? Math.min(340, windowWidth * 0.86)
    : Math.min(640, windowWidth - 32);

  const effectiveModel = envelope?.model || model || 'd1.2';
  const effectiveMode = envelope?.mode || mode || 'cloud';
  const answerEntries = useMemo(
    () =>
      envelope?.response?.answers &&
      typeof envelope.response.answers === 'object' &&
      !Array.isArray(envelope.response.answers)
        ? Object.entries(envelope.response.answers)
        : [],
    [envelope]
  );

  const showActionError = (msg: string) => {
    if (!isMountedRef.current) return;
    setActionError(msg);
    if (errorTimerRef.current) clearTimeout(errorTimerRef.current);
    errorTimerRef.current = setTimeout(() => {
      if (isMountedRef.current) setActionError(null);
    }, 3000);
  };

  const buildReportText = (): string => {
    if (!envelope) return '';
    const lines = [
      `Liquid Decision (${effectiveMode === 'local' ? 'On-Device' : 'Cloud'} - ${effectiveModel})`,
      `Executed: ${envelope.executedAt}`,
      `Tokens: ~${envelope.estimate.estimatedTotalTokens} (0 generated)`,
      `Estimated Cost: ${formatEstimatedDecisionCost(envelope.estimate, effectiveMode)}`,
      '',
      'Answers:',
      JSON.stringify(envelope.response.answers, null, 2),
    ];
    return lines.join('\n');
  };

  const handleCopyJson = async () => {
    if (!envelope) return;
    try {
      await Clipboard.setStringAsync(JSON.stringify(envelope, null, 2));
      if (!isMountedRef.current) return;
      setCopiedJson(true);
      setActionError(null);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        if (isMountedRef.current) setCopiedJson(false);
      }, 2000);
    } catch (err: any) {
      console.warn('[LiquidDecisionCard] Failed to copy JSON:', err);
      showActionError('Failed to copy JSON');
    }
  };

  const handleShare = async () => {
    if (!envelope) return;
    try {
      await Share.share({
        title: `Liquid Decision (${effectiveModel})`,
        message: buildReportText(),
      });
      setActionError(null);
    } catch (err: any) {
      console.warn('[LiquidDecisionCard] Failed to share decision:', err);
      showActionError('Failed to share decision');
    }
  };

  const handleSave = async () => {
    if (!envelope) return;
    try {
      const baseDir = FileSystem.cacheDirectory || FileSystem.documentDirectory;
      if (baseDir && (await Sharing.isAvailableAsync())) {
        const fileUri = `${baseDir}liquid-decision-${Date.now()}.json`;
        await FileSystem.writeAsStringAsync(fileUri, JSON.stringify(envelope, null, 2));
        await Sharing.shareAsync(fileUri, {
          mimeType: 'application/json',
          dialogTitle: 'Save Liquid Decision Report',
        });
      } else {
        await Share.share({
          title: `Liquid Decision (${effectiveModel})`,
          message: JSON.stringify(envelope, null, 2),
        });
      }
      if (!isMountedRef.current) return;
      setSavedSuccess(true);
      setActionError(null);
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => {
        if (isMountedRef.current) setSavedSuccess(false);
      }, 2000);
    } catch (err: any) {
      console.warn('[LiquidDecisionCard] Failed to save decision:', err);
      showActionError('Failed to save decision report');
    }
  };

  const handleOpenScreen = () => {
    if (onOpenScreen) {
      onOpenScreen();
      return;
    }
    try {
      const { router } = require('expo-router');
      router.navigate('/decisions');
    } catch {
      // safe fallback in test environments
    }
  };

  const renderAnswerBlock = (qId: string, rawAnswer: LiquidAnswer, question?: LiquidQuestion) => {
    if (!rawAnswer || typeof rawAnswer !== 'object' || typeof rawAnswer.type !== 'string') {
      return (
        <View
          key={qId}
          testID={`decision-answer-${qId}`}
          style={[
            styles.answerCard,
            { backgroundColor: colors.glass, borderColor: colors.glassBorder },
          ]}
        >
          <View style={styles.answerHeader}>
            <Text style={[styles.questionId, { color: colors.text }]} numberOfLines={1}>
              {qId}
            </Text>
            <View style={[styles.typeBadge, { backgroundColor: hexToRgba(accent, 0.14) }]}>
              <Text style={[styles.typeBadgeText, { color: accent }]}>invalid</Text>
            </View>
          </View>
          <Text style={[styles.confidenceText, { color: colors.textMuted }]}>
            Malformed answer payload
          </Text>
        </View>
      );
    }

    const answer = rawAnswer;
    const rawInstructions = question?.instructions;
    let promptHint: string | null = null;
    if (typeof rawInstructions === 'string') {
      promptHint = rawInstructions;
    } else if (rawInstructions !== undefined && rawInstructions !== null) {
      try {
        promptHint = JSON.stringify(rawInstructions);
      } catch {
        promptHint = null;
      }
    }
    const trackColor = colors.skyTop || 'rgba(128, 29, 120, 0.1)';

    const selectedChoices =
      answer.type === 'choice'
        ? Array.isArray(answer.choices) && answer.choices.length > 0
          ? answer.choices.filter((c): c is string => typeof c === 'string')
          : typeof answer.choice === 'string' && answer.choice
          ? [answer.choice]
          : []
        : [];
    const safeProbs = (value: unknown): Record<string, number> | null => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
      const entries = Object.entries(value as Record<string, unknown>).filter(
        (entry): entry is [string, number] =>
          typeof entry[1] === 'number' && Number.isFinite(entry[1])
      );
      return entries.length > 0 ? Object.fromEntries(entries) : null;
    };
    const isKnownType =
      answer.type === 'noul' ||
      answer.type === 'choice' ||
      answer.type === 'score' ||
      answer.type === 'text' ||
      answer.type === 'number' ||
      answer.type === 'date' ||
      answer.type === 'spans' ||
      answer.type === 'box' ||
      answer.type === 'boxes';

    return (
      <View
        key={qId}
        testID={`decision-answer-${qId}`}
        style={[
          styles.answerCard,
          { backgroundColor: colors.glass, borderColor: colors.glassBorder },
        ]}
      >
        <View style={styles.answerHeader}>
          <Text style={[styles.questionId, { color: colors.text }]} numberOfLines={1}>
            {qId}
          </Text>
          <View style={[styles.typeBadge, { backgroundColor: hexToRgba(accent, 0.14) }]}>
            <Text style={[styles.typeBadgeText, { color: accent }]}>{answer.type}</Text>
          </View>
        </View>
        {promptHint ? (
          <Text style={[styles.instructionsText, { color: colors.textMuted }]} numberOfLines={2}>
            {promptHint}
          </Text>
        ) : null}

        {answer.type === 'noul' && (
          <View style={styles.noulRow}>
            <View style={[styles.probTrack, { backgroundColor: trackColor, flex: 1 }]}>
              <View
                style={[
                  styles.probFill,
                  {
                    width: `${Math.round(
                      clampUnit(typeof answer.noul === 'number' ? answer.noul : 0) * 100
                    )}%`,
                    backgroundColor: accent,
                  },
                ]}
              />
            </View>
            <Text style={[styles.primaryValue, { color: accent }]}>
              {`${formatPct(typeof answer.noul === 'number' ? answer.noul : 0)} Yes`}
            </Text>
          </View>
        )}

        {answer.type === 'choice' && (() => {
          const probs = safeProbs(answer.probabilities);
          return (
            <View style={styles.typedBody}>
              <View style={styles.valueRow}>
                <Text style={[styles.primaryValue, { color: colors.text }]}>
                  {selectedChoices.length > 0 ? selectedChoices.join(', ') : 'No selection'}
                </Text>
                {typeof answer.confidence === 'number' && Number.isFinite(answer.confidence) && (
                  <Text style={[styles.confidenceText, { color: colors.textMuted }]}>
                    {`Confidence ${formatPct(answer.confidence)}`}
                  </Text>
                )}
              </View>
              {probs &&
                renderProbabilityRows(
                  probs,
                  selectedChoices,
                  accent,
                  colors.text,
                  colors.textMuted,
                  trackColor
                )}
            </View>
          );
        })()}

        {answer.type === 'score' && (() => {
          const probs = safeProbs(answer.probabilities);
          const scoreVal =
            typeof answer.score === 'number' && Number.isFinite(answer.score) ? answer.score : 0;
          return (
            <View style={styles.typedBody}>
              <View style={styles.valueRow}>
                <Text style={[styles.primaryValue, { color: colors.text }]}>
                  {`Score: ${scoreVal}`}
                </Text>
                {typeof answer.confidence === 'number' && Number.isFinite(answer.confidence) && (
                  <Text style={[styles.confidenceText, { color: colors.textMuted }]}>
                    {`Confidence ${formatPct(answer.confidence)}`}
                  </Text>
                )}
              </View>
              {probs &&
                renderProbabilityRows(
                  probs,
                  [String(scoreVal)],
                  accent,
                  colors.text,
                  colors.textMuted,
                  trackColor
                )}
            </View>
          );
        })()}

        {answer.type === 'text' && (
          <View style={styles.typedBody}>
            <Text style={[styles.primaryValue, { color: colors.text }]}>
              {answer.text ?? 'No match'}
            </Text>
            <Text style={[styles.confidenceText, { color: colors.textMuted }]}>
              {`Found ${formatPct(answer.found)}${
                answer.span ? ` • chars ${answer.span[0]}..${answer.span[1]}` : ''
              }`}
            </Text>
          </View>
        )}

        {answer.type === 'number' && (
          <View style={styles.typedBody}>
            <Text style={[styles.primaryValue, { color: colors.text }]}>
              {answer.number !== null && answer.number !== undefined
                ? answer.unit
                  ? `${answer.number} ${answer.unit}`
                  : String(answer.number)
                : 'No value'}
            </Text>
            <Text style={[styles.confidenceText, { color: colors.textMuted }]}>
              {[
                answer.text ? `Matched "${answer.text}"` : null,
                answer.found !== undefined ? `Found ${formatPct(answer.found)}` : null,
              ]
                .filter(Boolean)
                .join(' • ') || 'Numeric extraction'}
            </Text>
          </View>
        )}

        {answer.type === 'date' && (
          <View style={styles.typedBody}>
            <Text style={[styles.primaryValue, { color: colors.text }]}>
              {answer.date ?? 'No date'}
            </Text>
            <Text style={[styles.confidenceText, { color: colors.textMuted }]}>
              {[
                answer.text ? `Matched "${answer.text}"` : null,
                answer.found !== undefined ? `Found ${formatPct(answer.found)}` : null,
              ]
                .filter(Boolean)
                .join(' • ') || 'Date extraction'}
            </Text>
          </View>
        )}

        {answer.type === 'spans' && renderSpansAnswer(answer, accent, colors, trackColor)}

        {(answer.type === 'box' || answer.type === 'boxes') &&
          renderBoxAnswer(answer, accent)}

        {!isKnownType && (
          <Text style={[styles.confidenceText, { color: colors.textMuted }]}>
            {JSON.stringify(answer)}
          </Text>
        )}
      </View>
    );
  };

  const renderSpansAnswer = (
    answer: SpansAnswer,
    accentHex: string,
    themeColors: typeof colors,
    _trackColor: string
  ) => {
    const spansList = Array.isArray(answer.spans)
      ? answer.spans.filter(
          (sp): sp is NonNullable<typeof sp> =>
            Boolean(sp && typeof sp === 'object' && typeof sp.text === 'string')
        )
      : [];
    const effectiveSource = sourceText || envelope?.stateSummary;
    const segments = effectiveSource
      ? buildHighlightedTextSegments(effectiveSource, spansList)
      : null;

    return (
      <View style={styles.typedBody}>
        {segments ? (
          <View
            testID="decision-spans-highlighted-text"
            style={[
              styles.highlightedTextBox,
              { backgroundColor: themeColors.skyBottom, borderColor: themeColors.glassBorder },
            ]}
          >
            <Text style={[styles.highlightedTextBase, { color: themeColors.text }]}>
              {segments.map((seg, segIdx) =>
                seg.highlighted ? (
                  <Text
                    key={segIdx}
                    style={{
                      backgroundColor: hexToRgba(accentHex, 0.24),
                      color: themeColors.text,
                      fontWeight: '700',
                    }}
                  >
                    {seg.text}
                  </Text>
                ) : (
                  <Text key={segIdx}>{seg.text}</Text>
                )
              )}
            </Text>
          </View>
        ) : null}

        <View style={styles.spansChipsRow}>
          {spansList.map((sp, spIdx) => (
            <View
              key={`${sp.text}_${spIdx}`}
              style={[
                styles.spanChip,
                {
                  backgroundColor: hexToRgba(accentHex, 0.14),
                  borderColor: hexToRgba(accentHex, 0.35),
                },
              ]}
            >
              <Text style={[styles.spanChipText, { color: themeColors.text }]}>
                {`"${sp.text}" (${formatPct(typeof sp.found === 'number' ? sp.found : 0)})`}
              </Text>
            </View>
          ))}
        </View>
        <Text style={[styles.confidenceText, { color: themeColors.textMuted }]}>
          {`${typeof answer.count === 'number' ? answer.count : spansList.length}${answer.at_least ? '+' : ''} span(s) matched`}
        </Text>
      </View>
    );
  };

  const renderBoxAnswer = (answer: BoxAnswer | BoxesAnswer, accentHex: string) => {
    const boxes: OverlayBoxEntry[] =
      answer.type === 'box'
        ? answer.box && typeof answer.box === 'object'
          ? [{ box: answer.box, label: '#1', confidence: answer.confidence }]
          : []
        : Array.isArray(answer.boxes)
        ? answer.boxes
            .filter((item): item is NonNullable<typeof item> => Boolean(item && item.box && typeof item.box === 'object'))
            .map((item, idx) => ({
              box: item.box,
              label: `#${idx + 1}`,
              confidence: item.confidence,
            }))
        : [];

    if (boxes.length === 0) {
      return (
        <Text style={[styles.confidenceText, { color: colors.textMuted }]}>
          No bounding box matched.
        </Text>
      );
    }

    return (
      <BoundingBoxOverlay
        boxes={boxes}
        sourceImageUri={sourceImageUri}
        width={Math.max(200, cardWidth - 52)}
        accent={accentHex}
        onAccent={aurora.onAccent}
        canvasBg={colors.skyBottom}
        borderColor={colors.glassBorder}
        mutedColor={colors.textMuted}
      />
    );
  };

  const costLabel = envelope?.estimate
    ? formatEstimatedDecisionCost(envelope.estimate, effectiveMode)
    : '$0.00';

  return (
    <View
      testID="liquid-decision-card"
      style={[
        styles.cardContainer,
        {
          width: cardWidth,
          backgroundColor: colors.bubbleAssistant,
          borderColor: colors.bubbleAssistantBorder,
        },
      ]}
    >
      {/* Header */}
      <View style={styles.headerRow}>
        <View style={[styles.modePill, { backgroundColor: hexToRgba(accent, 0.14) }]}>
          <Text style={[styles.modePillText, { color: accent }]}>
            {effectiveMode === 'local' ? 'LOCAL D1' : 'CLOUD D1'}
          </Text>
        </View>
        <Text style={[styles.headerTitle, { color: colors.text }]} numberOfLines={1}>
          {status === 'evaluating'
            ? 'Evaluating Decision...'
            : status === 'completed'
            ? 'Decision Result'
            : status === 'cancelled'
            ? 'Decision Cancelled'
            : status === 'error'
            ? 'Decision Failed'
            : 'Liquid Decision'}
        </Text>
      </View>

      {/* Evaluating state */}
      {status === 'evaluating' && (
        <View testID="decision-progress-state" style={styles.evaluatingSection}>
          <View style={styles.evaluatingRow}>
            <ActivityIndicator size="small" color={accent} />
            <Text style={[styles.evaluatingText, { color: colors.textMuted }]}>
              {`Running ${questionCount ?? 1} question(s) on ${effectiveModel}${
                questionTypes?.length ? ` (${questionTypes.join(', ')})` : ''
              }`}
            </Text>
          </View>
          <View style={[styles.progressTrack, { backgroundColor: colors.skyTop }]}>
            <View style={[styles.progressIndeterminate, { backgroundColor: accent }]} />
          </View>
          {onCancel && (
            <PressableScale
              scaleTo={0.95}
              onPress={onCancel}
              accessibilityRole="button"
              accessibilityLabel="Cancel liquid decision"
              style={[styles.cancelButton, { borderColor: colors.glassBorder }]}
            >
              <Text style={[styles.cancelButtonText, { color: colors.text }]}>Cancel</Text>
            </PressableScale>
          )}
        </View>
      )}

      {/* Completed state */}
      {status === 'completed' && envelope && (
        <View style={styles.completedSection}>
          {envelope.stateSummary ? (
            <Text style={[styles.stateSummary, { color: colors.textMuted }]} numberOfLines={2}>
              {envelope.stateSummary}
            </Text>
          ) : null}

          <View style={styles.answersList}>
            {answerEntries.map(([qId, ans]) =>
              renderAnswerBlock(qId, ans, envelope.questions?.[qId])
            )}
          </View>

          {/* Metadata chips */}
          <View style={styles.metaRow}>
            <View style={[styles.chip, { backgroundColor: colors.skyBottom }]}>
              <Text style={[styles.chipText, { color: colors.textMuted }]}>{effectiveModel}</Text>
            </View>
            <View style={[styles.chip, { backgroundColor: colors.skyBottom }]}>
              <Text style={[styles.chipText, { color: colors.textMuted }]}>
                {`~${envelope.estimate?.estimatedTotalTokens ?? 0} tok (0 gen)`}
              </Text>
            </View>
            <View style={[styles.chip, { backgroundColor: colors.skyBottom }]}>
              <Text style={[styles.chipText, { color: colors.textMuted }]}>{costLabel}</Text>
            </View>
          </View>

          {/* Action buttons */}
          <View style={styles.actionsRow}>
            <PressableScale
              scaleTo={0.95}
              onPress={handleSave}
              accessibilityRole="button"
              accessibilityLabel="Save decision report"
              style={[styles.actionBtn, { borderColor: colors.glassBorder }]}
            >
              <Text style={[styles.actionBtnText, { color: colors.text }]}>
                {savedSuccess ? '✓ Saved' : 'Save'}
              </Text>
            </PressableScale>

            <PressableScale
              scaleTo={0.95}
              onPress={handleShare}
              accessibilityRole="button"
              accessibilityLabel="Share decision result"
              style={[styles.actionBtn, { borderColor: colors.glassBorder }]}
            >
              <Text style={[styles.actionBtnText, { color: colors.text }]}>Share</Text>
            </PressableScale>

            <PressableScale
              scaleTo={0.95}
              onPress={handleCopyJson}
              accessibilityRole="button"
              accessibilityLabel="Copy decision JSON"
              style={[styles.actionBtn, { borderColor: colors.glassBorder }]}
            >
              <Text style={[styles.actionBtnText, { color: colors.text }]}>
                {copiedJson ? '✓ Copied' : 'Copy JSON'}
              </Text>
            </PressableScale>

            {compact ? (
              <PressableScale
                scaleTo={0.95}
                onPress={handleOpenScreen}
                accessibilityRole="button"
                accessibilityLabel="Open decisions screen"
                style={[styles.actionBtn, { borderColor: colors.glassBorder }]}
              >
                <Text style={[styles.actionBtnText, { color: colors.text }]}>Results</Text>
              </PressableScale>
            ) : (
              <PressableScale
                scaleTo={0.95}
                onPress={() => setModalVisible(true)}
                accessibilityRole="button"
                accessibilityLabel="Inspect decision JSON"
                style={[styles.actionBtn, { borderColor: colors.glassBorder }]}
              >
                <Text style={[styles.actionBtnText, { color: colors.text }]}>Inspect</Text>
              </PressableScale>
            )}
          </View>

          {actionError && (
            <Text style={[styles.actionErrorText, { color: accent }]}>{actionError}</Text>
          )}
        </View>
      )}

      {/* Cancelled or Error state */}
      {(status === 'cancelled' || status === 'error') && (
        <View testID="decision-error-state" style={styles.errorSection}>
          <Text style={[styles.errorDescription, { color: colors.textMuted }]}>
            {errorMessage ||
              (status === 'cancelled'
                ? 'Decision evaluation was cancelled.'
                : 'An error occurred while evaluating this decision.')}
          </Text>
          {onRetry && (
            <PressableScale
              scaleTo={0.95}
              onPress={onRetry}
              accessibilityRole="button"
              accessibilityLabel="Retry liquid decision"
              style={[styles.retryBtn, { backgroundColor: accent }]}
            >
              <Text style={[styles.retryBtnText, { color: aurora.onAccent }]}>Retry</Text>
            </PressableScale>
          )}
        </View>
      )}

      {/* Fullscreen inspect modal */}
      {envelope && (
        <Modal
          visible={modalVisible}
          transparent
          animationType="fade"
          onRequestClose={() => setModalVisible(false)}
        >
          <SafeAreaView style={[styles.modalBackdrop, { backgroundColor: colors.skyTop }]}>
            <View style={[styles.modalHeader, { borderBottomColor: colors.glassBorder }]}>
              <Text style={[styles.modalTitle, { color: colors.text, fontSize: sizes.title }]}>
                Decision Payload
              </Text>
              <Pressable
                onPress={() => setModalVisible(false)}
                accessibilityRole="button"
                accessibilityLabel="Close payload modal"
                style={styles.modalCloseBtn}
              >
                <Text style={[styles.modalCloseText, { color: accent }]}>Close</Text>
              </Pressable>
            </View>
            <ScrollView style={styles.modalScroll} contentContainerStyle={styles.modalScrollContent}>
              <Text style={[styles.jsonPreview, { color: colors.text }]}>
                {JSON.stringify(envelope, null, 2)}
              </Text>
            </ScrollView>
          </SafeAreaView>
        </Modal>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  cardContainer: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 12,
    gap: 10,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  modePill: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
  },
  modePillText: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  headerTitle: {
    fontSize: 14,
    fontWeight: '700',
    flex: 1,
  },
  evaluatingSection: {
    gap: 8,
  },
  evaluatingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  evaluatingText: {
    fontSize: 12,
    flex: 1,
  },
  progressTrack: {
    height: 6,
    borderRadius: 3,
    overflow: 'hidden',
  },
  progressIndeterminate: {
    width: '60%',
    height: '100%',
    borderRadius: 3,
  },
  cancelButton: {
    alignSelf: 'flex-start',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  cancelButtonText: {
    fontSize: 12,
    fontWeight: '600',
  },
  completedSection: {
    gap: 10,
  },
  stateSummary: {
    fontSize: 12,
    fontStyle: 'italic',
  },
  answersList: {
    gap: 8,
  },
  answerCard: {
    borderRadius: 12,
    borderWidth: 1,
    padding: 10,
    gap: 6,
  },
  answerHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  questionId: {
    fontSize: 13,
    fontWeight: '700',
    flex: 1,
  },
  typeBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  typeBadgeText: {
    fontSize: 11,
    fontWeight: '700',
  },
  instructionsText: {
    fontSize: 12,
  },
  noulRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  typedBody: {
    gap: 6,
  },
  valueRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    gap: 8,
  },
  primaryValue: {
    fontSize: 14,
    fontWeight: '700',
  },
  confidenceText: {
    fontSize: 11,
    fontWeight: '500',
  },
  probList: {
    gap: 5,
  },
  probRow: {
    gap: 3,
  },
  probLabelRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  probLabel: {
    fontSize: 12,
    flex: 1,
  },
  probPct: {
    fontSize: 11,
    fontWeight: '700',
    marginLeft: 8,
  },
  probTrack: {
    height: 6,
    borderRadius: 3,
    overflow: 'hidden',
  },
  probFill: {
    height: '100%',
    borderRadius: 3,
  },
  highlightedTextBox: {
    borderRadius: 8,
    borderWidth: 1,
    padding: 8,
  },
  highlightedTextBase: {
    fontSize: 12,
    lineHeight: 18,
  },
  spansChipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  spanChip: {
    borderRadius: 8,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  spanChipText: {
    fontSize: 11,
    fontWeight: '600',
  },
  boxSection: {
    gap: 6,
  },
  boxCanvas: {
    position: 'relative',
    borderRadius: 10,
    borderWidth: 1,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  boxCanvasLabel: {
    fontSize: 11,
    fontWeight: '600',
  },
  boxRect: {
    position: 'absolute',
    borderWidth: 2,
    borderRadius: 4,
  },
  boxTag: {
    position: 'absolute',
    top: 0,
    left: 0,
    paddingHorizontal: 4,
    paddingVertical: 1,
    borderBottomRightRadius: 4,
  },
  boxTagText: {
    fontSize: 9,
    fontWeight: '700',
  },
  boxCoordsList: {
    gap: 2,
  },
  boxCoordText: {
    fontSize: 11,
  },
  metaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  chip: {
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  chipText: {
    fontSize: 11,
    fontWeight: '500',
  },
  actionsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  actionBtn: {
    borderRadius: 8,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  actionBtnText: {
    fontSize: 12,
    fontWeight: '600',
  },
  actionErrorText: {
    fontSize: 11,
    fontWeight: '600',
  },
  errorSection: {
    gap: 8,
  },
  errorDescription: {
    fontSize: 12,
    lineHeight: 18,
  },
  retryBtn: {
    alignSelf: 'flex-start',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  retryBtnText: {
    fontSize: 12,
    fontWeight: '700',
  },
  modalBackdrop: {
    flex: 1,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
  },
  modalTitle: {
    fontWeight: '700',
  },
  modalCloseBtn: {
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  modalCloseText: {
    fontSize: 14,
    fontWeight: '700',
  },
  modalScroll: {
    flex: 1,
  },
  modalScrollContent: {
    padding: 16,
  },
  jsonPreview: {
    fontSize: 12,
    lineHeight: 18,
  },
});
