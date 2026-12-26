import React, { useEffect, useRef, useState } from 'react';
import { Animated, AppState, Platform, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { useAurora } from '../../hooks/useAurora';
import { useReducedMotion } from '../../hooks/useReducedMotion';
import { useConfigStore } from '../../store/useConfigStore';
import { useActiveStreamStore } from '../../store/useActiveStreamStore';
import { useRecentTurnMetrics } from '../../hooks/useTurnMetrics';
import { latestSample, snapshot } from '../../utils/metrics';
import { METRIC_NAMES } from '../../utils/metricsCatalog';
import { formatDurationMs, formatFps, formatMib, formatRate } from '../../utils/metricsFormat';
import { perfTracker } from '../../utils/perfTracker';
import { getElevation } from '../../utils/elevation';
import { DURATIONS, EASING } from '../../utils/motion';
import { getStatusTones, isDarkTheme } from '../../utils/theme';
import type { ChatTurnMetrics } from '../../utils/chatTurnMetrics';
import PressableScale from '../ui/PressableScale';
import { StatRow } from '../ui/settingsKit';

export interface PerformanceHudProps {
  suppressed?: boolean;
}

interface HudMetrics {
  fps: number | null;
  droppedFrames: number;
  longTasks: number;
}

function readHudMetrics(): HudMetrics {
  const snap = snapshot();
  return {
    fps: latestSample(METRIC_NAMES.UI_FPS, snap),
    droppedFrames: snap.counters[METRIC_NAMES.FRAMES_DROPPED] ?? 0,
    longTasks: snap.counters[METRIC_NAMES.TASKS_LONG_COUNT] ?? 0,
  };
}

function isHudForegroundActive(): boolean {
  if (AppState.currentState !== 'active') {
    return false;
  }
  if (Platform.OS === 'web' && typeof document !== 'undefined' && document.hidden) {
    return false;
  }
  return true;
}

function formatLastSpeed(lastTurn: ChatTurnMetrics | null): string {
  if (!lastTurn) return 'Not recorded';
  if (lastTurn.tokensPerSec !== null) {
    return formatRate(lastTurn.tokensPerSec, 'tok/s');
  }
  return formatRate(lastTurn.charsPerSec, 'chars/s');
}

function CompactHudPill({
  fpsText,
  ttftText,
  longTasks,
  isStreaming,
  onExpand,
}: {
  fpsText: string;
  ttftText: string;
  longTasks: number;
  isStreaming: boolean;
  onExpand: () => void;
}) {
  const { colors, sizes, aurora, theme } = useAurora();
  const tones = getStatusTones(isDarkTheme(theme));
  const e2 = getElevation(theme, colors.background).e2;
  const slowSuffix = longTasks > 0 ? ` | ${longTasks} slow` : '';
  const pillText = `${fpsText} | ${ttftText}${slowSuffix}`;
  return (
    <PressableScale
      scaleTo={0.96}
      onPress={onExpand}
      accessibilityRole="button"
      accessibilityLabel={`Performance overlay compact: ${pillText}. Expand overlay`}
      style={[
        styles.compactPill,
        e2,
        { backgroundColor: colors.glass, borderColor: colors.glassBorder },
      ]}
    >
      <View
        style={[
          styles.statusDot,
          { backgroundColor: isStreaming ? aurora.acc1 : tones.success.fg },
        ]}
      />
      <Text style={[styles.compactText, { color: colors.text, fontSize: sizes.sub }]} numberOfLines={1}>
        {pillText}
      </Text>
    </PressableScale>
  );
}

function ExpandedHudCard({
  fpsText,
  hudMetrics,
  lastTurn,
  speedText,
  onMinimize,
  onHide,
  onOpenDiagnostics,
}: {
  fpsText: string;
  hudMetrics: HudMetrics;
  lastTurn: ChatTurnMetrics | null;
  speedText: string;
  onMinimize: () => void;
  onHide: () => void;
  onOpenDiagnostics: () => void;
}) {
  const { colors, sizes, aurora, theme } = useAurora();
  const e2 = getElevation(theme, colors.background).e2;
  const heapText = perfTracker.isHeapMemorySupported()
    ? formatMib(perfTracker.getHeapMemoryMb())
    : 'Unavailable';
  return (
    <View
      style={[
        styles.expandedCard,
        e2,
        { backgroundColor: colors.glass, borderColor: colors.glassBorder },
      ]}
    >
      <View style={styles.headerRow}>
        <Text style={[styles.headerTitle, { color: colors.text, fontSize: sizes.sub + 1 }]}>Performance</Text>
        <View style={styles.headerActions}>
          <PressableScale
            scaleTo={0.95}
            onPress={onMinimize}
            accessibilityRole="button"
            accessibilityLabel="Collapse performance overlay"
            style={[styles.miniBtn, { borderColor: colors.border, backgroundColor: colors.card }]}
          >
            <Text style={[styles.miniBtnText, { color: colors.textMuted, fontSize: sizes.sub }]}>Minimize</Text>
          </PressableScale>
          <PressableScale
            scaleTo={0.95}
            onPress={onHide}
            accessibilityRole="button"
            accessibilityLabel="Hide performance overlay"
            style={[styles.miniBtn, { borderColor: colors.border, backgroundColor: colors.card }]}
          >
            <Text style={[styles.miniBtnText, { color: colors.textMuted, fontSize: sizes.sub }]}>Hide</Text>
          </PressableScale>
        </View>
      </View>

      <StatRow label="UI frame rate (estimate)" value={fpsText} />
      <StatRow label="Dropped frames" value={String(hudMetrics.droppedFrames)} />
      <StatRow label="Long tasks" value={String(hudMetrics.longTasks)} />
      <StatRow label="Time to first text" value={lastTurn ? formatDurationMs(lastTurn.ttftMs) : 'Not recorded'} />
      <StatRow label="Last rate" value={speedText} />
      <StatRow label="Heap memory" value={heapText} isLast />

      <PressableScale
        scaleTo={0.96}
        onPress={onOpenDiagnostics}
        accessibilityRole="button"
        accessibilityLabel="Open Performance and Diagnostics settings"
        style={[styles.openBtn, { backgroundColor: aurora.acc1 }]}
      >
        <Text style={[styles.openBtnText, { color: aurora.onAccent, fontSize: sizes.sub }]}>Open Diagnostics</Text>
      </PressableScale>
    </View>
  );
}

function useHudLifecycle(
  active: boolean,
  reducedMotion: boolean,
  revealOpacity: Animated.Value,
  setHudMetrics: React.Dispatch<React.SetStateAction<HudMetrics>>
) {
  useEffect(() => {
    if (!active) {
      return;
    }
    setHudMetrics(readHudMetrics());
    let anim: Animated.CompositeAnimation | null = null;
    if (reducedMotion) {
      revealOpacity.setValue(1);
    } else {
      revealOpacity.setValue(0);
      anim = Animated.timing(revealOpacity, {
        toValue: 1,
        duration: DURATIONS.reveal,
        easing: EASING.out,
        useNativeDriver: true,
      });
      anim.start();
    }

    let intervalId: ReturnType<typeof setInterval> | null = null;
    const stopTimer = () => {
      if (intervalId !== null) {
        clearInterval(intervalId);
        intervalId = null;
      }
    };
    const syncPolling = () => {
      if (!isHudForegroundActive()) {
        stopTimer();
        return;
      }
      setHudMetrics(readHudMetrics());
      if (intervalId === null) {
        intervalId = setInterval(() => {
          setHudMetrics(readHudMetrics());
        }, 1000);
      }
    };

    syncPolling();
    const appStateSub = AppState.addEventListener('change', syncPolling);
    const hasWebDoc = Platform.OS === 'web' && typeof document !== 'undefined';
    if (hasWebDoc) {
      document.addEventListener('visibilitychange', syncPolling);
    }

    return () => {
      anim?.stop();
      stopTimer();
      appStateSub?.remove?.();
      if (hasWebDoc) {
        document.removeEventListener('visibilitychange', syncPolling);
      }
    };
  }, [active, reducedMotion, revealOpacity, setHudMetrics]);
}

export default function PerformanceHud({ suppressed = false }: PerformanceHudProps) {
  const perfHudMode = useConfigStore((s) => s.perfHudMode);
  const perfUiEnabled = useConfigStore((s) => s.perfUiEnabled);
  const setPerfHudMode = useConfigStore((s) => s.setPerfHudMode);
  const isStreaming = useActiveStreamStore((s) => s.isStreaming);
  const recentTurns = useRecentTurnMetrics(1);
  const lastTurn = recentTurns[0] ?? null;

  const insets = useSafeAreaInsets();
  const router = useRouter();
  const reducedMotion = useReducedMotion();
  const revealOpacity = useRef(new Animated.Value(0)).current;
  const [hudMetrics, setHudMetrics] = useState<HudMetrics>(() => readHudMetrics());
  const isActive = perfUiEnabled && perfHudMode !== 'off' && !suppressed;

  useHudLifecycle(isActive, reducedMotion, revealOpacity, setHudMetrics);

  if (!isActive) {
    return null;
  }

  const fpsText = hudMetrics.fps !== null ? formatFps(hudMetrics.fps) : 'FPS idle';
  const ttftText = lastTurn
    ? `First text ${formatDurationMs(lastTurn.ttftMs)}`
    : isStreaming
      ? 'Streaming'
      : 'No turns';
  const speedText = formatLastSpeed(lastTurn);
  const topOffset = insets.top + 8;

  return (
    <Animated.View
      pointerEvents="box-none"
      style={[
        styles.container,
        { top: topOffset, right: 12, opacity: revealOpacity },
        Platform.OS === 'web' ? styles.webFixed : null,
      ]}
    >
      {perfHudMode === 'compact' ? (
        <CompactHudPill
          fpsText={fpsText}
          ttftText={ttftText}
          longTasks={hudMetrics.longTasks}
          isStreaming={isStreaming}
          onExpand={() => setPerfHudMode('expanded')}
        />
      ) : (
        <ExpandedHudCard
          fpsText={fpsText}
          hudMetrics={hudMetrics}
          lastTurn={lastTurn}
          speedText={speedText}
          onMinimize={() => setPerfHudMode('compact')}
          onHide={() => setPerfHudMode('off')}
          onOpenDiagnostics={() => router.push('/settings/performance' as never)}
        />
      )}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  container: {
    position: 'absolute',
    zIndex: 90,
    alignItems: 'flex-end',
  },
  webFixed: {
    position: 'fixed' as 'absolute',
  },
  compactPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 999,
    borderWidth: 1,
    minHeight: 44,
    minWidth: 44,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  compactText: {
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  expandedCard: {
    width: 280,
    borderRadius: 18,
    borderWidth: 1,
    padding: 12,
    gap: 4,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
    gap: 8,
  },
  headerTitle: {
    fontWeight: '800',
    flexShrink: 1,
  },
  headerActions: {
    flexDirection: 'row',
    gap: 6,
  },
  miniBtn: {
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
    minHeight: 44,
    minWidth: 44,
    justifyContent: 'center',
    alignItems: 'center',
  },
  miniBtnText: {
    fontWeight: '600',
  },
  openBtn: {
    marginTop: 8,
    borderRadius: 999,
    paddingVertical: 10,
    alignItems: 'center',
    minHeight: 44,
    justifyContent: 'center',
  },
  openBtnText: {
    fontWeight: '700',
  },
});
