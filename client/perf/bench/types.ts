/**
 * Internal performance benchmark contract.
 *
 * A benchmark module measures ONE area of the client on deterministic,
 * in-process work. Modules are plain objects so the runner can import them
 * statically (Metro-safe) and the report can group their stats.
 */

export type BenchUnit = 'ms' | 'fps' | 'count' | 'bytes' | 'ratio' | 'chars/s';

export interface BenchStat {
  key: string;
  unit: BenchUnit;
  samples: number[];
  min: number;
  median: number;
  mean: number;
  p95: number;
  max: number;
}

export interface BenchResult {
  module: string;
  group: string;
  stat: BenchStat;
  meta?: Record<string, string | number>;
}

export interface BenchModule {
  id: string;
  group: string;
  run(iterations?: number): Promise<BenchResult[]>;
}

export const DEFAULT_ITERATIONS = 9;

function round(value: number): number {
  return Number(value.toFixed(3));
}

export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const clamped = Math.min(1, Math.max(0, p));
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(clamped * sorted.length) - 1));
  return sorted[index];
}

export function summarize(
  module: string,
  group: string,
  key: string,
  unit: BenchUnit,
  samples: number[],
  meta?: Record<string, string | number>
): BenchResult {
  const finite = samples.filter((s) => Number.isFinite(s) && s >= 0);
  const sorted = [...finite].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    module,
    group,
    meta,
    stat: {
      key,
      unit,
      samples: sorted,
      min: round(sorted[0] ?? 0),
      median: round(percentile(sorted, 0.5)),
      mean: round(sorted.length > 0 ? sum / sorted.length : 0),
      p95: round(percentile(sorted, 0.95)),
      max: round(sorted[sorted.length - 1] ?? 0),
    },
  };
}
