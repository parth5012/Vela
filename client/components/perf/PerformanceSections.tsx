import React from 'react';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import {
  Card,
  DangerButton,
  Label,
  PillGroup,
  PrimaryButton,
  SecondaryButton,
  StatRow,
  ToggleRow,
} from '../ui/settingsKit';
import { useAurora } from '../../hooks/useAurora';
import { MAX_METRIC_SAMPLES, type MetricSample, type MetricsSnapshot } from '../../utils/metrics';
import { METRIC_NAMES } from '../../utils/metricsCatalog';
import type { JourneyBudgetViolation } from '../../utils/metricsBudgets';
import {
  formatCount,
  formatDurationMs,
  formatFps,
  formatMib,
  formatRate,
  gradeMetric,
} from '../../utils/metricsFormat';
import { NETWORK_ENDPOINTS, type DailySummary } from '../../utils/networkMetrics';
import type { LastHealthProbe } from '../../store/useOfflineStore';
import { TURN_METRICS_DB_RETENTION } from '../../store/useTurnMetricsStore';
import type { ChatTurnMetrics } from '../../utils/chatTurnMetrics';
import { getStatusTones, isDarkTheme } from '../../utils/theme';

const HUD_MODE_OPTIONS: { value: 'off' | 'compact' | 'expanded'; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'compact', label: 'Compact' },
  { value: 'expanded', label: 'Expanded' },
];

const DETAIL_LEVEL_OPTIONS: { value: 'basic' | 'detailed'; label: string }[] = [
  { value: 'basic', label: 'Basic' },
  { value: 'detailed', label: 'Detailed' },
];

export interface StatusMeta {
  label: string;
  detail: string;
  tone: { bg: string; fg: string };
}

export interface CopyFeedback {
  kind: 'success' | 'error';
  message: string;
}

function computePercentileFromSamples(
  samples: readonly MetricSample[],
  metricName: string,
  p: number
): number | null {
  if (!Number.isFinite(p)) return null;
  const values = samples
    .filter((s) => s.name === metricName && s.kind !== 'counter' && Number.isFinite(s.value))
    .map((s) => s.value)
    .sort((a, b) => a - b);
  if (values.length === 0) return null;
  const normalized = p > 1 && p <= 100 ? p / 100 : p;
  const clamped = Math.min(1, Math.max(0, normalized));
  if (clamped === 0) return values[0];
  const index = Math.min(values.length - 1, Math.max(0, Math.ceil(clamped * values.length) - 1));
  return values[index];
}

export function StatusSummaryCard({
  heroElevation,
  statusMeta,
  violations,
  onRefresh,
}: {
  heroElevation: StyleProp<ViewStyle>;
  statusMeta: StatusMeta;
  violations: readonly JourneyBudgetViolation[];
  onRefresh: () => void;
}) {
  const { colors, sizes } = useAurora();
  return (
    <Card style={heroElevation}>
      <View style={styles.heroHeader}>
        <Label>Status</Label>
        <View style={[styles.badge, { backgroundColor: statusMeta.tone.bg }]}>
          <Text style={[styles.badgeText, { color: statusMeta.tone.fg, fontSize: sizes.sub }]}>
            {statusMeta.label}
          </Text>
        </View>
      </View>
      <Text style={{ color: colors.textMuted, fontSize: sizes.sub, lineHeight: 19 }}>
        {statusMeta.detail}
      </Text>
      {violations.slice(0, 4).map((v) => (
        <Text key={v.metric} style={[styles.violationLine, { color: statusMeta.tone.fg, fontSize: sizes.sub }]}>
          {v.message}
        </Text>
      ))}
      <SecondaryButton
        label="Refresh metrics"
        accessibilityLabel="Refresh performance snapshot"
        onPress={onRefresh}
      />
    </Card>
  );
}

