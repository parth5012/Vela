import type { MetricsSnapshot } from './metrics';
import { checkFrameBudget } from './frameMetrics';
import { checkStorageBudget } from './storageMetrics';
import {
  DEFAULT_MAX_DROPPED_FRAMES,
  DEFAULT_MAX_LONG_TASK_MS,
  HEALTH_MAX_PROBE_RTT_MS,
  HISTORY_MAX_DURATION_MS,
  HISTORY_MAX_QUERIES,
  METRIC_NAMES,
  MIN_ACCEPTABLE_FPS,
  SEND_MAX_TAP_TO_BUBBLE_MS,
  SEND_MAX_TAP_TO_FIRST_TOKEN_MS,
  STARTUP_MAX_COLD_START_MS,
  STARTUP_MAX_FIRST_FRAME_MS,
  STARTUP_MAX_HYDRATE_DB_MS,
  STARTUP_MAX_HYDRATE_STORE_MS,
  SYNC_MAX_PULL_DURATION_MS,
  SYNC_MAX_PUSH_DURATION_MS,
  SYNC_MAX_QUEUE_AGE_MS,
  SYNC_MAX_QUEUE_DEPTH,
  THREAD_LIST_MAX_QUERIES,
} from './metricsCatalog';

export type JourneyBudgetName =
  | 'startup'
  | 'send'
  | 'frames'
  | 'storageHistory'
  | 'storageThreadList'
  | 'health'
  | 'sync';

const MAX_BUDGET_VIOLATIONS = 32;

export interface JourneyBudgetViolation {
  metric: string;
  actual: number;
  budget: number;
  comparator: 'max' | 'min';
  message: string;
}

export interface JourneyBudgetResult {
  journey: JourneyBudgetName;
  pass: boolean;
  evaluated: number;
  violations: JourneyBudgetViolation[];
}

interface StatBudgetRule {
  metric: string;
  budget: number;
  comparator: 'max' | 'min';
  source: 'statMax' | 'statMean' | 'counter' | 'statOrCounter';
}

function resolveActualValue(snap: MetricsSnapshot, rule: StatBudgetRule): number | null {
  if (rule.source === 'counter') {
    return snap.counters[rule.metric] ?? null;
  }
  if (rule.source === 'statMean') {
    return snap.stats[rule.metric]?.mean ?? null;
  }
  if (rule.source === 'statOrCounter') {
    return snap.stats[rule.metric]?.max ?? snap.counters[rule.metric] ?? null;
  }
  return snap.stats[rule.metric]?.max ?? null;
}

function formatBudgetValue(value: number): string {
  if (Number.isInteger(value)) return String(value);
  return value >= 100 ? String(Math.round(value)) : value.toFixed(1);
}

function evaluateRules(
  journey: JourneyBudgetName,
  snap: MetricsSnapshot,
  rules: readonly StatBudgetRule[],
  overrides?: Record<string, number>
): JourneyBudgetResult {
  const violations: JourneyBudgetViolation[] = [];
  let evaluated = 0;

  for (const rule of rules) {
    const actual = resolveActualValue(snap, rule);
    if (actual === null) continue;
    evaluated += 1;
    const budget = overrides?.[rule.metric] ?? rule.budget;
    const failed = rule.comparator === 'max' ? actual > budget : actual < budget;
    if (failed) {
      const relation = rule.comparator === 'max' ? 'exceeds max' : 'below min';
      violations.push({
        metric: rule.metric,
        actual,
        budget,
        comparator: rule.comparator,
        message: `${rule.metric} (${formatBudgetValue(actual)}) ${relation} budget ${formatBudgetValue(budget)} for ${journey}`,
      });
    }
  }

  return {
    journey,
    pass: violations.length === 0,
    evaluated,
    violations: violations.slice(0, MAX_BUDGET_VIOLATIONS),
  };
}

