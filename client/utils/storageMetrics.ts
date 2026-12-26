import * as FileSystem from 'expo-file-system';
import { counter, record, snapshotWindow, type MetricsSnapshot } from './metrics';
import { nowMs } from './monotonicClock';
import {
  HISTORY_MAX_DURATION_MS,
  HISTORY_MAX_QUERIES,
  METRIC_NAMES,
  THREAD_LIST_MAX_QUERIES,
} from './metricsCatalog';

export const STORAGE_QUERY_COUNT_METRIC = METRIC_NAMES.STORAGE_QUERY_COUNT;
export const STORAGE_QUERY_DURATION_METRIC = METRIC_NAMES.STORAGE_QUERY_DURATION;
export const STORAGE_WRITE_COUNT_METRIC = METRIC_NAMES.STORAGE_WRITE_COUNT;
export const STORAGE_WRITE_DURATION_METRIC = METRIC_NAMES.STORAGE_WRITE_DURATION;
export const STORAGE_DB_SIZE_METRIC = METRIC_NAMES.STORAGE_DB_SIZE_MIB;

export { HISTORY_MAX_QUERIES, HISTORY_MAX_DURATION_MS, THREAD_LIST_MAX_QUERIES };

export type StorageScreen = 'history' | 'threadList';

const MAX_STORAGE_VIOLATIONS = 8;

export interface StorageBudgetViolations {
  queryCount: number;
  durationMaxMs: number;
  maxQueries: number;
  maxDurationMs: number;
  violations: string[];
  pass: boolean;
}

export interface DatabaseSizeInfo {
  hasDbFile: boolean;
  sizeBytes: number | null;
}

export type FileSystemLike = {
  documentDirectory: string | null;
  getInfoAsync(path: string, opts?: { size?: boolean }): Promise<{ exists: boolean; size?: number }>;
};

export async function getDatabaseSize(
  fs: FileSystemLike = FileSystem as unknown as FileSystemLike
): Promise<DatabaseSizeInfo> {
  try {
    if (!fs.documentDirectory) {
      return { hasDbFile: false, sizeBytes: null };
    }
    const baseDir = fs.documentDirectory.endsWith('/')
      ? fs.documentDirectory
      : `${fs.documentDirectory}/`;
    const path = `${baseDir}SQLite/vela.db`;
    const info = await fs.getInfoAsync(path, { size: true });
    if (!info.exists) {
      return { hasDbFile: false, sizeBytes: null };
    }
    return {
      hasDbFile: true,
      sizeBytes: typeof info.size === 'number' ? info.size : null,
    };
  } catch {
    return { hasDbFile: false, sizeBytes: null };
  }
}

export async function recordDatabaseSizeMib(
  fs: FileSystemLike = FileSystem as unknown as FileSystemLike
): Promise<number | null> {
  const info = await getDatabaseSize(fs);
  if (!info.hasDbFile || info.sizeBytes === null) {
    return null;
  }
  const mib = info.sizeBytes / (1024 * 1024);
  record(STORAGE_DB_SIZE_METRIC, mib);
  return mib;
}

export interface StorageWindow {
  queryCount: number;
  durationSamples: number[];
  durationMaxMs: number;
}

export function resolveStorageWindow(before: MetricsSnapshot, after: MetricsSnapshot): StorageWindow {
  const win = snapshotWindow(before, after);
  const durationSamples = win.samples
    .filter((s) => s.name === STORAGE_QUERY_DURATION_METRIC)
    .map((s) => s.value);

  const queryCount =
    durationSamples.length > 0
      ? durationSamples.length
      : Math.max(0, win.counters[STORAGE_QUERY_COUNT_METRIC] ?? 0);

  return {
    queryCount,
    durationSamples,
    durationMaxMs: durationSamples.length > 0 ? Math.max(...durationSamples) : 0,
  };
}

export function checkStorageWindow(
  before: MetricsSnapshot,
  after: MetricsSnapshot,
  screen: StorageScreen = 'threadList',
  thresholds: StorageBudgetOverride = {}
): StorageBudgetViolations {
  return checkStorageBudget(resolveStorageWindow(before, after), screen, thresholds);
}

export async function instrumentQuery<T>(source: string, run: () => Promise<T>): Promise<T> {
  void source;
  const queryCount = counter(STORAGE_QUERY_COUNT_METRIC);
  const startedAt = nowMs();
  try {
    return await run();
  } finally {
    const duration = Math.max(0, nowMs() - startedAt);
    queryCount.inc();
    record(STORAGE_QUERY_DURATION_METRIC, duration);
  }
}

export async function instrumentWrite<T>(source: string, run: () => Promise<T>): Promise<T> {
  void source;
  const writeCount = counter(STORAGE_WRITE_COUNT_METRIC);
  const startedAt = nowMs();
  try {
    return await run();
  } finally {
    const duration = Math.max(0, nowMs() - startedAt);
    writeCount.inc();
    record(STORAGE_WRITE_DURATION_METRIC, duration);
  }
}

export interface StorageBudgetOverride {
  maxQueries?: number;
  maxDurationMs?: number;
}

export function checkStorageBudget(
  input: MetricsSnapshot | { queryCount: number; durationMaxMs?: number },
  screen: StorageScreen = 'threadList',
  thresholds: StorageBudgetOverride = {}
): StorageBudgetViolations {
  const defaultMaxQueries = screen === 'history' ? HISTORY_MAX_QUERIES : THREAD_LIST_MAX_QUERIES;
  const defaultMaxDurationMs = screen === 'history' ? HISTORY_MAX_DURATION_MS : Infinity;

  const maxQueries = thresholds.maxQueries ?? defaultMaxQueries;
  const maxDurationMs = thresholds.maxDurationMs ?? defaultMaxDurationMs;

  let queryCount: number;
  let durationMaxMs: number;
  if ('counters' in input && 'stats' in input) {
    queryCount = input.counters[STORAGE_QUERY_COUNT_METRIC] ?? 0;
    durationMaxMs = input.stats[STORAGE_QUERY_DURATION_METRIC]?.max ?? 0;
  } else {
    queryCount = input.queryCount;
    durationMaxMs = input.durationMaxMs ?? 0;
  }

  const violations: string[] = [];
  if (queryCount > maxQueries) {
    violations.push(`query count ${queryCount} exceeds budget ${maxQueries} for ${screen}`);
  }
  if (durationMaxMs > maxDurationMs) {
    violations.push(
      `query duration ${durationMaxMs}ms exceeds budget ${maxDurationMs}ms for ${screen}`
    );
  }

  return {
    pass: violations.length === 0,
    queryCount,
    durationMaxMs,
    maxQueries,
    maxDurationMs,
    violations: violations.slice(0, MAX_STORAGE_VIOLATIONS),
  };
}
