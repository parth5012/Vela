import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { AuroraScreen } from '../../components/ui/settingsKit';
import {
  ActionsCard,
  AiAndChatCard,
  AtAGlanceCard,
  DisplayControlsCard,
  NetworkAndSyncCard,
  RecentResponsesCard,
  StatusSummaryCard,
  StorageStatsCard,
  TasksAndMediaCard,
  UiSmoothnessCard,
  type CopyFeedback,
  type StatusMeta,
} from '../../components/perf/PerformanceSections';
import { useAurora } from '../../hooks/useAurora';
import { useRecentTurnMetrics } from '../../hooks/useTurnMetrics';
import { clearAllTurnMetricsDb } from '../../db/messageMetricsRepository';
import { clearAllTurnMetrics } from '../../store/useTurnMetricsStore';
import { useConfigStore } from '../../store/useConfigStore';
import { useOfflineStore, type LastHealthProbe } from '../../store/useOfflineStore';
import { getElevation } from '../../utils/elevation';
import { getContrastForeground, getStatusTones, isDarkTheme } from '../../utils/theme';
import { clearPersistedMetrics, snapshot, type MetricsSnapshot } from '../../utils/metrics';
import { redactSecrets } from '../../utils/metricsCatalog';
import { checkAllJourneyBudgets, type JourneyBudgetResult } from '../../utils/metricsBudgets';
import { formatMetricsReportMarkdown, formatMib } from '../../utils/metricsFormat';
import { getNetworkSummary, type DailySummary } from '../../utils/networkMetrics';
import { perfTracker } from '../../utils/perfTracker';
import { recordDatabaseSizeMib } from '../../utils/storageMetrics';
import { healthProbeManager } from '../../utils/healthProbe';
import type { ChatTurnMetrics } from '../../utils/chatTurnMetrics';

function buildStatusMeta(
  totalEvaluated: number,
  violationCount: number,
  tones: ReturnType<typeof getStatusTones>
): StatusMeta {
  if (totalEvaluated === 0) {
    return {
      label: 'No data recorded yet',
      detail: 'Send a message, sync data, or run a health check to populate measurements.',
      tone: tones.neutral,
    };
  }
  if (violationCount === 0) {
    return {
      label: 'All measured budgets healthy',
      detail: `${totalEvaluated} active checks within target thresholds.`,
      tone: tones.success,
    };
  }
  return {
    label: `${violationCount} budget warning${violationCount === 1 ? '' : 's'}`,
    detail: 'One or more recent journeys exceeded target thresholds.',
    tone: violationCount > 2 ? tones.danger : tones.warning,
  };
}

function summarizeBudgets(budgetResults: Record<string, JourneyBudgetResult>) {
  const list = Object.values(budgetResults);
  return {
    totalEvaluated: list.reduce((sum, item) => sum + item.evaluated, 0),
    violations: list.flatMap((item) => item.violations),
  };
}

async function copyDiagnosticsReport(params: {
  snap: MetricsSnapshot;
  recentTurns: readonly ChatTurnMetrics[];
  lastHealthProbe: LastHealthProbe | null;
  networkSummary: DailySummary;
  budgetResults: Record<string, JourneyBudgetResult>;
  heapSupported: boolean;
  pendingQueueCount: number;
}): Promise<CopyFeedback> {
  try {
    const report = formatMetricsReportMarkdown({
      snapshot: params.snap,
      turns: [...params.recentTurns],
      health: params.lastHealthProbe ? { ...params.lastHealthProbe } : null,
      network: params.networkSummary,
      budgets: params.budgetResults,
      environment: {
        platform: Platform.OS,
        heapSupported: params.heapSupported,
        pendingQueueCount: params.pendingQueueCount,
      },
    });
    await Clipboard.setStringAsync(redactSecrets(report));
    return {
      kind: 'success',
      message: 'Diagnostics report copied to clipboard with secrets redacted.',
    };
  } catch {
    return {
      kind: 'error',
      message: 'Could not copy diagnostics report to clipboard.',
    };
  }
}