function checkFramesJourney(
  snap: MetricsSnapshot,
  overrides?: Record<string, number>
): JourneyBudgetResult {
  const maxDroppedFrames = overrides?.[METRIC_NAMES.FRAMES_DROPPED] ?? DEFAULT_MAX_DROPPED_FRAMES;
  const maxLongTaskMs = overrides?.[METRIC_NAMES.TASKS_LONG_MAX_MS] ?? DEFAULT_MAX_LONG_TASK_MS;
  const frameResult = checkFrameBudget(snap, { maxDroppedFrames, maxLongTaskMs });
  const violations: JourneyBudgetViolation[] = [];
  let evaluated = 0;

  if (snap.counters[METRIC_NAMES.FRAMES_DROPPED] !== undefined && Number.isFinite(maxDroppedFrames)) {
    evaluated += 1;
    if (frameResult.droppedFrames > maxDroppedFrames) {
      violations.push({
        metric: METRIC_NAMES.FRAMES_DROPPED,
        actual: frameResult.droppedFrames,
        budget: maxDroppedFrames,
        comparator: 'max',
        message: `${METRIC_NAMES.FRAMES_DROPPED} (${frameResult.droppedFrames}) exceeds max budget ${maxDroppedFrames} for frames`,
      });
    }
  }

  if (snap.stats[METRIC_NAMES.TASKS_LONG_MAX_MS] !== undefined && Number.isFinite(maxLongTaskMs)) {
    evaluated += 1;
    if (frameResult.longTaskMaxMs > maxLongTaskMs) {
      violations.push({
        metric: METRIC_NAMES.TASKS_LONG_MAX_MS,
        actual: frameResult.longTaskMaxMs,
        budget: maxLongTaskMs,
        comparator: 'max',
        message: `${METRIC_NAMES.TASKS_LONG_MAX_MS} (${formatBudgetValue(frameResult.longTaskMaxMs)}) exceeds max budget ${formatBudgetValue(maxLongTaskMs)} for frames`,
      });
    }
  }

  const fpsStat = snap.stats[METRIC_NAMES.UI_FPS];
  if (fpsStat !== undefined) {
    evaluated += 1;
    const minFps = overrides?.[METRIC_NAMES.UI_FPS] ?? MIN_ACCEPTABLE_FPS;
    if (fpsStat.mean < minFps) {
      violations.push({
        metric: METRIC_NAMES.UI_FPS,
        actual: fpsStat.mean,
        budget: minFps,
        comparator: 'min',
        message: `${METRIC_NAMES.UI_FPS} (${formatBudgetValue(fpsStat.mean)}) below min budget ${formatBudgetValue(minFps)} for frames`,
      });
    }
  }

  return { journey: 'frames', pass: violations.length === 0, evaluated, violations };
}

function checkStorageJourney(
  journey: 'storageHistory' | 'storageThreadList',
  snap: MetricsSnapshot,
  overrides?: Record<string, number>
): JourneyBudgetResult {
  const screen = journey === 'storageHistory' ? 'history' : 'threadList';
  const maxQueries =
    overrides?.[METRIC_NAMES.STORAGE_QUERY_COUNT] ??
    (screen === 'history' ? HISTORY_MAX_QUERIES : THREAD_LIST_MAX_QUERIES);
  const maxDurationMs =
    overrides?.[METRIC_NAMES.STORAGE_QUERY_DURATION] ??
    (screen === 'history' ? HISTORY_MAX_DURATION_MS : Infinity);

  const storageResult = checkStorageBudget(snap, screen, { maxQueries, maxDurationMs });
  const violations: JourneyBudgetViolation[] = [];
  let evaluated = 0;

  if (snap.counters[METRIC_NAMES.STORAGE_QUERY_COUNT] !== undefined && Number.isFinite(maxQueries)) {
    evaluated += 1;
    if (storageResult.queryCount > maxQueries) {
      violations.push({
        metric: METRIC_NAMES.STORAGE_QUERY_COUNT,
        actual: storageResult.queryCount,
        budget: maxQueries,
        comparator: 'max',
        message: `${METRIC_NAMES.STORAGE_QUERY_COUNT} (${storageResult.queryCount}) exceeds max budget ${maxQueries} for ${journey}`,
      });
    }
  }

  if (snap.stats[METRIC_NAMES.STORAGE_QUERY_DURATION] !== undefined && Number.isFinite(maxDurationMs)) {
    evaluated += 1;
    if (storageResult.durationMaxMs > maxDurationMs) {
      violations.push({
        metric: METRIC_NAMES.STORAGE_QUERY_DURATION,
        actual: storageResult.durationMaxMs,
        budget: maxDurationMs,
        comparator: 'max',
        message: `${METRIC_NAMES.STORAGE_QUERY_DURATION} (${formatBudgetValue(storageResult.durationMaxMs)}) exceeds max budget ${formatBudgetValue(maxDurationMs)} for ${journey}`,
      });
    }
  }

  return { journey, pass: violations.length === 0, evaluated, violations };
}

const STARTUP_RULES: readonly StatBudgetRule[] = [
  { metric: METRIC_NAMES.APP_COLD_START_MS, budget: STARTUP_MAX_COLD_START_MS, comparator: 'max', source: 'statMax' },
  { metric: METRIC_NAMES.APP_FIRST_FRAME_MS, budget: STARTUP_MAX_FIRST_FRAME_MS, comparator: 'max', source: 'statMax' },
  { metric: METRIC_NAMES.APP_READY_TO_INPUT_MS, budget: STARTUP_MAX_COLD_START_MS, comparator: 'max', source: 'statMax' },
  { metric: METRIC_NAMES.APP_HYDRATE_DB_MS, budget: STARTUP_MAX_HYDRATE_DB_MS, comparator: 'max', source: 'statMax' },
  { metric: METRIC_NAMES.APP_HYDRATE_STORE_MS, budget: STARTUP_MAX_HYDRATE_STORE_MS, comparator: 'max', source: 'statMax' },
];