export function DisplayControlsCard({
  perfUiEnabled,
  onTogglePerfUi,
  showMessagePerfChip,
  onToggleChip,
  perfHudMode,
  onChangeHudMode,
  perfDetailLevel,
  onChangeDetailLevel,
}: {
  perfUiEnabled: boolean;
  onTogglePerfUi: (next: boolean) => void;
  showMessagePerfChip: boolean;
  onToggleChip: (next: boolean) => void;
  perfHudMode: 'off' | 'compact' | 'expanded';
  onChangeHudMode: (next: 'off' | 'compact' | 'expanded') => void;
  perfDetailLevel: 'basic' | 'detailed';
  onChangeDetailLevel: (next: 'basic' | 'detailed') => void;
}) {
  return (
    <Card>
      <Label>Display Controls</Label>
      <ToggleRow
        label="Performance metrics"
        subtitle="Master switch for the speed chip, live overlay, and turn details"
        value={perfUiEnabled}
        onValueChange={onTogglePerfUi}
      />
      <ToggleRow
        label="Show speed on messages"
        subtitle="Display compact latency and rate below completed AI replies"
        value={showMessagePerfChip}
        onValueChange={onToggleChip}
      />
      <Label>Live Overlay</Label>
      <PillGroup options={HUD_MODE_OPTIONS} value={perfHudMode} onChange={onChangeHudMode} />
      <Label>Detail Level</Label>
      <PillGroup options={DETAIL_LEVEL_OPTIONS} value={perfDetailLevel} onChange={onChangeDetailLevel} />
    </Card>
  );
}

export function AtAGlanceCard({ snap }: { snap: MetricsSnapshot }) {
  const ttftMean = snap.stats[METRIC_NAMES.CHAT_SEND_TAP_TO_FIRST_TOKEN_MS]?.mean ?? null;
  const ttftGrade = gradeMetric(METRIC_NAMES.CHAT_SEND_TAP_TO_FIRST_TOKEN_MS, ttftMean);
  const fpsMean = snap.stats[METRIC_NAMES.UI_FPS]?.mean ?? null;
  const coldStartMs = snap.stats[METRIC_NAMES.APP_COLD_START_MS]?.mean ?? null;
  const storageMaxMs = snap.stats[METRIC_NAMES.STORAGE_QUERY_DURATION]?.max ?? null;

  return (
    <Card>
      <Label>At a Glance</Label>
      <StatRow label="App cold start" value={formatDurationMs(coldStartMs)} />
      <StatRow
        label="First token (mean)"
        value={ttftMean !== null ? `${formatDurationMs(ttftMean)} (${ttftGrade})` : 'Not recorded'}
      />
      <StatRow label="UI frame rate (estimate)" value={formatFps(fpsMean)} />
      <StatRow label="SQLite max query" value={formatDurationMs(storageMaxMs)} />
      <StatRow
        label="Local sample buffer"
        value={`${snap.samples.length} / ${MAX_METRIC_SAMPLES}`}
        isLast
      />
    </Card>
  );
}

function statMean(snap: MetricsSnapshot, key: string): number | null {
  return snap.stats[key]?.mean ?? null;
}

function counterVal(snap: MetricsSnapshot, key: string): number | null {
  return snap.counters[key] ?? null;
}

