import AsyncStorage from '@react-native-async-storage/async-storage';
import { nowMs } from './monotonicClock';
import { redactSecrets } from './metricsCatalog';

export const METRICS_STORAGE_KEY = 'vela_metrics_v1';
export const MAX_METRIC_SAMPLES = 1000;

export type MetricKind = 'counter' | 'timer' | 'histogram';

export interface MetricSample {
  name: string;
  kind: MetricKind;
  value: number;
  seq?: number;
}

export interface MetricStats {
  count: number;
  sum: number;
  min: number;
  max: number;
  mean: number;
}

export interface MetricsSnapshot {
  samples: MetricSample[];
  counters: Record<string, number>;
  stats: Record<string, MetricStats>;
}

export interface TimerHandle {
  start(): void;
  stop(): number | null;
}

function isValidNumber(value: number): boolean {
  return typeof value === 'number' && Number.isFinite(value);
}

function isValidMetricKind(kind: unknown): kind is MetricKind {
  return kind === 'counter' || kind === 'timer' || kind === 'histogram';
}

let sampleSeq = 0;
const lifetimeCounters = new Map<string, number>();

class MetricsBuffer {
  private samples: MetricSample[] = [];

  add(sample: MetricSample): void {
    const entry: MetricSample = { ...sample, seq: ++sampleSeq };
    this.samples.push(entry);
    while (this.samples.length > MAX_METRIC_SAMPLES) {
      this.samples.shift();
    }
  }

  list(): MetricSample[] {
    return this.samples;
  }

  clear(): void {
    this.samples = [];
  }

  prepend(loaded: MetricSample[]): void {
    const capacity = Math.max(0, MAX_METRIC_SAMPLES - this.samples.length);
    if (capacity === 0 || loaded.length === 0) return;
    const sliced = loaded.slice(-capacity).map((s, idx, arr) => ({
      ...s,
      seq: -(arr.length - idx),
    }));
    this.samples = [...sliced, ...this.samples];
  }
}

const buffer = new MetricsBuffer();

function sample(name: string, kind: MetricKind, value: number): void {
  buffer.add({ name, kind, value });
}

export function record(name: string, value: number): void {
  if (!isValidNumber(value)) return;
  sample(name, 'histogram', value);
}

export function counter(name: string): { inc(amount?: number): void } {
  return {
    inc(amount: number = 1): void {
      if (!isValidNumber(amount)) return;
      lifetimeCounters.set(name, (lifetimeCounters.get(name) ?? 0) + amount);
      sample(name, 'counter', amount);
    },
  };
}

export function histogram(name: string): { observe(value: number): void } {
  return {
    observe(value: number): void {
      record(name, value);
    },
  };
}

export function timer(name: string): TimerHandle {
  let startedAt: number | null = null;
  return {
    start(): void {
      startedAt = nowMs();
    },
    stop(): number | null {
      if (startedAt === null) {
        return null;
      }
      const duration = Math.max(0, nowMs() - startedAt);
      startedAt = null;
      sample(name, 'timer', duration);
      return duration;
    },
  };
}

function buildStatsMap(samples: readonly MetricSample[]): Record<string, MetricStats> {
  const buckets = new Map<string, number[]>();
  for (const s of samples) {
    if (s.kind === 'counter') continue;
    let values = buckets.get(s.name);
    if (!values) {
      values = [];
      buckets.set(s.name, values);
    }
    values.push(s.value);
  }

  const stats: Record<string, MetricStats> = {};
  for (const [name, values] of buckets) {
    let sum = 0;
    let min = Infinity;
    let max = -Infinity;
    for (const v of values) {
      sum += v;
      if (v < min) min = v;
      if (v > max) max = v;
    }
    stats[name] = {
      count: values.length,
      sum,
      min,
      max,
      mean: values.length > 0 ? sum / values.length : 0,
    };
  }
  return stats;
}

export function snapshot(): MetricsSnapshot {
  const counters: Record<string, number> = {};
  for (const [name, total] of lifetimeCounters.entries()) {
    counters[name] = total;
  }
  const currentSamples = buffer.list();
  return {
    samples: [...currentSamples],
    counters,
    stats: buildStatsMap(currentSamples),
  };
}

export function percentile(name: string, p: number): number | null {
  if (!isValidNumber(p)) return null;
  const values = buffer
    .list()
    .filter((s) => s.name === name && s.kind !== 'counter')
    .map((s) => s.value)
    .sort((a, b) => a - b);
  if (values.length === 0) return null;
  const normalized = p > 1 && p <= 100 ? p / 100 : p;
  const clamped = Math.min(1, Math.max(0, normalized));
  if (clamped === 0) return values[0];
  const index = Math.min(values.length - 1, Math.max(0, Math.ceil(clamped * values.length) - 1));
  return values[index];
}

export function latestSample(name: string, snap?: MetricsSnapshot): number | null {
  const samples = snap ? snap.samples : buffer.list();
  for (let i = samples.length - 1; i >= 0; i -= 1) {
    const entry = samples[i];
    if (entry && entry.name === name && isValidNumber(entry.value)) {
      return entry.value;
    }
  }
  return null;
}

export function countOf(name: string): number {
  if (lifetimeCounters.has(name)) {
    return lifetimeCounters.get(name) ?? 0;
  }
  let count = 0;
  for (const s of buffer.list()) {
    if (s.name === name) {
      count += 1;
    }
  }
  return count;
}

