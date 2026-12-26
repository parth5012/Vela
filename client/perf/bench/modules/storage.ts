import {
  clearAllTurnMetricsDb,
  loadRecentTurnMetrics,
  loadTurnMetricsForThread,
  pruneTurnMetrics,
  saveTurnMetrics,
} from '../../../db/messageMetricsRepository';
import {
  clearChatLocal,
  deleteMessageLocal,
  loadMessages,
  saveMessage,
  saveMessagesBatch,
  saveThread,
} from '../../../db/chatRepository';
import { startTurn, type ChatTurnMetrics } from '../../../utils/chatTurnMetrics';
import { parseSafeDate } from '../../../utils/date';
import { nowMs } from '../../../utils/monotonicClock';
import { expoDb } from '../../../db/client';
import { DEFAULT_ITERATIONS, summarize, type BenchModule, type BenchResult } from '../types';

const MODULE_ID = 'storage';
const GROUP = 'db';
const THREAD_ID = 'bench-storage-thread';

const HOT_ROWS = 500;
const OVERFLOW_ROWS = 40;
const INSERT_ROWS = 8;
const STATIC_ROWS = HOT_ROWS - INSERT_ROWS;

interface Samples {
  insert: number[];
  loadRecent: number[];
  loadThread: number[];
  history: number[];
  prune: number[];
}

interface Fixture {
  overflow: ChatTurnMetrics[];
  nextMessage: number;
}

function buildMetrics(messageId: string, createdAt?: number): ChatTurnMetrics {
  const turn = startTurn({ messageId, threadId: THREAD_ID, engine: 'server' });
  turn.markRequestStart();
  turn.markFirstToken();
  turn.addChars(64);
  turn.setTokens(128, 16);
  const metrics = turn.finish('completed');
  return createdAt === undefined ? metrics : { ...metrics, createdAt };
}

function normalizeIterations(iterations?: number): number {
  if (iterations === undefined || !Number.isFinite(iterations)) return DEFAULT_ITERATIONS;
  return Math.max(1, Math.floor(iterations));
}

function assertSafeDb(): void {
  if (expoDb) {
    throw new Error(
      'storage benchmark requires the in-memory test database; refusing to clear the real client DB'
    );
  }
}

async function seedFixture(): Promise<Fixture> {
  assertSafeDb();
  await clearChatLocal();
  await clearAllTurnMetricsDb();
  await saveThread({
    id: THREAD_ID,
    title: 'Storage bench thread',
    updated_at: new Date().toISOString(),
  });

  const messages = [
    ...Array.from({ length: STATIC_ROWS }, (_, i) => ({
      id: `bench-static-${i}`,
      role: 'assistant' as const,
      content: `static message ${i}`,
      created_at: parseSafeDate(1_000 + i)?.toISOString(),
    })),
    ...Array.from({ length: OVERFLOW_ROWS }, (_, i) => ({
      id: `bench-overflow-${i}`,
      role: 'assistant' as const,
      content: `overflow message ${i}`,
      created_at: parseSafeDate(1_000 + STATIC_ROWS + i)?.toISOString(),
    })),
  ];
  await saveMessagesBatch(THREAD_ID, messages);

  for (let i = 0; i < STATIC_ROWS; i++) {
    await saveTurnMetrics(buildMetrics(`bench-static-${i}`, 1_000 + i));
  }

  return {
    overflow: Array.from({ length: OVERFLOW_ROWS }, (_, i) =>
      buildMetrics(`bench-overflow-${i}`, 1)
    ),
    nextMessage: 0,
  };
}

function pushSample(target: number[] | null, value: number): void {
  target?.push(value);
}

async function runIteration(fixture: Fixture, samples: Samples | null): Promise<void> {
  const insertedIds: string[] = [];
  for (let i = 0; i < INSERT_ROWS; i++) {
    const id = `bench-insert-${fixture.nextMessage++}`;
    await saveMessage(THREAD_ID, {
      id,
      role: 'assistant',
      content: `insert message ${id}`,
      created_at: new Date().toISOString(),
    });
    insertedIds.push(id);
  }

  let startedAt = nowMs();
  for (const id of insertedIds) {
    await saveTurnMetrics(buildMetrics(id));
  }
  pushSample(samples?.insert ?? null, nowMs() - startedAt);

  startedAt = nowMs();
  await loadRecentTurnMetrics(100);
  pushSample(samples?.loadRecent ?? null, nowMs() - startedAt);

  startedAt = nowMs();
  await loadTurnMetricsForThread(THREAD_ID, 200);
  pushSample(samples?.loadThread ?? null, nowMs() - startedAt);

  startedAt = nowMs();
  await loadMessages(THREAD_ID);
  pushSample(samples?.history ?? null, nowMs() - startedAt);

  for (const metrics of fixture.overflow) {
    await saveTurnMetrics(metrics);
  }

  startedAt = nowMs();
  await pruneTurnMetrics(HOT_ROWS);
  pushSample(samples?.prune ?? null, nowMs() - startedAt);

  for (const id of insertedIds) {
    await deleteMessageLocal(id);
  }
}

async function run(iterations?: number): Promise<BenchResult[]> {
  const count = normalizeIterations(iterations);
  const fixture = await seedFixture();
  const samples: Samples = {
    insert: [],
    loadRecent: [],
    loadThread: [],
    history: [],
    prune: [],
  };

  await runIteration(fixture, null);
  for (let i = 0; i < count; i++) {
    await runIteration(fixture, samples);
  }

  assertSafeDb();
  await clearChatLocal();
  await clearAllTurnMetricsDb();

  return [
    summarize(MODULE_ID, GROUP, 'message_metrics.save', 'ms', samples.insert, {
      rows: INSERT_ROWS,
    }),
    summarize(MODULE_ID, GROUP, 'message_metrics.load_recent', 'ms', samples.loadRecent, {
      limit: 100,
    }),
    summarize(MODULE_ID, GROUP, 'message_metrics.load_thread', 'ms', samples.loadThread, {
      limit: 200,
    }),
    summarize(MODULE_ID, GROUP, 'chat.history_load', 'ms', samples.history, {
      thread_messages: STATIC_ROWS + OVERFLOW_ROWS + INSERT_ROWS,
    }),
    summarize(MODULE_ID, GROUP, 'message_metrics.prune', 'ms', samples.prune, {
      keep: HOT_ROWS,
      overflow_rows: OVERFLOW_ROWS,
    }),
  ];
}

export const storageBenchModule: BenchModule = {
  id: MODULE_ID,
  group: GROUP,
  run,
};

export default storageBenchModule;
