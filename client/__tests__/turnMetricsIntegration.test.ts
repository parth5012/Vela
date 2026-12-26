jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));

jest.mock('../db/client', () => {
  const { DatabaseSync } = require('node:sqlite');
  const { drizzle } = require('drizzle-orm/sqlite-proxy');
  const { applyMigrations } = require('./helpers/sqliteMigrations');

  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  applyMigrations(sqlite);

  const columnNames = (stmt: any): string[] => {
    try {
      return stmt.columns().map((column: any) => column.name);
    } catch {
      return [];
    }
  };

  const asArrays = (rows: any[], names: string[]) =>
    rows.map((row) => (names.length > 0 ? names.map((name) => row[name]) : Object.values(row)));

  const client = async (sql: string, params: any[], method: 'run' | 'all' | 'values' | 'get') => {
    const stmt = sqlite.prepare(sql);
    if (method === 'run') {
      stmt.run(...params);
      return { rows: [] };
    }
    const names = columnNames(stmt);
    const rows = stmt.all(...params);
    if (method === 'get') {
      if (rows.length === 0) return { rows: undefined };
      return { rows: asArrays(rows.slice(0, 1), names)[0] };
    }
    return { rows: asArrays(rows, names) };
  };

  const db = drizzle(client);

  return {
    db,
    default: db,
    expoDb: null,
    initializeDatabase: jest.fn(async () => {}),
    __sqlite: sqlite,
  };
});

import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  clearAllTurnMetricsDb,
  loadRecentTurnMetrics,
  loadTurnMetricsForThread,
  pruneTurnMetrics,
  saveTurnMetrics,
} from '../db/messageMetricsRepository';
import { saveMessage, saveThread } from '../db/chatRepository';
import { useChatStore } from '../store/useChatStore';
import { useConfigStore } from '../store/useConfigStore';
import {
  clearAllTurnMetrics,
  getMessageMetrics,
  getRecentTurnMetrics,
  seedTurnMetrics,
  setTurnMetrics,
} from '../store/useTurnMetricsStore';
import { startTurn } from '../utils/chatTurnMetrics';
import { reset, snapshot } from '../utils/metrics';
import { METRIC_NAMES } from '../utils/metricsCatalog';
import {
  initializeLocalModel,
  isLocalModelLoaded,
  streamLocalLlmResponse,
  unloadLocalModel,
} from '../utils/localLlm';
import { streamCloudResponse } from '../utils/providers';
import { QUICK_CHAT_THREAD_ID, sendQuickChatMessage } from '../utils/quickChatSync';
import { runServerStream } from '../utils/serverStream';
import { streamAgentResponse } from '../utils/sse';
import {
  createStreamController,
  registerTurnSettledListener,
  type StreamController,
} from '../utils/streamController';

const sqlite: any = jest.requireMock('../db/client').__sqlite;

function seedDbThreadAndMessage(threadId: string, messageId: string, content = 'Hello'): void {
  const now = Date.now();
  sqlite
    .prepare(
      'INSERT OR IGNORE INTO threads (id, title, agent, updated_at, is_pinned) VALUES (?, ?, ?, ?, 0)'
    )
    .run(threadId, `Thread ${threadId}`, 'personal assistant', new Date(now).toISOString());
  sqlite
    .prepare(
      'INSERT OR REPLACE INTO messages (id, conversation_id, role, content, provider, created_at, pending, server_id) VALUES (?, ?, ?, ?, ?, ?, 0, NULL)'
    )
    .run(messageId, threadId, 'assistant', content, 'local', now);
}

function seedStoreThread(threadId: string, assistantId: string, initialContent = ''): void {
  const store = useChatStore.getState();
  store.createThread('Integration Thread', threadId);
  store.addMessage(threadId, {
    id: `${threadId}-user`,
    role: 'user',
    content: 'Hello',
  });
  store.addMessage(threadId, {
    id: assistantId,
    role: 'assistant',
    content: initialContent,
  });
}