function ClearMetricsConfirmModal({
  visible,
  clearing,
  onCancel,
  onConfirm,
}: {
  visible: boolean;
  clearing: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { colors, sizes, theme } = useAurora();
  const tones = getStatusTones(isDarkTheme(theme));
  const confirmTextColor = getContrastForeground(tones.danger.fg);

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <View style={styles.modalBackdrop}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onCancel}
          accessibilityRole="button"
          accessibilityLabel="Dismiss clear metrics confirmation"
        />
        <View
          style={[
            styles.modalCard,
            { backgroundColor: colors.card, borderColor: tones.danger.bg },
          ]}
        >
          <Text style={[styles.modalTitle, { color: tones.danger.fg, fontSize: sizes.title }]}>
            Clear Metrics History
          </Text>
          <Text style={[styles.modalBody, { color: colors.textMuted, fontSize: sizes.sub }]}>
            Reset all persisted and in-memory performance counters, samples, and recent response stats?
          </Text>
          <View style={styles.modalActions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Cancel clear metrics"
              onPress={onCancel}
              disabled={clearing}
              style={({ pressed }) => [
                styles.modalBtnSecondary,
                { borderColor: colors.border, backgroundColor: colors.background },
                pressed && styles.btnPressed,
              ]}
            >
              <Text style={[styles.modalBtnText, { color: colors.text, fontSize: sizes.sub }]}>
                Cancel
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Confirm clear metrics history"
              onPress={onConfirm}
              disabled={clearing}
              style={({ pressed }) => [
                styles.modalBtnDestructive,
                { backgroundColor: tones.danger.fg, borderColor: tones.danger.bg },
                pressed && styles.btnPressed,
              ]}
            >
              <Text style={[styles.modalBtnText, { color: confirmTextColor, fontSize: sizes.sub }]}>
                {clearing ? 'Clearing...' : 'Clear'}
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

function usePerformanceAutoRefresh(refreshSnapshot: () => void) {
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const refreshWithDbSize = useCallback(async () => {
    try {
      await recordDatabaseSizeMib();
    } catch {
      if (!isMountedRef.current) return;
    }
    if (isMountedRef.current) {
      refreshSnapshot();
    }
  }, [refreshSnapshot]);

  useFocusEffect(
    useCallback(() => {
      void refreshWithDbSize();
    }, [refreshWithDbSize])
  );

  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        void refreshWithDbSize();
      }
    });
    return () => sub?.remove?.();
  }, [refreshWithDbSize]);
}

function usePerformanceDiagnosticsActions(
  refreshSnapshot: () => void,
  reportParams: {
    snap: MetricsSnapshot;
    recentTurns: readonly ChatTurnMetrics[];
    lastHealthProbe: LastHealthProbe | null;
    networkSummary: DailySummary;
    budgetResults: Record<string, JourneyBudgetResult>;
    heapSupported: boolean;
    pendingQueueCount: number;
  }
) {
  const [probing, setProbing] = useState(false);
  const [measuringDb, setMeasuringDb] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearModalVisible, setClearModalVisible] = useState(false);
  const [copyFeedback, setCopyFeedback] = useState<CopyFeedback | null>(null);
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) {
        clearTimeout(feedbackTimerRef.current);
      }
    };
  }, []);

  const onRunHealthCheck = useCallback(() => {
    if (probing) return;
    setProbing(true);
    healthProbeManager
      .executeProbe()
      .catch(() => {})
      .finally(() => {
        setProbing(false);
        refreshSnapshot();
      });
  }, [probing, refreshSnapshot]);

  const onMeasureDbSize = useCallback(() => {
    if (measuringDb) return;
    setMeasuringDb(true);
    recordDatabaseSizeMib()
      .catch(() => {})
      .finally(() => {
        setMeasuringDb(false);
        refreshSnapshot();
      });
  }, [measuringDb, refreshSnapshot]);

  const onCopyReport = useCallback(async () => {
    const result = await copyDiagnosticsReport(reportParams);
    setCopyFeedback(result);
    if (feedbackTimerRef.current !== null) {
      clearTimeout(feedbackTimerRef.current);
    }
    feedbackTimerRef.current = setTimeout(() => {
      feedbackTimerRef.current = null;
      setCopyFeedback(null);
    }, 4000);
  }, [reportParams]);

  const onConfirmClear = useCallback(async () => {
    if (clearing) return;
    setClearing(true);
    try {
      await clearAllTurnMetricsDb();
      perfTracker.reset();
      clearAllTurnMetrics();
      await clearPersistedMetrics();
    } finally {
      setClearing(false);
      setClearModalVisible(false);
      setCopyFeedback(null);
      refreshSnapshot();
    }
  }, [clearing, refreshSnapshot]);

  return {
    probing,
    measuringDb,
    clearing,
    clearModalVisible,
    setClearModalVisible,
    copyFeedback,
    onRunHealthCheck,
    onMeasureDbSize,
    onCopyReport,
    onConfirmClear,
  };
}

function usePerformanceDiagnosticsState() {
  const lastHealthProbe = useOfflineStore((s) => s.lastHealthProbe);
  const pendingQueueCount = useOfflineStore((s) => s.pendingQueueCount);
  const recentTurns = useRecentTurnMetrics(20);
  const [snap, setSnap] = useState<MetricsSnapshot>(() => snapshot());
  const refreshSnapshot = useCallback(() => {
    setSnap(snapshot());
  }, []);

  usePerformanceAutoRefresh(refreshSnapshot);

  const budgetResults = useMemo(() => checkAllJourneyBudgets(snap), [snap]);
  const networkSummary = useMemo(() => getNetworkSummary(snap), [snap]);
  const heapSupported = perfTracker.isHeapMemorySupported();

  const actions = usePerformanceDiagnosticsActions(refreshSnapshot, {
    snap,
    recentTurns,
    lastHealthProbe,
    networkSummary,
    budgetResults,
    heapSupported,
    pendingQueueCount,
  });

  return {
    snap,
    lastHealthProbe,
    pendingQueueCount,
    recentTurns,
    budgetResults,
    networkSummary,
    heapSupported,
    refreshSnapshot,
    ...actions,
  };
}

