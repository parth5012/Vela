import { useChatStore } from '../../../store/useChatStore';
import { startTurn, type ChatTurnMetrics } from '../../../utils/chatTurnMetrics';
import { createStreamController } from '../../../utils/streamController';
import { DEFAULT_ITERATIONS, summarize, type BenchModule, type BenchResult } from '../types';

const MODULE_ID = 'chat-stream';
const GROUP = 'chat';
const CHUNKS_PER_TURN = 100;
const CHUNK_TEXT = 'streaming chunk ';
const FLUSH_EVERY = 10;
const WARMUP_TURNS = 1;

function yieldToQueue(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

async function runTurn(iteration: number): Promise<ChatTurnMetrics> {
  const threadId = `bench-chat-stream-${iteration}`;
  const messageId = `${threadId}-assistant`;
  const store = useChatStore.getState();
  store.createThread('Chat stream benchmark', threadId);
  store.addMessage(threadId, { id: `${threadId}-user`, role: 'user', content: 'Benchmark prompt' });
  store.addMessage(threadId, { id: messageId, role: 'assistant', content: '' });

  const controller = createStreamController();
  const turn = startTurn({ messageId, threadId, engine: 'local-gguf' });
  const settled: ChatTurnMetrics[] = [];

  try {
    await controller.startStream(
      threadId,
      async (signal) => {
        turn.markRequestStart();
        await yieldToQueue();
        for (let index = 0; index < CHUNKS_PER_TURN; index += 1) {
          if (signal.aborted) break;
          controller.appendChunk(threadId, CHUNK_TEXT);
          turn.addChars(CHUNK_TEXT.length);
          if (index === 0) turn.markFirstToken();
          if ((index + 1) % FLUSH_EVERY === 0) controller.flush(threadId);
          if ((index + 1) % 25 === 0) await Promise.resolve();
        }
        turn.setTokens(8, CHUNKS_PER_TURN);
        await yieldToQueue();
      },
      {
        turn,
        onSettled: (_threadId, metrics) => {
          settled.push(metrics);
        },
      }
    );
  } finally {
    await controller.abortAll({ notifyBackend: false });
    useChatStore.getState().deleteThread(threadId);
  }

  if (settled.length !== 1) {
    throw new Error(`chat-stream benchmark expected 1 settled turn, got ${settled.length}`);
  }
  return settled[0];
}

export const chatStreamBench: BenchModule = {
  id: MODULE_ID,
  group: GROUP,
  async run(iterations: number = DEFAULT_ITERATIONS): Promise<BenchResult[]> {
    const count =
      Number.isFinite(iterations) && iterations > 0 ? Math.floor(iterations) : DEFAULT_ITERATIONS;

    for (let warmup = 0; warmup < WARMUP_TURNS; warmup += 1) {
      await runTurn(-1 - warmup);
    }

    const totalMs: number[] = [];
    const ttftMs: number[] = [];
    const generationMs: number[] = [];
    const charsPerSec: number[] = [];

    for (let index = 0; index < count; index += 1) {
      const metrics = await runTurn(index);
      totalMs.push(metrics.totalMs);
      if (metrics.ttftMs !== null) ttftMs.push(metrics.ttftMs);
      if (metrics.generationMs !== null) generationMs.push(metrics.generationMs);
      if (metrics.charsPerSec !== null) charsPerSec.push(metrics.charsPerSec);
    }

    const meta = {
      chunks: CHUNKS_PER_TURN,
      flushes: CHUNKS_PER_TURN / FLUSH_EVERY,
      synthetic: 1,
    };
    return [
      summarize(MODULE_ID, GROUP, 'turn-total-ms', 'ms', totalMs, meta),
      summarize(MODULE_ID, GROUP, 'turn-ttft-ms', 'ms', ttftMs, meta),
      summarize(MODULE_ID, GROUP, 'turn-generation-ms', 'ms', generationMs, meta),
      summarize(MODULE_ID, GROUP, 'turn-pipeline-chars-per-sec', 'chars/s', charsPerSec, meta),
    ];
  },
};

export default chatStreamBench;