describe('turnMetrics integration (streamController + store + repository + engines)', () => {
  let controller: StreamController;
  let originalFetch: typeof global.fetch;

  beforeEach(async () => {
    reset();
    clearAllTurnMetrics();
    useChatStore.getState().clearStore();
    useConfigStore.setState({ connectionMode: 'local', apiUrl: '', apiKey: '' });
    sqlite.exec('DELETE FROM message_metrics');
    sqlite.exec('DELETE FROM messages');
    sqlite.exec('DELETE FROM threads');
    controller = createStreamController();
    originalFetch = global.fetch;
  });

  afterEach(async () => {
    await controller.abortAll();
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('settles turn through streamController, updates store, invokes listeners, and round-trips through SQLite', async () => {
    const threadId = 'thread-roundtrip';
    const messageId = 'msg-roundtrip-1';
    seedDbThreadAndMessage(threadId, messageId, 'Hello world');
    seedStoreThread(threadId, messageId, '');

    const turn = startTurn({
      messageId,
      threadId,
      engine: 'cloud',
      provider: 'openai',
      model: 'gpt-4o-mini',
    });

    const settledEvents: Array<{ threadId: string; messageId: string }> = [];
    const unsubscribe = registerTurnSettledListener((tid, metrics) => {
      settledEvents.push({ threadId: tid, messageId: metrics.messageId });
      void saveTurnMetrics(metrics);
    });

    const onSettled = jest.fn();

    await controller.startStream(
      threadId,
      async () => {
        turn.markRequestStart();
        turn.markFirstToken();
        turn.addChars(11);
        turn.setTokens(15, 3);
        controller.appendChunk(threadId, 'Hello world');
      },
      { turn, onSettled }
    );

    unsubscribe();

    expect(onSettled).toHaveBeenCalledTimes(1);
    const settledMetrics = onSettled.mock.calls[0][1];
    expect(settledMetrics.messageId).toBe(messageId);
    expect(settledMetrics.outcome).toBe('completed');
    expect(settledMetrics.charsGenerated).toBe(11);
    expect(settledMetrics.tokensGenerated).toBe(3);

    expect(settledEvents).toEqual([{ threadId, messageId }]);
    expect(getMessageMetrics(messageId)).toEqual(settledMetrics);
    expect(getRecentTurnMetrics()[0]).toEqual(settledMetrics);

    await new Promise((r) => setTimeout(r, 20));

    const byThread = await loadTurnMetricsForThread(threadId);
    expect(byThread).toHaveLength(1);
    expect(byThread[0]).toMatchObject(settledMetrics);

    const recent = await loadRecentTurnMetrics(10);
    expect(recent).toHaveLength(1);
    expect(recent[0]).toMatchObject(settledMetrics);

    const snap = snapshot();
    expect(snap.counters[METRIC_NAMES.STORAGE_WRITE_COUNT]).toBeGreaterThanOrEqual(1);
    expect(snap.counters[METRIC_NAMES.STORAGE_QUERY_COUNT]).toBeGreaterThanOrEqual(2);
  });

  it('suppresses persistence and store updates when empty assistant placeholder is pruned', async () => {
    const threadId = 'thread-empty-turn';
    const messageId = 'msg-empty-1';
    seedDbThreadAndMessage(threadId, messageId, '');
    seedStoreThread(threadId, messageId, '<think>only thinking</think>');

    const turn = startTurn({
      messageId,
      threadId,
      engine: 'server',
    });

    const globalListener = jest.fn();
    const unsubscribe = registerTurnSettledListener(globalListener);
    const onSettled = jest.fn();

    await controller.startStream(
      threadId,
      async () => {
        turn.markRequestStart();
      },
      { turn, onSettled }
    );

    unsubscribe();

    expect(useChatStore.getState().messages[threadId]).toHaveLength(1);
    expect(getMessageMetrics(messageId)).toBeNull();
    expect(onSettled).not.toHaveBeenCalled();
    expect(globalListener).not.toHaveBeenCalled();
    expect(await loadTurnMetricsForThread(threadId)).toEqual([]);
    expect(snapshot().counters[METRIC_NAMES.CHAT_TURN_EMPTY_RESPONSE]).toBe(1);
  });

  it('settles with aborted outcome when stopped after visible content arrived', async () => {
    const threadId = 'thread-abort-turn';
    const messageId = 'msg-abort-1';
    seedDbThreadAndMessage(threadId, messageId, 'Partial');
    seedStoreThread(threadId, messageId, '');

    const turn = startTurn({
      messageId,
      threadId,
      engine: 'cloud',
      provider: 'anthropic',
      model: 'claude-3-5-sonnet',
    });

    const onSettled = jest.fn();
    const streamPromise = controller.startStream(
      threadId,
      async (signal) => {
        turn.markRequestStart();
        turn.markFirstToken();
        turn.addChars(7);
        controller.appendChunk(threadId, 'Partial');
        await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
      },
      { turn, onSettled }
    );

    await Promise.resolve();
    await controller.stopStream(threadId);
    await streamPromise;

    expect(onSettled).toHaveBeenCalledTimes(1);
    const settled = onSettled.mock.calls[0][1];
    expect(settled.outcome).toBe('aborted');
    expect(getMessageMetrics(messageId)?.outcome).toBe('aborted');

    await saveTurnMetrics(settled);
    const loaded = await loadTurnMetricsForThread(threadId);
    expect(loaded).toHaveLength(1);
    expect(loaded[0].outcome).toBe('aborted');
    expect(snapshot().counters[METRIC_NAMES.CLOUD_ABORT_COUNT]).toBe(1);
  });

  it('skips corrupt rows gracefully and increments CHAT_METRICS_CORRUPT_COUNT', async () => {
    const threadId = 'thread-corrupt';
    seedDbThreadAndMessage(threadId, 'msg-valid', 'ok');
    seedDbThreadAndMessage(threadId, 'msg-bad-json', 'bad1');
    seedDbThreadAndMessage(threadId, 'msg-bad-schema', 'bad2');

    const validMetrics = startTurn({
      messageId: 'msg-valid',
      threadId,
      engine: 'server',
    }).finish('completed');
    await saveTurnMetrics(validMetrics);

    const now = Date.now();
    sqlite
      .prepare(
        'INSERT INTO message_metrics (message_id, conversation_id, turn_id, engine, created_at, data) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run('msg-bad-json', threadId, 'msg-bad-json', 'server', now + 1, '{not-json');
    sqlite
      .prepare(
        'INSERT INTO message_metrics (message_id, conversation_id, turn_id, engine, created_at, data) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run('msg-bad-schema', threadId, 'msg-bad-schema', 'server', now + 2, JSON.stringify({ messageId: '' }));

    const rows = await loadTurnMetricsForThread(threadId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject(validMetrics);
    expect((rows[0] as { createdAt?: number }).createdAt).toBeDefined();
    expect(snapshot().counters[METRIC_NAMES.CHAT_METRICS_CORRUPT_COUNT]).toBe(2);
  });

  it('prunes older rows, cascades deletes on message removal, and clears all rows', async () => {
    const threadId = 'thread-prune';
    for (let i = 1; i <= 5; i++) {
      const msgId = `msg-prune-${i}`;
      seedDbThreadAndMessage(threadId, msgId, `msg ${i}`);
      const m = startTurn({
        messageId: msgId,
        threadId,
        engine: 'local-gguf',
      }).finish('completed');
      await saveTurnMetrics(m);
    }

    const pruned = await pruneTurnMetrics(2);
    expect(pruned).toBe(3);

    const remaining = await loadRecentTurnMetrics(10);
    expect(remaining.map((r) => r.messageId)).toEqual(['msg-prune-5', 'msg-prune-4']);

    sqlite.prepare('DELETE FROM messages WHERE id = ?').run('msg-prune-5');
    const afterCascade = await loadRecentTurnMetrics(10);
    expect(afterCascade.map((r) => r.messageId)).toEqual(['msg-prune-4']);

    await clearAllTurnMetricsDb();
    expect(await loadRecentTurnMetrics(10)).toEqual([]);
  });

  it('records sse.ttfc on first content delta and feeds TurnCapture during SSE retries', async () => {
    let attempts = 0;
    (globalThis as any).fetch = jest.fn().mockImplementation(() => {
      attempts++;
      if (attempts === 1) {
        return Promise.resolve({
          ok: false,
          status: 503,
          text: () => Promise.resolve('Unavailable'),
        });
      }
      const segments = [
        'data: {"type": "content", "delta": "<think>plan</think>"}\n\n',
        'data: {"type": "content", "delta": "Answer"}\n\n',
        'data: {"type": "done"}\n\n',
      ];
      return Promise.resolve({
        ok: true,
        body: {
          getReader() {
            let idx = 0;
            return {
              async read() {
                if (idx >= segments.length) return { value: undefined, done: true };
                return { value: new TextEncoder().encode(segments[idx++]), done: false };
              },
            };
          },
        },
      });
    });

    const turn = startTurn({
      messageId: 'msg-sse-1',
      threadId: 'thread-sse-1',
      engine: 'server',
    });

    const chunks: string[] = [];
    await streamAgentResponse(
      'https://api.example.com',
      'key',
      'thread-sse-1',
      'hi',
      (c) => chunks.push(c),
      () => {},
      () => {},
      undefined,
      undefined,
      undefined,
      90000,
      {
        delays: [1],
        sleepFn: async () => {},
        turn,
      }
    );

    expect(chunks.join('')).toBe('Answer');
    const metrics = turn.finish('completed');
    expect(metrics.retries).toBe(1);
    expect(metrics.charsGenerated).toBe(6);
    expect(metrics.firstTokenAt).not.toBeNull();
    expect(metrics.errorClass).toBeNull();

    const snap = snapshot();
    expect(snap.stats[METRIC_NAMES.SSE_TTFC]).toMatchObject({ count: 1 });
    expect(snap.stats[METRIC_NAMES.CHAT_FIRST_CONTENT_MS]).toMatchObject({ count: 1 });
    expect(snap.counters[METRIC_NAMES.CHAT_RETRY_COUNT]).toBe(1);
  });

  it('captures cloud usage, steps, and tool durations via streamCloudResponse with turn', async () => {
    const ai = require('ai');
    const spyStreamText = jest.spyOn(ai, 'streamText').mockImplementationOnce((opts: any) => {
      opts.onToolExecutionEnd?.({ toolExecutionMs: 42 });
      opts.onStepFinish?.();
      return {
        textStream: (async function* () {
          yield 'Cloud ';
          yield 'ok';
        })(),
        usage: Promise.resolve({ inputTokens: 12, outputTokens: 2 }),
        steps: Promise.resolve([{}]),
      } as any;
    });

    const turn = startTurn({
      messageId: 'msg-cloud-1',
      threadId: 'thread-cloud-1',
      engine: 'cloud',
      provider: 'openai',
      model: 'gpt-4o-mini',
    });

    await streamCloudResponse({
      provider: 'openai',
      apiKey: 'sk-test',
      model: 'gpt-4o-mini',
      messages: [{ role: 'user', content: 'hi' }],
      onToken: () => {},
      onDone: () => {},
      onError: () => {},
      turn,
    });

    const metrics = turn.finish('completed');
    expect(metrics.charsGenerated).toBe(8);
    expect(metrics.promptTokens).toBe(12);
    expect(metrics.tokensGenerated).toBe(2);
    expect(metrics.toolCount).toBe(1);
    expect(metrics.toolDurationMs).toBe(42);
    expect(snapshot().stats[METRIC_NAMES.CLOUD_STEPS]).toMatchObject({ count: 1, max: 1 });

    spyStreamText.mockRestore();
  });

  it('settles with error outcome when runner catches error and marks stream error without throwing', async () => {
    const threadId = 'thread-caught-error';
    const messageId = 'msg-caught-err-1';
    seedDbThreadAndMessage(threadId, messageId, '');
    seedStoreThread(threadId, messageId, '');

    const turn = startTurn({
      messageId,
      threadId,
      engine: 'server',
    });

    const onSettled = jest.fn();
    await controller.startStream(
      threadId,
      async () => {
        turn.markRequestStart();
        controller.markStreamError(threadId, 'server_error');
        controller.appendChunk(threadId, 'Error text');
      },
      { turn, onSettled }
    );

    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(onSettled.mock.calls[0][1].outcome).toBe('error');
    expect(getMessageMetrics(messageId)?.outcome).toBe('error');
  });

  it('finishes pruned pre-first-token abort as aborted instead of empty', async () => {
    const threadId = 'thread-pre-token-abort';
    const messageId = 'msg-pre-abort-1';
    seedDbThreadAndMessage(threadId, messageId, '');
    seedStoreThread(threadId, messageId, '');

    const turn = startTurn({
      messageId,
      threadId,
      engine: 'cloud',
      provider: 'openai',
      model: 'gpt-4o-mini',
    });

    const onSettled = jest.fn();
    const p = controller.startStream(
      threadId,
      async (signal) => {
        turn.markRequestStart();
        await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
      },
      { turn, onSettled }
    );

    await Promise.resolve();
    await controller.stopStream(threadId);
    await p;

    expect(onSettled).not.toHaveBeenCalled();
    expect(snapshot().counters[METRIC_NAMES.CHAT_TURN_EMPTY_RESPONSE]).toBeUndefined();
    expect(snapshot().counters[METRIC_NAMES.CLOUD_ABORT_COUNT]).toBe(1);
  });

  it('settles runServerStream as error when SSE emits an error event', async () => {
    const threadId = 'thread-sse-error-outcome';
    const messageId = 'msg-sse-err-1';
    seedDbThreadAndMessage(threadId, messageId, '');
    seedStoreThread(threadId, messageId, '');

    (globalThis as any).fetch = jest.fn().mockImplementation(() =>
      Promise.resolve({
        ok: true,
        body: {
          getReader() {
            let done = false;
            return {
              async read() {
                if (done) return { value: undefined, done: true };
                done = true;
                return {
                  value: new TextEncoder().encode('data: {"type": "error", "message": "boom"}\n\n'),
                  done: false,
                };
              },
            };
          },
        },
      })
    );

    const turn = startTurn({
      messageId,
      threadId,
      engine: 'server',
    });

    await runServerStream({
      apiUrl: 'https://api.example.com',
      apiKey: 'key',
      threadId,
      prompt: 'hi',
      agent: 'personal assistant',
      syncUserEntry: { id: `${threadId}-user`, role: 'user', content: 'hi' },
      setAuthRequired: jest.fn(),
      turn,
    });

    expect(getMessageMetrics(messageId)?.outcome).toBe('error');
  });

  it('sorts fresh-session turns ahead of older-session turns by createdAt even when monotonic settledAt is smaller', () => {
    const oldSessionTurn = {
      ...startTurn({ messageId: 'msg-old', threadId: 't1', engine: 'cloud' }).finish('completed'),
      settledAt: 90_000,
      createdAt: 1_700_000_000_000,
    };
    const newSessionTurn = {
      ...startTurn({ messageId: 'msg-new', threadId: 't1', engine: 'cloud' }).finish('completed'),
      settledAt: 150,
      createdAt: 1_700_000_060_000,
    };

    seedTurnMetrics([oldSessionTurn]);
    setTurnMetrics(newSessionTurn);

    expect(getRecentTurnMetrics().map((m) => m.messageId)).toEqual(['msg-new', 'msg-old']);
  });

  it('waits for pending WAL message write before saving turn metrics under foreign keys', async () => {
    const threadId = 'thread-wal-fk';
    const messageId = 'msg-wal-fk-1';
    await saveThread({ id: threadId, title: 'WAL Thread', updated_at: new Date().toISOString() });

    const metrics = startTurn({
      messageId,
      threadId,
      engine: 'server',
    }).finish('completed');

    const saveMsgPromise = saveMessage(threadId, {
      id: messageId,
      role: 'assistant',
      content: 'persisted via wal',
      created_at: new Date().toISOString(),
    });
    const saveMetricsPromise = saveTurnMetrics(metrics);

    await Promise.all([saveMsgPromise, saveMetricsPromise]);

    const loaded = await loadTurnMetricsForThread(threadId);
    expect(loaded).toHaveLength(1);
    expect(loaded[0].messageId).toBe(messageId);
  });

  it('cleans up turn metrics on deleteThread, truncateThreadHistory, and clearStore', async () => {
    const store = useChatStore.getState();
    store.createThread('Cleanup Thread', 't-clean');
    store.addMessage('t-clean', { id: 'u1', role: 'user', content: 'hi' });
    store.addMessage('t-clean', { id: 'a1', role: 'assistant', content: 'r1' });
    store.addMessage('t-clean', { id: 'u2', role: 'user', content: 'hi2' });
    store.addMessage('t-clean', { id: 'a2', role: 'assistant', content: 'r2' });

    setTurnMetrics(startTurn({ messageId: 'a1', threadId: 't-clean', engine: 'cloud' }).finish('completed'));
    setTurnMetrics(startTurn({ messageId: 'a2', threadId: 't-clean', engine: 'cloud' }).finish('completed'));

    await store.truncateThreadHistory('t-clean', 'u2');
    expect(getMessageMetrics('a1')).not.toBeNull();
    expect(getMessageMetrics('a2')).toBeNull();

    store.deleteThread('t-clean');
    expect(getMessageMetrics('a1')).toBeNull();

    setTurnMetrics(startTurn({ messageId: 'a3', threadId: 't-other', engine: 'cloud' }).finish('completed'));
    store.clearStore();
    expect(getMessageMetrics('a3')).toBeNull();
  });

  it('marks cloud error turns as error outcome on missing API key', async () => {
    const threadId = 'thread-cloud-err';
    const messageId = 'msg-cloud-err-1';
    seedDbThreadAndMessage(threadId, messageId, '');
    seedStoreThread(threadId, messageId, '');

    const turn = startTurn({
      messageId,
      threadId,
      engine: 'cloud',
      provider: 'openai',
      model: 'gpt-4o-mini',
    });

    await controller.startStream(
      threadId,
      async (signal) => {
        await streamCloudResponse({
          provider: 'openai',
          apiKey: '',
          model: 'gpt-4o-mini',
          messages: [{ role: 'user', content: 'hi' }],
          signal,
          turn,
          onToken: () => {},
          onDone: () => {},
          onError: (err) => {
            controller.appendChunk(threadId, err.message);
          },
        });
      },
      { turn }
    );

    const settled = getMessageMetrics(messageId);
    expect(settled?.outcome).toBe('error');
    expect(settled?.errorClass).toBe('auth');
  });

  it('records quickChatSync error outcome when local init fails', async () => {
    useConfigStore.setState({
      connectionMode: 'local',
      localModelName: 'Nonexistent-Missing-Model',
    });

    await sendQuickChatMessage('Hello quick chat');

    const msgs = useChatStore.getState().messages[QUICK_CHAT_THREAD_ID] || [];
    const assistant = msgs.find((m) => m.role === 'assistant');
    expect(assistant).toBeDefined();
    expect(assistant?.content).toContain('Local Model Error');

    const metrics = getMessageMetrics(assistant!.id);
    expect(metrics?.outcome).toBe('error');
    expect(metrics?.errorClass).toBe('local_init_error');
  });

  it('records quickChatSync local-mock engine when initializeLocalModel falls back to mock', async () => {
    await AsyncStorage.setItem(
      'local_model_downloaded_DeepSeek-R1 1.5B (GGUF)_path',
      'file:///models/mock-fallback.task'
    );
    useConfigStore.setState({
      connectionMode: 'local',
      localModelName: 'DeepSeek-R1 1.5B (GGUF)',
    });

    try {
      await sendQuickChatMessage('Say hello');

      const msgs = useChatStore.getState().messages[QUICK_CHAT_THREAD_ID] || [];
      const assistant = msgs.find((m) => m.role === 'assistant');
      expect(assistant).toBeDefined();

      const metrics = getMessageMetrics(assistant!.id);
      expect(metrics?.engine).toBe('local-mock');
      expect(metrics?.isSimulated).toBe(true);
      expect(metrics?.outcome).toBe('completed');
      expect(snapshot().stats[METRIC_NAMES.LOCAL_MODEL_LOAD_MS]).toBeUndefined();
    } finally {
      if (isLocalModelLoaded) {
        await unloadLocalModel();
      }
      await AsyncStorage.clear();
    }
  });

  it('records localLlm error outcome when streamLocalLlmResponse fails before loading', async () => {
    const threadId = 'thread-local-err';
    const messageId = 'msg-local-err-1';
    seedDbThreadAndMessage(threadId, messageId, '');
    seedStoreThread(threadId, messageId, '');

    if (isLocalModelLoaded) {
      await unloadLocalModel();
    }

    const turn = startTurn({
      messageId,
      threadId,
      engine: 'local-gguf',
    });

    await expect(
      controller.startStream(
        threadId,
        async (signal) => {
          try {
            const gen = streamLocalLlmResponse('hi', undefined, signal, { turn });
            await gen.next();
          } catch (err) {
            controller.appendChunk(threadId, (err as Error).message);
          }
        },
        { turn }
      )
    ).resolves.toBeUndefined();

    expect(getMessageMetrics(messageId)?.outcome).toBe('error');
    expect(getMessageMetrics(messageId)?.errorClass).toBe('local_not_loaded');
  });

  it('does not pollute LOCAL_MODEL_LOAD_MS on warm initializeLocalModel or count read as write in pruneTurnMetrics', async () => {
    await AsyncStorage.setItem(
      'local_model_downloaded_DeepSeek-R1 1.5B (GGUF)_path',
      'file:///models/warm.gguf'
    );
    useConfigStore.setState({ localModelName: 'DeepSeek-R1 1.5B (GGUF)' });

    const { NativeModules } = require('react-native');
    const origModule = NativeModules.GemmaReactNativeModule;
    try {
      await initializeLocalModel();
      await initializeLocalModel();
      expect(snapshot().stats[METRIC_NAMES.LOCAL_MODEL_LOAD_MS]).toBeUndefined();
    } finally {
      NativeModules.GemmaReactNativeModule = origModule;
      if (isLocalModelLoaded) {
        await unloadLocalModel();
      }
      await AsyncStorage.clear();
    }

    seedDbThreadAndMessage('t-prune-noop', 'm-prune-noop', 'ok');
    await saveTurnMetrics(
      startTurn({ messageId: 'm-prune-noop', threadId: 't-prune-noop', engine: 'server' }).finish(
        'completed'
      )
    );
    reset();
    const deleted = await pruneTurnMetrics(10);
    expect(deleted).toBe(0);
    expect(snapshot().counters[METRIC_NAMES.STORAGE_QUERY_COUNT]).toBe(1);
    expect(snapshot().counters[METRIC_NAMES.STORAGE_WRITE_COUNT]).toBeUndefined();

    const limited = await loadTurnMetricsForThread('t-prune-noop', 0);
    expect(limited).toEqual([]);
  });
});