export default function PerformanceSettingsScreen() {
  const { colors, theme } = useAurora();
  const tones = getStatusTones(isDarkTheme(theme));
  const heroElevation = getElevation(theme, colors.background).e2;
  const showMessagePerfChip = useConfigStore((s) => s.showMessagePerfChip);
  const setShowMessagePerfChip = useConfigStore((s) => s.setShowMessagePerfChip);
  const perfHudMode = useConfigStore((s) => s.perfHudMode);
  const setPerfHudMode = useConfigStore((s) => s.setPerfHudMode);
  const perfDetailLevel = useConfigStore((s) => s.perfDetailLevel);
  const setPerfDetailLevel = useConfigStore((s) => s.setPerfDetailLevel);
  const perfUiEnabled = useConfigStore((s) => s.perfUiEnabled);
  const setPerfUiEnabled = useConfigStore((s) => s.setPerfUiEnabled);

  const diag = usePerformanceDiagnosticsState();
  const { totalEvaluated, violations } = useMemo(
    () => summarizeBudgets(diag.budgetResults),
    [diag.budgetResults]
  );
  const statusMeta = useMemo(
    () => buildStatusMeta(totalEvaluated, violations.length, tones),
    [totalEvaluated, violations.length, tones]
  );
  const heapValue = diag.heapSupported
    ? formatMib(perfTracker.getHeapMemoryMb())
    : 'Unavailable on device runtime';

  return (
    <AuroraScreen
      title="Performance"
      subtitle="Runtime speeds, smoothness estimates, and network diagnostics"
    >
      <StatusSummaryCard
        heroElevation={heroElevation}
        statusMeta={statusMeta}
        violations={violations}
        onRefresh={diag.refreshSnapshot}
      />
      <DisplayControlsCard
        perfUiEnabled={perfUiEnabled}
        onTogglePerfUi={setPerfUiEnabled}
        showMessagePerfChip={showMessagePerfChip}
        onToggleChip={setShowMessagePerfChip}
        perfHudMode={perfHudMode}
        onChangeHudMode={setPerfHudMode}
        perfDetailLevel={perfDetailLevel}
        onChangeDetailLevel={setPerfDetailLevel}
      />
      <AtAGlanceCard snap={diag.snap} />
      <AiAndChatCard snap={diag.snap} detailLevel={perfDetailLevel} />
      <UiSmoothnessCard snap={diag.snap} heapValue={heapValue} detailLevel={perfDetailLevel} />
      <NetworkAndSyncCard
        snap={diag.snap}
        lastHealthProbe={diag.lastHealthProbe}
        pendingQueueCount={diag.pendingQueueCount}
        networkSummary={diag.networkSummary}
        detailLevel={perfDetailLevel}
      />
      <StorageStatsCard
        snap={diag.snap}
        measuringDb={diag.measuringDb}
        onMeasureDbSize={diag.onMeasureDbSize}
        detailLevel={perfDetailLevel}
      />
      <TasksAndMediaCard snap={diag.snap} />
      <RecentResponsesCard recentTurns={diag.recentTurns} detailLevel={perfDetailLevel} />
      <ActionsCard
        probing={diag.probing}
        copyFeedback={diag.copyFeedback}
        onRunHealthCheck={diag.onRunHealthCheck}
        onCopyReport={() => {
          void diag.onCopyReport();
        }}
        onClearMetrics={() => diag.setClearModalVisible(true)}
      />
      <ClearMetricsConfirmModal
        visible={diag.clearModalVisible}
        clearing={diag.clearing}
        onCancel={() => diag.setClearModalVisible(false)}
        onConfirm={() => {
          void diag.onConfirmClear();
        }}
      />
    </AuroraScreen>
  );
}

const styles = StyleSheet.create({
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.6)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  modalCard: {
    width: '100%',
    maxWidth: 420,
    borderRadius: 16,
    borderWidth: 1,
    padding: 20,
    gap: 12,
  },
  modalTitle: {
    fontWeight: '700',
  },
  modalBody: {
    lineHeight: 18,
  },
  modalActions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 8,
  },
  modalBtnSecondary: {
    flex: 1,
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
  },
  modalBtnDestructive: {
    flex: 1,
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
  },
  modalBtnText: {
    fontWeight: '700',
  },
  btnPressed: {
    opacity: 0.85,
  },
});
