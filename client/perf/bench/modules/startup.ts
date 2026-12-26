/**
 * Startup and hydration benchmark: config-store rehydration from a persisted
 * JSON payload, metrics buffer load/snapshot/serialize, and reading recent
 * turn metrics from the in-memory store. Deterministic in-process work only.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useConfigStore } from '../../../store/useConfigStore';
import {
  getMessageMetrics,
  getRecentTurnMetrics,
  seedTurnMetrics,
} from '../../../store/useTurnMetricsStore';
import type { ChatTurnMetrics } from '../../../utils/chatTurnMetrics';
import {
  METRICS_STORAGE_KEY,
  load as loadMetrics,
  reset as resetMetrics,
  snapshot as snapshotMetrics,
  toJSON as metricsToJSON,
  type MetricSample,
} from '../../../utils/metrics';
import { METRIC_NAMES } from '../../../utils/metricsCatalog';
import { DEFAULT_ITERATIONS, summarize, type BenchModule, type BenchResult } from '../types';

const MODULE_ID = 'startup';
const GROUP = 'startup';
const WARMUP_ITERATIONS = 1;
const METRICS_SAMPLE_COUNT = 1000;
const RECENT_TURN_COUNT = 100;

type MetricKey =
  | 'config-store-rehydrate'
  | 'metrics-load'
  | 'metrics-snapshot'
  | 'metrics-to-json'
  | 'turn-metrics-read';

const METRIC_KEYS: readonly MetricKey[] = [
  'config-store-rehydrate',
  'metrics-load',
  'metrics-snapshot',
  'metrics-to-json',
  'turn-metrics-read',
];

// Prefer sub-millisecond clocks: process.hrtime in Node/Jest, performance.now in
// React Native, Date.now only as a last resort.
const hrtimeNow: (() => bigint) | undefined =
  typeof process !== 'undefined' && typeof process.hrtime?.bigint === 'function'
    ? () => process.hrtime.bigint()
    : undefined;

const clock: () => number = hrtimeNow
  ? () => Number(hrtimeNow()) / 1e6
  : typeof globalThis.performance?.now === 'function'
    ? () => globalThis.performance.now()
    : () => Date.now();

// Same storage key/version the persisted config store uses, so the seeded
// payload is byte-compatible with a real rehydration.
const persistOptions = useConfigStore.persist.getOptions();
const CONFIG_STORAGE_KEY = persistOptions.name ?? 'vela-config-storage';
const CONFIG_STORAGE_VERSION = persistOptions.version ?? 0;
const CONFIG_PERSISTED_STATE: unknown =
  persistOptions.partialize?.(useConfigStore.getState()) ?? {};
const CONFIG_PAYLOAD = JSON.stringify({
  state: CONFIG_PERSISTED_STATE,
  version: CONFIG_STORAGE_VERSION,
});

const METRIC_NAME_POOL: readonly string[] = [
  METRIC_NAMES.APP_COLD_START_MS,
  METRIC_NAMES.APP_FIRST_FRAME_MS,
  METRIC_NAMES.APP_HYDRATE_STORE_MS,
  METRIC_NAMES.CHAT_TURN_SETTLE_MS,
  METRIC_NAMES.SSE_TTFC,
  METRIC_NAMES.UI_MARKDOWN_PARSE_MS,
  METRIC_NAMES.STORAGE_QUERY_DURATION,
  METRIC_NAMES.HEALTH_PROBE_RTT_MS,
];

function makeMetricSample(index: number): MetricSample {
  const kind = index % 20 === 0 ? 'counter' : index % 5 === 0 ? 'timer' : 'histogram';
  return {
    name: METRIC_NAME_POOL[index % METRIC_NAME_POOL.length],
    kind,
    value: ((index * 37) % 900) / 4 + 0.25,
    seq: index + 1,
  };
}

const METRICS_PAYLOAD = JSON.stringify({
  samples: Array.from({ length: METRICS_SAMPLE_COUNT }, (_, index) => makeMetricSample(index)),
  counters: {
    [METRIC_NAMES.APP_SESSION_COUNT]: 12,
    [METRIC_NAMES.NET_HEALTH_COUNT]: 40,
  },
});

function makeTurnMetrics(index: number): ChatTurnMetrics {
  const settledAt = 1_760_000_000_000 + index * 1_000;
  const totalMs = 400 + (index % 7) * 25;
  return {
    messageId: `bench-message-${index}`,
    threadId: `bench-thread-${index % 5}`,
    engine: 'server',
    provider: 'bench-provider',
    model: 'bench-model',
    tapAt: settledAt - 500,
    requestAt: settledAt - 480,
    firstTokenAt: settledAt - 320,
    settledAt,
    ttftMs: 160,
    engineTtftMs: 155,
    modelLoadMs: null,
    totalMs,
    generationMs: totalMs - 180,
    charsGenerated: 420,
    tokensGenerated: 96,
    promptTokens: 64,
    tokensPerSec: 240,
    charsPerSec: 1050,
    maxIdleGapMs: 35,
    toolCount: 0,
    toolDurationMs: null,
    retries: 0,
    outcome: 'completed',
    errorClass: null,
    isSimulated: false,
    createdAt: settledAt,
  };
}

function createSampleBuckets(): Record<MetricKey, number[]> {
  return {
    'config-store-rehydrate': [],
    'metrics-load': [],
    'metrics-snapshot': [],
    'metrics-to-json': [],
    'turn-metrics-read': [],
  };
}

function drainPendingTasks(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(() => resolve());
  });
}

async function runIteration(samples: Record<MetricKey, number[]>): Promise<void> {
  await AsyncStorage.setItem(CONFIG_STORAGE_KEY, CONFIG_PAYLOAD);

  let startedAt = clock();
  await useConfigStore.persist.rehydrate();
  samples['config-store-rehydrate'].push(clock() - startedAt);
  // Let the rehydration side effects (persist write-back) settle before the
  // next measurement so they cannot leak into another metric's timing.
  await drainPendingTasks();

  resetMetrics();
  await AsyncStorage.setItem(METRICS_STORAGE_KEY, METRICS_PAYLOAD);

  startedAt = clock();
  await loadMetrics();
  samples['metrics-load'].push(clock() - startedAt);

  startedAt = clock();
  const snapshot = snapshotMetrics();
  samples['metrics-snapshot'].push(clock() - startedAt);

  startedAt = clock();
  const serialized = metricsToJSON();
  samples['metrics-to-json'].push(clock() - startedAt);

  startedAt = clock();
  const recent = getRecentTurnMetrics();
  let resolvedTurns = 0;
  for (const entry of recent) {
    if (getMessageMetrics(entry.messageId)) {
      resolvedTurns += 1;
    }
  }
  samples['turn-metrics-read'].push(clock() - startedAt);

  if (snapshot.samples.length === 0 || serialized.length === 0) {
    throw new Error('startup bench work produced no output');
  }
  if (resolvedTurns !== recent.length) {
    throw new Error(`startup bench lost ${recent.length - resolvedTurns} recent turn metrics`);
  }
}

const METRIC_META: Record<MetricKey, Record<string, string | number>> = {
  'config-store-rehydrate': { storage: 'async-storage', version: CONFIG_STORAGE_VERSION },
  'metrics-load': { samples: METRICS_SAMPLE_COUNT },
  'metrics-snapshot': { samples: METRICS_SAMPLE_COUNT },
  'metrics-to-json': { samples: METRICS_SAMPLE_COUNT },
  'turn-metrics-read': { turns: RECENT_TURN_COUNT },
};

export async function run(iterations: number = DEFAULT_ITERATIONS): Promise<BenchResult[]> {
  const total = Number.isFinite(iterations)
    ? Math.max(1, Math.floor(iterations))
    : DEFAULT_ITERATIONS;

  seedTurnMetrics(Array.from({ length: RECENT_TURN_COUNT }, (_, index) => makeTurnMetrics(index)));

  await drainPendingTasks();
  for (let warmup = 0; warmup < WARMUP_ITERATIONS; warmup += 1) {
    await runIteration(createSampleBuckets());
  }

  const samples = createSampleBuckets();
  for (let index = 0; index < total; index += 1) {
    await runIteration(samples);
  }

  return METRIC_KEYS.map((key) =>
    summarize(MODULE_ID, GROUP, key, 'ms', samples[key], {
      ...METRIC_META[key],
      iterations: total,
    })
  );
}

export const startupBench: BenchModule = {
  id: MODULE_ID,
  group: GROUP,
  run,
};

export default startupBench;