export function AiAndChatCard({
  snap,
  detailLevel = 'basic',
}: {
  snap: MetricsSnapshot;
  detailLevel?: 'basic' | 'detailed';
}) {
  const isDetailed = detailLevel === 'detailed';
  const ttftP50 = computePercentileFromSamples(
    snap.samples,
    METRIC_NAMES.CHAT_SEND_TAP_TO_FIRST_TOKEN_MS,
    0.5
  );
  const ttftP95 = computePercentileFromSamples(
    snap.samples,
    METRIC_NAMES.CHAT_SEND_TAP_TO_FIRST_TOKEN_MS,
    0.95
  );
  const settleP95 = computePercentileFromSamples(
    snap.samples,
    METRIC_NAMES.CHAT_TURN_SETTLE_MS,
    0.95
  );
  return (
    <Card>
      <Label>AI and Chat</Label>
      <StatRow label="Tap to bubble" value={formatDurationMs(statMean(snap, METRIC_NAMES.CHAT_SEND_TAP_TO_BUBBLE_MS))} />
      <StatRow label="Tap to first token p95" value={formatDurationMs(ttftP95)} />
      <StatRow label="Turn settle mean" value={formatDurationMs(statMean(snap, METRIC_NAMES.CHAT_TURN_SETTLE_MS))} />
      <StatRow label="Chat speed (chars/s)" value={formatRate(statMean(snap, METRIC_NAMES.CHAT_CHARS_PER_SEC), 'chars/s')} />
      <StatRow label="Cloud speed (tok/s)" value={formatRate(statMean(snap, METRIC_NAMES.CLOUD_TOKENS_PER_SEC), 'tok/s')} />
      <StatRow label="Local model load" value={formatDurationMs(statMean(snap, METRIC_NAMES.LOCAL_MODEL_LOAD_MS))} />
      <StatRow label="Local speed (tok/s)" value={formatRate(statMean(snap, METRIC_NAMES.LOCAL_TOKENS_PER_SEC), 'tok/s')} />
      {isDetailed ? (
        <>
          <StatRow label="Median (p50)" value={formatDurationMs(ttftP50)} />
          <StatRow label="Turn settle p95" value={formatDurationMs(settleP95)} />
          <StatRow label="Cloud TTFT (mean)" value={formatDurationMs(statMean(snap, METRIC_NAMES.CLOUD_TTFT_MS))} />
          <StatRow label="Local TTFT (mean)" value={formatDurationMs(statMean(snap, METRIC_NAMES.LOCAL_TTFT_MS))} />
          <StatRow label="Local iterations (mean)" value={formatCount(statMean(snap, METRIC_NAMES.LOCAL_ITERATIONS))} />
          <StatRow label="Empty responses" value={formatCount(counterVal(snap, METRIC_NAMES.CHAT_TURN_EMPTY_RESPONSE))} />
        </>
      ) : null}
      <StatRow label="Chat retries" value={formatCount(counterVal(snap, METRIC_NAMES.CHAT_RETRY_COUNT))} isLast />
    </Card>
  );
}

export function UiSmoothnessCard({
  snap,
  heapValue,
  detailLevel = 'basic',
}: {
  snap: MetricsSnapshot;
  heapValue: string;
  detailLevel?: 'basic' | 'detailed';
}) {
  const { colors, sizes } = useAurora();
  const microSize = Math.max(10, sizes.sub - 1);
  const fpsMean = snap.stats[METRIC_NAMES.UI_FPS]?.mean ?? null;
  const isDetailed = detailLevel === 'detailed';
  return (
    <Card>
      <Label>UI Smoothness</Label>
      <Text style={{ color: colors.textMuted, fontSize: microSize }}>
        Estimated from frame cadence during active UI tracking.
      </Text>
      <StatRow label="Estimated FPS (mean)" value={formatFps(fpsMean)} />
      <StatRow label="Dropped frames" value={formatCount(snap.counters[METRIC_NAMES.FRAMES_DROPPED] ?? null)} />
      <StatRow label="Long frame tasks" value={formatCount(snap.counters[METRIC_NAMES.TASKS_LONG_COUNT] ?? null)} />
      <StatRow
        label="Longest frame task"
        value={formatDurationMs(snap.stats[METRIC_NAMES.TASKS_LONG_MAX_MS]?.max ?? null)}
      />
      <StatRow
        label="Markdown parse mean"
        value={formatDurationMs(snap.stats[METRIC_NAMES.UI_MARKDOWN_PARSE_MS]?.mean ?? null)}
      />
      {isDetailed ? (
        <>
          <StatRow
            label="First frame startup"
            value={formatDurationMs(snap.stats[METRIC_NAMES.APP_FIRST_FRAME_MS]?.mean ?? null)}
          />
          <StatRow
            label="Ready to input startup"
            value={formatDurationMs(snap.stats[METRIC_NAMES.APP_READY_TO_INPUT_MS]?.mean ?? null)}
          />
        </>
      ) : null}
      <StatRow label="JS heap memory" value={heapValue} isLast />
    </Card>
  );
}

