jest.mock('../../db/client', () => ({
  db: null,
  expoDb: null,
  initializeDatabase: jest.fn(async () => {}),
  default: null,
}));

jest.mock('../../db/chatRepository', () => ({
  saveThread: jest.fn(async () => {}),
  saveThreads: jest.fn(async () => {}),
  saveMessage: jest.fn(async () => {}),
  saveMessages: jest.fn(async () => {}),
  deleteThreadLocal: jest.fn(async () => {}),
  deleteMessageLocal: jest.fn(async () => {}),
  replaceThreadMessages: jest.fn(async () => {}),
  hydrateChatFromLocalDb: jest.fn(async () => {}),
  clearChatLocal: jest.fn(async () => {}),
  queueMessageForSync: jest.fn(async () => {}),
  isLocalDbAvailable: jest.fn(() => false),
}));

import { chatStreamBench } from '../../perf/bench/modules/chatStream';
import { writeBenchPart } from '../../perf/bench/record';
import { DEFAULT_ITERATIONS } from '../../perf/bench/types';
import { useChatStore } from '../../store/useChatStore';

describe('chat-stream benchmark module', () => {
  beforeEach(() => {
    useChatStore.getState().clearStore();
  });

  afterEach(() => {
    useChatStore.getState().clearStore();
  });

  it('drives full streamed turns and summarizes finite stats per iteration', async () => {
    const iterations = Number(process.env.BENCH_ITERATIONS) || DEFAULT_ITERATIONS;
    const results = await chatStreamBench.run(iterations);
    if (process.env.BENCH === '1') writeBenchPart('chat-stream', results);

    expect(chatStreamBench.id).toBe('chat-stream');
    expect(chatStreamBench.group).toBe('chat');
    expect(results.map((result) => result.stat.key).sort()).toEqual([
      'turn-generation-ms',
      'turn-pipeline-chars-per-sec',
      'turn-total-ms',
      'turn-ttft-ms',
    ]);

    for (const result of results) {
      expect(result.module).toBe('chat-stream');
      expect(result.group).toBe('chat');
      expect(result.stat.samples.length).toBe(iterations);
      expect(result.stat.samples.every((sample) => Number.isFinite(sample))).toBe(true);
      for (const value of [
        result.stat.min,
        result.stat.median,
        result.stat.p95,
        result.stat.max,
        result.stat.mean,
      ]) {
        expect(Number.isFinite(value)).toBe(true);
      }
      expect(result.stat.min).toBeLessThanOrEqual(result.stat.median);
      expect(result.stat.median).toBeLessThanOrEqual(result.stat.p95);
      expect(result.stat.p95).toBeLessThanOrEqual(result.stat.max);
    }

    expect(useChatStore.getState().threads).toHaveLength(0);
  });
});
