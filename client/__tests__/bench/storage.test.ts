jest.mock('../../db/client', () => require('../helpers/memoryDb').createMemoryDbClientModule());

import { storageBenchModule } from '../../perf/bench/modules/storage';
import { writeBenchPart } from '../../perf/bench/record';
import { DEFAULT_ITERATIONS } from '../../perf/bench/types';

const ITERATIONS = Number(process.env.BENCH_ITERATIONS) || DEFAULT_ITERATIONS;
const EXPECTED_KEYS = [
  'message_metrics.save',
  'message_metrics.load_recent',
  'message_metrics.load_thread',
  'chat.history_load',
  'message_metrics.prune',
];

describe('storage bench module', () => {
  jest.setTimeout(120_000);

  it('measures SQLite metrics/chat work with finite stats and non-empty samples', async () => {
    const results = await storageBenchModule.run(ITERATIONS);
    if (process.env.BENCH === '1') writeBenchPart('storage', results);

    expect(storageBenchModule.id).toBe('storage');
    expect(storageBenchModule.group).toBe('db');
    expect(results.map((result) => result.stat.key).sort()).toEqual([...EXPECTED_KEYS].sort());

    for (const result of results) {
      expect(result.module).toBe('storage');
      expect(result.group).toBe('db');

      const { samples, min, median, p95, max, mean } = result.stat;
      expect(samples.length).toBe(ITERATIONS);
      expect(samples.every((sample) => Number.isFinite(sample) && sample >= 0)).toBe(true);
      for (const value of [min, median, p95, max, mean]) {
        expect(Number.isFinite(value)).toBe(true);
      }
      expect(min).toBeLessThanOrEqual(median);
      expect(median).toBeLessThanOrEqual(p95);
      expect(p95).toBeLessThanOrEqual(max);
    }
  });
});