export function NetworkAndSyncCard({
  snap,
  lastHealthProbe,
  pendingQueueCount,
  networkSummary,
  detailLevel = 'basic',
}: {
  snap: MetricsSnapshot;
  lastHealthProbe: LastHealthProbe | null;
  pendingQueueCount: number;
  networkSummary: DailySummary;
  detailLevel?: 'basic' | 'detailed';
}) {
  const isDetailed = detailLevel === 'detailed';
  const probeText = lastHealthProbe
    ? `${lastHealthProbe.ok ? 'Reachable' : 'Unreachable'} (${formatDurationMs(lastHealthProbe.latencyMs)})`
    : 'Not measured yet';

  return (
    <Card>
      <Label>Network and Sync</Label>
      <StatRow label="Last health probe" value={probeText} />
      <StatRow
        label="Health probe mean RTT"
        value={formatDurationMs(snap.stats[METRIC_NAMES.HEALTH_PROBE_RTT_MS]?.mean ?? null)}
      />
      <StatRow label="Total API requests" value={formatCount(networkSummary.totalRequests)} />
      <StatRow label="Total API errors" value={formatCount(networkSummary.totalErrors)} />
      <StatRow label="Pending sync queue" value={String(pendingQueueCount)} />
      <StatRow
        label="Sync push mean"
        value={formatDurationMs(snap.stats[METRIC_NAMES.SYNC_PUSH_DURATION_MS]?.mean ?? null)}
        isLast={!isDetailed}
      />
      {isDetailed ? (
        <>
          <StatRow
            label="Sync pull mean"
            value={formatDurationMs(snap.stats[METRIC_NAMES.SYNC_PULL_DURATION_MS]?.mean ?? null)}
          />
          {NETWORK_ENDPOINTS.map((ep, idx) => {
            const epStats = networkSummary.endpoints[ep];
            return (
              <StatRow
                key={ep}
                label={`Endpoint ${ep}`}
                value={`${epStats?.count ?? 0} req / ${epStats?.errors ?? 0} err`}
                isLast={idx === NETWORK_ENDPOINTS.length - 1}
              />
            );
          })}
        </>
      ) : null}
    </Card>
  );
}

export function StorageStatsCard({
  snap,
  measuringDb,
  onMeasureDbSize,
  detailLevel = 'basic',
}: {
  snap: MetricsSnapshot;
  measuringDb: boolean;
  onMeasureDbSize: () => void;
  detailLevel?: 'basic' | 'detailed';
}) {
  const { colors, sizes } = useAurora();
  const microSize = Math.max(10, sizes.sub - 1);
  const isDetailed = detailLevel === 'detailed';
  return (
    <Card>
      <Label>SQLite Storage</Label>
      <Text style={{ color: colors.textMuted, fontSize: microSize }}>
        History target: max 1 query under 100 ms.
      </Text>
      <StatRow label="Read queries" value={formatCount(snap.counters[METRIC_NAMES.STORAGE_QUERY_COUNT] ?? null)} />
      <StatRow
        label="Read duration (mean)"
        value={formatDurationMs(snap.stats[METRIC_NAMES.STORAGE_QUERY_DURATION]?.mean ?? null)}
      />
      <StatRow label="Write operations" value={formatCount(snap.counters[METRIC_NAMES.STORAGE_WRITE_COUNT] ?? null)} />
      <StatRow
        label="Write duration (mean)"
        value={formatDurationMs(snap.stats[METRIC_NAMES.STORAGE_WRITE_DURATION]?.mean ?? null)}
      />
      {isDetailed ? (
        <>
          <StatRow
            label="DB hydration mean"
            value={formatDurationMs(snap.stats[METRIC_NAMES.APP_HYDRATE_DB_MS]?.mean ?? null)}
          />
          <StatRow
            label="Rows pruned"
            value={formatCount(snap.counters[METRIC_NAMES.STORAGE_PRUNE_COUNT] ?? null)}
          />
        </>
      ) : null}
      <StatRow
        label="Database file size"
        value={formatMib(snap.stats[METRIC_NAMES.STORAGE_DB_SIZE_MIB]?.max ?? null)}
        isLast
      />
      <SecondaryButton
        label={measuringDb ? 'Measuring database...' : 'Measure database size'}
        disabled={measuringDb}
        onPress={onMeasureDbSize}
      />
    </Card>
  );
}

