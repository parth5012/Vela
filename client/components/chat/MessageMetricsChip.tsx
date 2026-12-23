import React from 'react';
import { StyleSheet, Text } from 'react-native';
import { useTurnMetrics } from '../../hooks/useTurnMetrics';
import { useConfigStore } from '../../store/useConfigStore';
import { formatDurationMs, formatRate } from '../../utils/metricsFormat';
import { FONT_SIZES, type FontSizes, type ThemeColors } from '../../utils/theme';

export interface MessageMetricsChipProps {
  messageId?: string;
  colors: ThemeColors;
  sizes?: Pick<FontSizes, 'sub'>;
}

function MessageMetricsChipContent({
  messageId,
  colors,
  sizes,
}: {
  messageId: string;
  colors: ThemeColors;
  sizes?: Pick<FontSizes, 'sub'>;
}) {
  const perfDetailLevel = useConfigStore((s) => s.perfDetailLevel);
  const metrics = useTurnMetrics(messageId);

  if (!metrics || metrics.outcome === 'empty') {
    return null;
  }

  const parts: string[] = [
    metrics.ttftMs !== null
      ? formatDurationMs(metrics.ttftMs)
      : formatDurationMs(metrics.totalMs),
  ];

  if (metrics.tokensPerSec !== null) {
    parts.push(formatRate(metrics.tokensPerSec, 'tok/s'));
  } else if (metrics.charsPerSec !== null) {
    parts.push(formatRate(metrics.charsPerSec, 'chars/s'));
  }

  if (perfDetailLevel === 'detailed') {
    if (metrics.ttftMs !== null) {
      parts.push(`Total ${formatDurationMs(metrics.totalMs)}`);
    }
    if (metrics.toolCount !== null && metrics.toolCount > 0) {
      parts.push(`${metrics.toolCount} tools`);
    }
  }

  if (metrics.isSimulated) {
    parts.push('Simulated');
  }

  const label = parts.join(' | ');
  const chipFontSize = Math.max(10, (sizes?.sub ?? FONT_SIZES.medium.sub) - 2);
  return (
    <Text
      style={[styles.chipText, { color: colors.textMuted, fontSize: chipFontSize }]}
      accessibilityLabel={`Response metrics: ${label}`}
      numberOfLines={1}
    >
      {label}
    </Text>
  );
}

export default function MessageMetricsChip({ messageId, colors, sizes }: MessageMetricsChipProps) {
  const showMessagePerfChip = useConfigStore((s) => s.showMessagePerfChip);
  const perfUiEnabled = useConfigStore((s) => s.perfUiEnabled);

  if (!perfUiEnabled || !showMessagePerfChip || !messageId) {
    return null;
  }

  return <MessageMetricsChipContent messageId={messageId} colors={colors} sizes={sizes} />;
}

const styles = StyleSheet.create({
  chipText: {
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
    letterSpacing: 0.2,
  },
});