const SEND_RULES: readonly StatBudgetRule[] = [
  { metric: METRIC_NAMES.CHAT_SEND_TAP_TO_BUBBLE_MS, budget: SEND_MAX_TAP_TO_BUBBLE_MS, comparator: 'max', source: 'statMax' },
  { metric: METRIC_NAMES.CHAT_SEND_TAP_TO_FIRST_TOKEN_MS, budget: SEND_MAX_TAP_TO_FIRST_TOKEN_MS, comparator: 'max', source: 'statMax' },
  { metric: METRIC_NAMES.CHAT_TURN_EMPTY_RESPONSE, budget: 0, comparator: 'max', source: 'counter' },
  { metric: METRIC_NAMES.CHAT_METRICS_CORRUPT_COUNT, budget: 0, comparator: 'max', source: 'counter' },
];

const HEALTH_RULES: readonly StatBudgetRule[] = [
  { metric: METRIC_NAMES.HEALTH_PROBE_RTT_MS, budget: HEALTH_MAX_PROBE_RTT_MS, comparator: 'max', source: 'statMax' },
  { metric: METRIC_NAMES.HEALTH_PROBE_FAILURES_TIMEOUT, budget: 0, comparator: 'max', source: 'counter' },
  { metric: METRIC_NAMES.HEALTH_PROBE_FAILURES_HTTP_ERROR, budget: 0, comparator: 'max', source: 'counter' },
  { metric: METRIC_NAMES.HEALTH_PROBE_FAILURES_NETWORK_ERROR, budget: 0, comparator: 'max', source: 'counter' },
];

const SYNC_RULES: readonly StatBudgetRule[] = [
  { metric: METRIC_NAMES.SYNC_QUEUE_DEPTH, budget: SYNC_MAX_QUEUE_DEPTH, comparator: 'max', source: 'statOrCounter' },
  { metric: METRIC_NAMES.SYNC_QUEUE_OLDEST_AGE_MS, budget: SYNC_MAX_QUEUE_AGE_MS, comparator: 'max', source: 'statMax' },
  { metric: METRIC_NAMES.SYNC_PUSH_DURATION_MS, budget: SYNC_MAX_PUSH_DURATION_MS, comparator: 'max', source: 'statMax' },
  { metric: METRIC_NAMES.SYNC_PULL_DURATION_MS, budget: SYNC_MAX_PULL_DURATION_MS, comparator: 'max', source: 'statMax' },
  { metric: METRIC_NAMES.NET_SYNC_ERRORS, budget: 0, comparator: 'max', source: 'counter' },
];

export function checkJourneyBudget(
  journey: JourneyBudgetName,
  snap: MetricsSnapshot,
  overrides?: Record<string, number>
): JourneyBudgetResult {
  if (journey === 'startup') return evaluateRules(journey, snap, STARTUP_RULES, overrides);
  if (journey === 'send') return evaluateRules(journey, snap, SEND_RULES, overrides);
  if (journey === 'frames') return checkFramesJourney(snap, overrides);
  if (journey === 'storageHistory' || journey === 'storageThreadList') {
    return checkStorageJourney(journey, snap, overrides);
  }
  if (journey === 'health') return evaluateRules(journey, snap, HEALTH_RULES, overrides);
  return evaluateRules(journey, snap, SYNC_RULES, overrides);
}

const ALL_JOURNEYS: readonly JourneyBudgetName[] = [
  'startup',
  'send',
  'frames',
  'storageHistory',
  'storageThreadList',
  'health',
  'sync',
];

export function checkAllJourneyBudgets(
  snap: MetricsSnapshot
): Record<JourneyBudgetName, JourneyBudgetResult> {
  const sessionOverrides: Partial<Record<JourneyBudgetName, Record<string, number>>> = {
    frames: { [METRIC_NAMES.FRAMES_DROPPED]: Infinity },
    storageHistory: { [METRIC_NAMES.STORAGE_QUERY_COUNT]: Infinity },
    storageThreadList: { [METRIC_NAMES.STORAGE_QUERY_COUNT]: Infinity },
  };
  const results: Partial<Record<JourneyBudgetName, JourneyBudgetResult>> = {};
  for (const journey of ALL_JOURNEYS) {
    results[journey] = checkJourneyBudget(journey, snap, sessionOverrides[journey]);
  }
  return results as Record<JourneyBudgetName, JourneyBudgetResult>;
}