export function TasksAndMediaCard({ snap }: { snap: MetricsSnapshot }) {
  return (
    <Card>
      <Label>Tasks and Media</Label>
      <StatRow label="Background task runs" value={formatCount(snap.counters[METRIC_NAMES.TASK_RUN_COUNT] ?? null)} />
      <StatRow
        label="Task run mean duration"
        value={formatDurationMs(snap.stats[METRIC_NAMES.TASK_RUN_DURATION_MS]?.mean ?? null)}
      />
      <StatRow
        label="Voice transcribe mean"
        value={formatDurationMs(snap.stats[METRIC_NAMES.VOICE_TRANSCRIBE_MS]?.mean ?? null)}
      />
      <StatRow
        label="Attachment compress"
        value={formatDurationMs(snap.stats[METRIC_NAMES.ATTACH_COMPRESS_MS]?.mean ?? null)}
      />
      <StatRow
        label="Image generate mean"
        value={formatDurationMs(snap.stats[METRIC_NAMES.IMG_GENERATE_MS]?.mean ?? null)}
      />
      <StatRow
        label="Browser page load mean"
        value={formatDurationMs(snap.stats[METRIC_NAMES.BROWSER_PAGE_LOAD_MS]?.mean ?? null)}
        isLast
      />
    </Card>
  );
}

function TurnMetricRow({
  turn,
  isLast,
  detailLevel,
}: {
  turn: ChatTurnMetrics;
  isLast: boolean;
  detailLevel: 'basic' | 'detailed';
}) {
  const { colors, sizes } = useAurora();
  const microSize = Math.max(10, sizes.sub - 1);
  const rateText =
    turn.tokensPerSec !== null
      ? formatRate(turn.tokensPerSec, 'tok/s')
      : formatRate(turn.charsPerSec, 'chars/s');
  const provenance = turn.isSimulated ? `${turn.engine} (Simulated)` : turn.engine;
  const detailParts: string[] = [];
  if (detailLevel === 'detailed') {
    if (turn.tokensGenerated !== null) {
      detailParts.push(`${turn.promptTokens ?? 0} in / ${turn.tokensGenerated} out tok`);
    } else {
      detailParts.push(`${turn.charsGenerated} chars`);
    }
    if (turn.toolCount !== null && turn.toolCount > 0) {
      detailParts.push(`${turn.toolCount} tools`);
    }
    if (turn.maxIdleGapMs !== null) {
      detailParts.push(`gap ${formatDurationMs(turn.maxIdleGapMs)}`);
    }
  }

  return (
    <View
      style={[
        styles.turnRow,
        {
          borderBottomColor: colors.border,
          borderBottomWidth: isLast ? 0 : 1,
        },
      ]}
    >
      <View style={styles.turnMeta}>
        <Text style={[styles.turnTitle, { color: colors.text, fontSize: sizes.sub }]} numberOfLines={1}>
          {turn.model || provenance}
        </Text>
        <Text style={[styles.turnSub, { color: colors.textMuted, fontSize: microSize }]} numberOfLines={1}>
          {`${provenance} | ${turn.outcome}`}
        </Text>
        {detailParts.length > 0 ? (
          <Text style={[styles.turnSub, { color: colors.textMuted, fontSize: microSize }]} numberOfLines={1}>
            {detailParts.join(' | ')}
          </Text>
        ) : null}
      </View>
      <View style={styles.turnMetrics}>
        <Text style={[styles.turnVal, { color: colors.text, fontSize: sizes.sub }]}>
          {formatDurationMs(turn.ttftMs)}
        </Text>
        <Text style={[styles.turnSub, { color: colors.textMuted, fontSize: microSize }]}>
          {`${formatDurationMs(turn.totalMs)} | ${rateText}`}
        </Text>
      </View>
    </View>
  );
}

