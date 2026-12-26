/**
 * Contract test for the startup/hydration bench module.
 *
 * Runs the module with a small iteration count and checks the shared
 * BenchResult invariants: finite stats, non-empty samples, summarized range.
 */
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

import { run, startupBench } from '../../perf/bench/modules/startup';
import { writeBenchPart } from '../../perf/bench/record';
import { DEFAULT_ITERATIONS } from '../../perf/bench/types';

const SMALL_ITERATIONS = Number(process.env.BENCH_ITERATIONS) || DEFAULT_ITERATIONS;
const STAT_FIELDS = ['min', 'median', 'p95', 'max'] as const;

describe('startup bench module', () => {
  jest.setTimeout(30000);

  it('declares the startup identity', () => {
    expect(startupBench.id).toBe('startup');
    expect(startupBench.group).toBe('startup');
    expect(typeof startupBench.run).toBe('function');
  });

  it('reports finite stats with non-empty samples for a small run', async () => {
    const results = await startupBench.run(SMALL_ITERATIONS);
    if (process.env.BENCH === '1') writeBenchPart('startup', results);
    expect(results.length).toBeGreaterThan(0);

    const keys = results.map((result) => result.stat.key);
    expect(new Set(keys).size).toBe(keys.length);

    for (const result of results) {
      expect(result.module).toBe('startup');
      expect(result.group).toBe('startup');
      expect(result.stat.unit).toBe('ms');
      expect(result.stat.samples.length).toBe(SMALL_ITERATIONS);
      for (const sample of result.stat.samples) {
        expect(Number.isFinite(sample)).toBe(true);
        expect(sample).toBeGreaterThanOrEqual(0);
      }
      for (const field of STAT_FIELDS) {
        expect(Number.isFinite(result.stat[field])).toBe(true);
      }
      expect(result.stat.min).toBeLessThanOrEqual(result.stat.median);
      expect(result.stat.median).toBeLessThanOrEqual(result.stat.p95);
      expect(result.stat.p95).toBeLessThanOrEqual(result.stat.max);
    }
  });

  it('defaults to DEFAULT_ITERATIONS when no count is given', async () => {
    const results = await run();
    for (const result of results) {
      expect(result.stat.samples.length).toBe(DEFAULT_ITERATIONS);
    }
  });
});
