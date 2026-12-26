import { useRef, useEffect } from 'react';
import { record } from './metrics';
import { METRIC_NAMES } from './metricsCatalog';
import { nowMs } from './monotonicClock';

export interface MetricStats {
  count: number;
  min: number;
  max: number;
  mean: number;
  p50: number;
  p95: number;
  p99: number;
  unit: string;
}

export type PerfSummary = Record<string, MetricStats>;

const RING_BUFFER_SIZE = 1024;
export const MAX_RECORDED_METRIC_ENTRIES = 1000;
const MAX_METRIC_VALUES = 4096;

class PerfTracker {
  private timestamps: Float64Array = new Float64Array(RING_BUFFER_SIZE);
  private markIds: Int32Array = new Int32Array(RING_BUFFER_SIZE);
  private head: number = 0;
  private totalCount: number = 0;

  private nameToId: Map<string, number> = new Map();
  private idToName: string[] = [];
  private latestMarkTimes: Map<number, number> = new Map();

  private recordedMetrics: Map<string, { unit: string; values: number[] }> = new Map();

  private getOrAssignId(name: string): number {
    let id = this.nameToId.get(name);
    if (id === undefined) {
      id = this.idToName.length;
      this.nameToId.set(name, id);
      this.idToName.push(name);
    }
    return id;
  }

  public mark(name: string): number {
    const now = nowMs();
    const id = this.getOrAssignId(name);

    const slot = this.head;
    this.timestamps[slot] = now;
    this.markIds[slot] = id;

    this.head = (this.head + 1) % RING_BUFFER_SIZE;
    this.totalCount++;

    this.latestMarkTimes.set(id, now);
    return now;
  }

  public measure(name: string, startMark: string, endMark?: string): number {
    const startId = this.nameToId.get(startMark);
    if (startId === undefined) {
      return -1;
    }
    const startTime = this.latestMarkTimes.get(startId);
    if (startTime === undefined) {
      return -1;
    }

    let endTime: number;
    if (endMark) {
      const endId = this.nameToId.get(endMark);
      if (endId === undefined) {
        return -1;
      }
      const recordedEnd = this.latestMarkTimes.get(endId);
      if (recordedEnd === undefined) {
        return -1;
      }
      endTime = recordedEnd;
    } else {
      endTime = nowMs();
    }

    const duration = Math.max(0, endTime - startTime);
    this.recordMetric(name, duration, 'ms');
    return duration;
  }

  public recordMetric(metric: string, value: number, unit: string = 'ms'): void {
    let entry = this.recordedMetrics.get(metric);
    if (!entry) {
      entry = { unit, values: [] };
      this.recordedMetrics.set(metric, entry);
    }
    if (entry.values.length >= MAX_METRIC_VALUES) {
      entry.values = entry.values.slice(-MAX_METRIC_VALUES / 2);
    }
    entry.values.push(value);
    while (entry.values.length > MAX_RECORDED_METRIC_ENTRIES) {
      entry.values.shift();
    }
  }

  public measureMarkdownParse<T>(_content: string, parseFn: () => T): T {
    const hasHrtime = typeof process !== 'undefined' && typeof process.hrtime?.bigint === 'function';
    if (hasHrtime) {
      const start = process.hrtime.bigint();
      const result = parseFn();
      const duration = Math.max(0, Number(process.hrtime.bigint() - start) / 1_000_000);
      this.recordMetric('stream_total_parse_ms', duration, 'ms');
      record(METRIC_NAMES.UI_MARKDOWN_PARSE_MS, duration);
      return result;
    }
    const start = nowMs();
    const result = parseFn();
    const duration = Math.max(0, nowMs() - start);
    this.recordMetric('stream_total_parse_ms', duration, 'ms');
    record(METRIC_NAMES.UI_MARKDOWN_PARSE_MS, duration);
    return result;
  }

  public isHeapMemorySupported(): boolean {
    return typeof process !== 'undefined' && typeof process.memoryUsage === 'function';
  }

  public getHeapMemoryMb(): number {
    if (this.isHeapMemorySupported()) {
      return Number((process.memoryUsage().heapUsed / (1024 * 1024)).toFixed(2));
    }
    return 0;
  }

  public trackMemory(label: string = 'heap_used_mb'): number {
    const heapMb = this.getHeapMemoryMb();
    this.recordMetric(label, heapMb, 'mb');
    return heapMb;
  }

  public measureMemoryGrowth(startHeapMb: number, label: string = 'session_memory_growth_mb'): number {
    const currentHeapMb = this.getHeapMemoryMb();
    const growthMb = Math.max(0, Number((currentHeapMb - startHeapMb).toFixed(2)));
    this.recordMetric(label, growthMb, 'mb');
    return growthMb;
  }

  public flush(): PerfSummary {
    const summary: PerfSummary = {};

    for (const [name, entry] of this.recordedMetrics.entries()) {
      const vals = [...entry.values].sort((a, b) => a - b);
      const count = vals.length;
      if (count === 0) continue;

      const sum = vals.reduce((acc, v) => acc + v, 0);
      const mean = sum / count;
      const min = vals[0];
      const max = vals[count - 1];

      const p50 = this.getPercentile(vals, 0.5);
      const p95 = this.getPercentile(vals, 0.95);
      const p99 = this.getPercentile(vals, 0.99);

      summary[name] = {
        count,
        min,
        max,
        mean,
        p50,
        p95,
        p99,
        unit: entry.unit,
      };
    }

    return summary;
  }

  private getPercentile(sorted: number[], p: number): number {
    if (sorted.length === 0) return 0;
    const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
    return sorted[index];
  }

  public flushToLogcat(tag: string = 'VelaPerf'): void {
    const summary = this.flush();
    const jsonLine = JSON.stringify(summary);
    console.log(`[${tag}] ${jsonLine}`);
  }

  public reset(): void {
    this.head = 0;
    this.totalCount = 0;
    this.latestMarkTimes.clear();
    this.recordedMetrics.clear();
    this.nameToId.clear();
    this.idToName = [];
  }
}

export const perfTracker = new PerfTracker();

export function useRenderCount(componentName: string): number {
  const renders = useRef(0);
  renders.current += 1;

  useEffect(() => {
    perfTracker.recordMetric(`${componentName}_renders`, renders.current, 'commits');
  });

  return renders.current;
}