export function snapshotWindow(before: MetricsSnapshot, after?: MetricsSnapshot): MetricsSnapshot {
  const target = after ?? snapshot();
  const watermark = before.samples.reduce<number>((max, s) => Math.max(max, s.seq ?? 0), 0);
  const windowSamples = target.samples.filter((s) => (s.seq ?? 0) > watermark);

  const windowCounterSums: Record<string, number> = {};
  for (const s of windowSamples) {
    if (s.kind === 'counter') {
      windowCounterSums[s.name] = (windowCounterSums[s.name] ?? 0) + s.value;
    }
  }

  const counters: Record<string, number> = { ...windowCounterSums };
  for (const [name, afterVal] of Object.entries(target.counters)) {
    const delta = afterVal - (before.counters[name] ?? 0);
    if (delta > 0) {
      counters[name] = Math.max(counters[name] ?? 0, delta);
    }
  }

  return {
    samples: windowSamples,
    counters,
    stats: buildStatsMap(windowSamples),
  };
}

function sanitizeSnapshotForJson(snap: MetricsSnapshot): MetricsSnapshot {
  const samples = snap.samples.map((s) => ({
    ...s,
    name: redactSecrets(s.name),
  }));
  const counters: Record<string, number> = {};
  for (const [k, v] of Object.entries(snap.counters)) {
    const safeKey = redactSecrets(k);
    counters[safeKey] = (counters[safeKey] ?? 0) + v;
  }
  const stats: Record<string, MetricStats> = {};
  for (const [k, v] of Object.entries(snap.stats)) {
    stats[redactSecrets(k)] = v;
  }
  return { samples, counters, stats };
}

export function toJSON(): string {
  return redactSecrets(JSON.stringify(sanitizeSnapshotForJson(snapshot())));
}

let flushInFlight: Promise<boolean> | null = null;
let flushRequestedWhileRunning = false;
let lastFlushedSeq = -1;

async function writeBufferToStorage(): Promise<boolean> {
  let ok = true;
  do {
    flushRequestedWhileRunning = false;
    const generation = resetGeneration;
    const targetSeq = sampleSeq;
    const sanitized = sanitizeSnapshotForJson(snapshot());
    const payload = redactSecrets(
      JSON.stringify({
        samples: sanitized.samples,
        counters: sanitized.counters,
      })
    );
    if (generation !== resetGeneration) {
      ok = false;
      continue;
    }
    try {
      await AsyncStorage.setItem(METRICS_STORAGE_KEY, payload);
      if (generation !== resetGeneration) {
        ok = false;
        if (!flushRequestedWhileRunning) {
          await AsyncStorage.removeItem(METRICS_STORAGE_KEY);
          break;
        }
        continue;
      }
      lastFlushedSeq = targetSeq;
      ok = true;
    } catch {
      ok = false;
      break;
    }
  } while (flushRequestedWhileRunning && sampleSeq !== lastFlushedSeq);
  return ok;
}

export function flush(): Promise<boolean> {
  if (flushInFlight) {
    flushRequestedWhileRunning = true;
    return flushInFlight;
  }
  flushInFlight = writeBufferToStorage().finally(() => {
    flushInFlight = null;
  });
  return flushInFlight;
}

let loadedOnce = false;
let loadInFlight: Promise<void> | null = null;
let resetGeneration = 0;

function extractValidSamples(rawSamples: unknown): MetricSample[] {
  if (!Array.isArray(rawSamples)) return [];
  return rawSamples.filter((s): s is MetricSample => {
    if (!s || typeof s !== 'object') return false;
    const candidate = s as Record<string, unknown>;
    return (
      typeof candidate.name === 'string' &&
      typeof candidate.value === 'number' &&
      isValidNumber(candidate.value) &&
      isValidMetricKind(candidate.kind)
    );
  });
}

function mergeLoadedCounters(rawCounters: unknown, validSamples: readonly MetricSample[]): void {
  if (rawCounters && typeof rawCounters === 'object' && !Array.isArray(rawCounters)) {
    for (const [k, v] of Object.entries(rawCounters)) {
      if (typeof v === 'number' && isValidNumber(v)) {
        lifetimeCounters.set(k, (lifetimeCounters.get(k) ?? 0) + v);
      }
    }
    return;
  }
  for (const s of validSamples) {
    if (s.kind === 'counter') {
      lifetimeCounters.set(s.name, (lifetimeCounters.get(s.name) ?? 0) + s.value);
    }
  }
}

async function performLoad(generation: number): Promise<void> {
  let loaded: unknown;
  try {
    const raw = await AsyncStorage.getItem(METRICS_STORAGE_KEY);
    if (generation !== resetGeneration) return;
    if (!raw) {
      loadedOnce = true;
      return;
    }
    loaded = JSON.parse(raw);
  } catch {
    return;
  }

  if (generation !== resetGeneration) return;
  loadedOnce = true;

  if (loaded && typeof loaded === 'object') {
    const recordObj = loaded as { samples?: unknown; counters?: unknown };
    const valid = extractValidSamples(recordObj.samples);
    buffer.prepend(valid);
    mergeLoadedCounters(recordObj.counters, valid);
  }
}

export function load(): Promise<void> {
  if (loadedOnce) {
    return Promise.resolve();
  }
  if (loadInFlight) {
    return loadInFlight;
  }
  const generation = resetGeneration;
  loadInFlight = performLoad(generation).finally(() => {
    loadInFlight = null;
  });
  return loadInFlight;
}

export function reset(): void {
  resetGeneration += 1;
  loadedOnce = false;
  lastFlushedSeq = -1;
  buffer.clear();
  lifetimeCounters.clear();
}

export async function clearPersistedMetrics(): Promise<void> {
  reset();
  const pending = [flushInFlight, loadInFlight].filter(
    (p): p is Promise<boolean> | Promise<void> => p !== null
  );
  for (const job of pending) {
    try {
      await job;
    } catch (err) {
      void err;
    }
  }
  try {
    await AsyncStorage.removeItem(METRICS_STORAGE_KEY);
  } catch (err) {
    void err;
  }
}