export function RecentResponsesCard({
  recentTurns,
  detailLevel = 'basic',
}: {
  recentTurns: readonly ChatTurnMetrics[];
  detailLevel?: 'basic' | 'detailed';
}) {
  const { colors, sizes } = useAurora();
  return (
    <Card>
      <Label>Recent Responses</Label>
      {recentTurns.length === 0 ? (
        <Text style={{ color: colors.textMuted, fontSize: sizes.sub }}>
          No responses recorded yet. Send a message to start tracking.
        </Text>
      ) : (
        <>
          <Text style={{ color: colors.textMuted, fontSize: sizes.sub }}>
            {`Keeping the newest ${TURN_METRICS_DB_RETENTION} responses.`}
          </Text>
          {recentTurns.map((turn, idx) => (
            <TurnMetricRow
              key={turn.messageId}
              turn={turn}
              isLast={idx === recentTurns.length - 1}
              detailLevel={detailLevel}
            />
          ))}
        </>
      )}
    </Card>
  );
}

export function ActionsCard({
  probing,
  copyFeedback,
  onRunHealthCheck,
  onCopyReport,
  onClearMetrics,
}: {
  probing: boolean;
  copyFeedback?: CopyFeedback | null;
  onRunHealthCheck: () => void;
  onCopyReport: () => void;
  onClearMetrics: () => void;
}) {
  const { colors, sizes, theme } = useAurora();
  const microSize = Math.max(10, sizes.sub - 1);
  const tones = getStatusTones(isDarkTheme(theme));
  const feedbackTone = copyFeedback?.kind === 'error' ? tones.danger : tones.success;

  return (
    <Card>
      <Label>Actions</Label>
      <PrimaryButton
        label={probing ? 'Checking server...' : 'Run live health check'}
        loading={probing}
        onPress={onRunHealthCheck}
      />
      <SecondaryButton label="Copy diagnostics report" onPress={onCopyReport} />
      {copyFeedback ? (
        <View style={[styles.feedbackBox, { backgroundColor: feedbackTone.bg }]}>
          <Text style={[styles.feedbackText, { color: feedbackTone.fg, fontSize: sizes.sub }]}>
            {copyFeedback.message}
          </Text>
        </View>
      ) : null}
      <DangerButton label="Clear metrics history" onPress={onClearMetrics} />
      <Text style={{ color: colors.textMuted, fontSize: microSize, lineHeight: 17 }}>
        Metrics stay on your device unless you copy a report. Keys and tokens are automatically redacted.
      </Text>
    </Card>
  );
}

const styles = StyleSheet.create({
  heroHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  badge: {
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  badgeText: {
    fontWeight: '700',
  },
  violationLine: {
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  turnRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 8,
    gap: 10,
  },
  turnMeta: {
    flex: 1,
    gap: 2,
  },
  turnTitle: {
    fontWeight: '700',
  },
  turnSub: {
    fontVariant: ['tabular-nums'],
  },
  turnMetrics: {
    alignItems: 'flex-end',
    gap: 2,
  },
  turnVal: {
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  feedbackBox: {
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  feedbackText: {
    fontWeight: '600',
  },
});
