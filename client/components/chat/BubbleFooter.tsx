import React, { useEffect, useMemo, useRef } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';
import { formatTimestamp } from '../../utils/date';
import { DURATIONS, EASING } from '../../utils/motion';
import { useReducedMotion } from '../../hooks/useReducedMotion';
import type { AuroraGradient, FontSizes, ThemeColors } from '../../utils/theme';
import MessageMetricsChip from './MessageMetricsChip';

/**
 * Pinned timestamp footer rendered as the last child inside `styles.bubble`.
 *
 * Governed by ADR-0005 and docs/wayfinder/280-bubble-footer-spec.md.
 * NOTE: the `aurora` prop is the `AuroraGradient` object returned by
 * `useAurora()`/`getAurora()` (acc1/acc2/glow/onAccent), not `AuroraTokens`.
 */
export interface BubbleFooterProps {
  messageId?: string;
  createdAt?: string;
  isUser: boolean;
  isStreaming?: boolean;
  inViewport?: boolean;
  aurora: AuroraGradient;
  colors: ThemeColors;
  sizes?: Pick<FontSizes, 'sub'>;
  showPerfChip?: boolean;
}

function StreamingPulseDot({ color }: { color: string }) {
  const pulse = useRef(new Animated.Value(0.4)).current;
  const reducedMotion = useReducedMotion();

  useEffect(() => {
    if (reducedMotion) {
      pulse.setValue(0.8);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 1.0,
          duration: DURATIONS.transition,
          easing: EASING.out,
          useNativeDriver: true,
        }),
        Animated.timing(pulse, {
          toValue: 0.4,
          duration: DURATIONS.transition,
          easing: EASING.out,
          useNativeDriver: true,
        }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [pulse, reducedMotion]);

  return (
    <Animated.View
      testID="bubble-footer-streaming-dot"
      style={[styles.dot, { backgroundColor: color, opacity: pulse }]}
    />
  );
}

export default function BubbleFooter({
  messageId,
  createdAt,
  isUser,
  isStreaming = false,
  inViewport = true,
  aurora,
  colors,
  sizes,
  showPerfChip,
}: BubbleFooterProps) {
  const formatted = useMemo(() => formatTimestamp(createdAt), [createdAt]);
  const showDot = Boolean(isStreaming && !isUser && formatted !== null && inViewport);
  const canMountPerfChip = Boolean(!isUser && !isStreaming && messageId && showPerfChip !== false);
  if (formatted === null && !showDot && !canMountPerfChip) return null;

  return (
    <View style={styles.footerRow}>
      {canMountPerfChip ? (
        <MessageMetricsChip messageId={messageId} colors={colors} sizes={sizes} />
      ) : null}
      {showDot ? <StreamingPulseDot color={aurora.acc1} /> : null}
      {formatted !== null ? (
        <Text
          accessibilityLabel={`Sent at ${formatted}`}
          style={[styles.timestamp, { color: colors.textMuted, opacity: 1 }]}
        >
          {formatted}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  footerRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    alignItems: 'center',
    marginTop: 4,
    gap: 4,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  timestamp: {
    fontSize: 10,
    fontWeight: '400',
    fontVariant: ['tabular-nums'],
    letterSpacing: 0.25,
  },
});
