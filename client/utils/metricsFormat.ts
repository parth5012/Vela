import type { MetricsSnapshot } from './metrics';
import {
  getMetricDefinition,
  METRIC_NAMES,
  redactSecrets,
  type MetricKey,
} from './metricsCatalog';
import {
  checkAllJourneyBudgets,
  type JourneyBudgetResult,
} from './metricsBudgets';
import type { ChatTurnMetrics } from './chatTurnMetrics';
import { getNetworkSummary, type DailySummary } from './networkMetrics';

export type MetricGrade = 'Fast' | 'Typical' | 'Slow' | 'No data';

export interface MetricsReportHealth {
  ok: boolean;
  latencyMs: number | null;
  status?: number;
  error?: string;
  checkedAt?: number;
}

export interface MetricsReportInput {
  title?: string;
  generatedAt?: string;
  snapshot?: MetricsSnapshot;
  turns?: ChatTurnMetrics[];
  health?: MetricsReportHealth | null;
  network?: DailySummary;
  budgets?: Record<string, JourneyBudgetResult>;
  environment?: Record<string, string | number | boolean | null | undefined>;
}

const SECRET_KEY_PATTERN = /(api[-_]?key|token|secret|password|auth|credential)/i;

function isFiniteNumber(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function formatDurationMs(ms: number | null | undefined): string {
  if (!isFiniteNumber(ms)) return 'Not recorded';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

export function formatRate(
  val: number | null | undefined,
  unit: 'tok/s' | 'chars/s'
): string {
  if (!isFiniteNumber(val)) return 'Not recorded';
  return `${Math.round(val)} ${unit}`;
}

export function formatFps(fps: number | null | undefined): string {
  if (!isFiniteNumber(fps)) return 'Not recorded';
  return `${Math.round(fps)} fps`;
}

export function formatMib(mib: number | null | undefined): string {
  if (!isFiniteNumber(mib)) return 'Not recorded';
  return `${mib.toFixed(1)} MiB`;
}

export function formatCount(n: number | null | undefined): string {
  if (!isFiniteNumber(n)) return 'Not recorded';
  return `${Math.round(n)}`;
}

export function gradeMetric(
  name: MetricKey | (string & {}),
  value: number | null | undefined
): MetricGrade {
  if (!isFiniteNumber(value)) return 'No data';
  const def = getMetricDefinition(name);
  if (!def || def.target === null) return 'No data';

  if (def.lowerIsBetter) {
    if (value <= def.target) return 'Fast';
    if (def.warnAbove !== null && value <= def.warnAbove) return 'Typical';
    return 'Slow';
  }

  if (value >= def.target) return 'Fast';
  if (def.warnBelow !== undefined && def.warnBelow !== null && value >= def.warnBelow) {
    return 'Typical';
  }
  return 'Slow';
}

function statMean(snap: MetricsSnapshot | undefined, key: string): number | null {
  return snap?.stats[key]?.mean ?? null;
}

function statMax(snap: MetricsSnapshot | undefined, key: string): number | null {
  return snap?.stats[key]?.max ?? null;
}

function counterVal(snap: MetricsSnapshot | undefined, key: string): number | null {
  if (!snap || snap.counters[key] === undefined) return null;
  return snap.counters[key];
}

function formatDurationLine(
  label: string,
  metric: MetricKey,
  value: number | null
): string {
  const formatted = formatDurationMs(value);
  const grade = gradeMetric(metric, value);
  return grade === 'No data'
    ? `- ${label}: ${formatted}`
    : `- ${label}: ${formatted} (${grade})`;
}

function formatEnvironmentSection(
  env: Record<string, string | number | boolean | null | undefined> | undefined
): string[] {
  if (!env) return [];
  const entries = Object.entries(env).filter(([key]) => !SECRET_KEY_PATTERN.test(key));
  if (entries.length === 0) return [];
  const lines = ['## Environment'];
  for (const [key, val] of entries) {
    const safeVal = val === null || val === undefined ? 'Not recorded' : redactSecrets(String(val));
    lines.push(`- ${redactSecrets(key)}: ${safeVal}`);
  }
  return lines;
}

function formatHealthSection(
  health: MetricsReportHealth | null | undefined,
  snap: MetricsSnapshot | undefined
): string[] {
  const lines = ['## Health and Connectivity'];
  if (health) {
    lines.push(`- Status: ${health.ok ? 'Reachable' : 'Unreachable'}`);
    lines.push(
      formatDurationLine('Probe RTT', METRIC_NAMES.HEALTH_PROBE_RTT_MS, health.latencyMs)
    );
    if (health.status !== undefined) {
      lines.push(`- HTTP status: ${health.status}`);
    }
    if (health.error) {
      lines.push(`- Error: ${redactSecrets(health.error)}`);
    }
    return lines;
  }

  const probeMean = statMean(snap, METRIC_NAMES.HEALTH_PROBE_RTT_MS);
  const probeCount = counterVal(snap, METRIC_NAMES.HEALTH_PROBE_COUNT);
  const coldStarts = counterVal(snap, METRIC_NAMES.HEALTH_PROBE_COLD_START_COUNT);
  if (probeMean === null && probeCount === null) {
    lines.push('- Status: Not recorded');
    return lines;
  }
  lines.push(formatDurationLine('Probe RTT (mean)', METRIC_NAMES.HEALTH_PROBE_RTT_MS, probeMean));
  lines.push(`- Probe count: ${formatCount(probeCount)}`);
  lines.push(`- Cold starts (>5 s): ${formatCount(coldStarts)}`);
  return lines;
}

function formatAiSection(
  snap: MetricsSnapshot | undefined,
  turns: ChatTurnMetrics[] | undefined
): string[] {
  const lines = [
    '## Chat and AI Performance',
    formatDurationLine('Tap to bubble', METRIC_NAMES.CHAT_SEND_TAP_TO_BUBBLE_MS, statMean(snap, METRIC_NAMES.CHAT_SEND_TAP_TO_BUBBLE_MS)),
    formatDurationLine('Tap to first token', METRIC_NAMES.CHAT_SEND_TAP_TO_FIRST_TOKEN_MS, statMean(snap, METRIC_NAMES.CHAT_SEND_TAP_TO_FIRST_TOKEN_MS)),
    formatDurationLine('Turn settle time', METRIC_NAMES.CHAT_TURN_SETTLE_MS, statMean(snap, METRIC_NAMES.CHAT_TURN_SETTLE_MS)),
    formatDurationLine('Cloud TTFT', METRIC_NAMES.CLOUD_TTFT_MS, statMean(snap, METRIC_NAMES.CLOUD_TTFT_MS)),
    formatDurationLine('Local TTFT', METRIC_NAMES.LOCAL_TTFT_MS, statMean(snap, METRIC_NAMES.LOCAL_TTFT_MS)),
    formatDurationLine('Local model load', METRIC_NAMES.LOCAL_MODEL_LOAD_MS, statMean(snap, METRIC_NAMES.LOCAL_MODEL_LOAD_MS)),
    `- Chat throughput: ${formatRate(statMean(snap, METRIC_NAMES.CHAT_CHARS_PER_SEC), 'chars/s')}`,
  ];
  if (turns && turns.length > 0) {
    lines.push(`- Recorded turns: ${turns.length}`);
    for (const t of turns.slice(0, 5)) {
      const ttft = formatDurationMs(t.ttftMs);
      const total = formatDurationMs(t.totalMs);
      const simNote = t.isSimulated ? ', simulated' : '';
      const errNote = t.errorClass ? `, error: ${redactSecrets(t.errorClass)}` : '';
      lines.push(`  - ${t.engine} (${t.outcome}${simNote}): TTFT ${ttft}, total ${total}${errNote}`);
    }
  }
  return lines;
}

function formatUiSection(snap: MetricsSnapshot | undefined): string[] {
  const fps = statMean(snap, METRIC_NAMES.UI_FPS);
  const fpsGrade = gradeMetric(METRIC_NAMES.UI_FPS, fps);
  const fpsText = fpsGrade === 'No data' ? formatFps(fps) : `${formatFps(fps)} (${fpsGrade})`;
  return [
    '## UI and Frame Health',
    `- Frame rate: ${fpsText}`,
    `- Dropped frames: ${formatCount(counterVal(snap, METRIC_NAMES.FRAMES_DROPPED))}`,
    `- Long tasks (>50 ms): ${formatCount(counterVal(snap, METRIC_NAMES.TASKS_LONG_COUNT))}`,
    formatDurationLine('Max long task', METRIC_NAMES.TASKS_LONG_MAX_MS, statMax(snap, METRIC_NAMES.TASKS_LONG_MAX_MS)),
    formatDurationLine('Markdown parse (mean)', METRIC_NAMES.UI_MARKDOWN_PARSE_MS, statMean(snap, METRIC_NAMES.UI_MARKDOWN_PARSE_MS)),
  ];
}

function formatStorageSection(snap: MetricsSnapshot | undefined): string[] {
  return [
    '## Storage and Sync',
    `- SQLite queries: ${formatCount(counterVal(snap, METRIC_NAMES.STORAGE_QUERY_COUNT))}`,
    formatDurationLine('SQLite query max', METRIC_NAMES.STORAGE_QUERY_DURATION, statMax(snap, METRIC_NAMES.STORAGE_QUERY_DURATION)),
    `- SQLite writes: ${formatCount(counterVal(snap, METRIC_NAMES.STORAGE_WRITE_COUNT))}`,
    formatDurationLine('SQLite write max', METRIC_NAMES.STORAGE_WRITE_DURATION, statMax(snap, METRIC_NAMES.STORAGE_WRITE_DURATION)),
    `- Database size: ${formatMib(statMax(snap, METRIC_NAMES.STORAGE_DB_SIZE_MIB))}`,
    `- Sync queue depth: ${formatCount(statMax(snap, METRIC_NAMES.SYNC_QUEUE_DEPTH))}`,
    formatDurationLine('Sync push', METRIC_NAMES.SYNC_PUSH_DURATION_MS, statMean(snap, METRIC_NAMES.SYNC_PUSH_DURATION_MS)),
    formatDurationLine('Sync pull', METRIC_NAMES.SYNC_PULL_DURATION_MS, statMean(snap, METRIC_NAMES.SYNC_PULL_DURATION_MS)),
  ];
}

function formatNetworkSection(
  network: DailySummary | undefined,
  snap: MetricsSnapshot | undefined
): string[] {
  const lines = ['## Network'];
  const summary = network ?? (snap ? getNetworkSummary(snap) : undefined);
  if (!summary || summary.totalRequests === 0) {
    lines.push('- Requests: Not recorded');
    return lines;
  }
  lines.push(`- Total requests: ${formatCount(summary.totalRequests)}`);
  lines.push(`- Total errors: ${formatCount(summary.totalErrors)}`);
  for (const [ep, counts] of Object.entries(summary.endpoints)) {
    if (counts.count > 0 || counts.errors > 0) {
      lines.push(`  - ${redactSecrets(ep)}: ${counts.count} requests, ${counts.errors} errors`);
    }
  }
  return lines;
}

function formatBudgetsSection(
  budgets: Record<string, JourneyBudgetResult> | undefined,
  snap: MetricsSnapshot | undefined
): string[] {
  const resolved = budgets ?? (snap ? checkAllJourneyBudgets(snap) : undefined);
  if (!resolved) return [];
  const entries = Object.values(resolved);
  if (entries.length === 0) return [];
  const lines = ['## Journey Budgets'];
  for (const res of entries) {
    if (res.evaluated === 0) {
      lines.push(`- ${res.journey}: No data`);
    } else if (res.pass) {
      lines.push(`- ${res.journey}: Pass`);
    } else {
      const reasons = res.violations.map((v) => redactSecrets(v.message)).join('; ');
      lines.push(`- ${res.journey}: Fail (${reasons})`);
    }
  }
  return lines;
}

export function formatMetricsReportMarkdown(reportInput: MetricsReportInput = {}): string {
  const title = redactSecrets(reportInput.title ?? 'Vela Performance Report');
  const generatedAt = reportInput.generatedAt ? redactSecrets(reportInput.generatedAt) : 'Not recorded';

  const sections: string[][] = [
    [`# ${title}`, `Generated: ${generatedAt}`],
    formatEnvironmentSection(reportInput.environment),
    formatHealthSection(reportInput.health, reportInput.snapshot),
    formatAiSection(reportInput.snapshot, reportInput.turns),
    formatUiSection(reportInput.snapshot),
    formatStorageSection(reportInput.snapshot),
    formatNetworkSection(reportInput.network, reportInput.snapshot),
    formatBudgetsSection(reportInput.budgets, reportInput.snapshot),
  ];

  const markdown = sections
    .filter((s) => s.length > 0)
    .map((s) => s.join('\n'))
    .join('\n\n');

  return redactSecrets(markdown).replace(/[\u2013\u2014]/g, '-');
}
