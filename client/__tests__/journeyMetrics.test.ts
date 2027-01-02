jest.mock('../db/client', () => {
  const { createMemoryDbClientModule } = require('./helpers/memoryDb');
  return createMemoryDbClientModule();
});

jest.mock('expo-file-system', () => ({
  documentDirectory: null,
  getInfoAsync: jest.fn(async () => ({ exists: false })),
}));

jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: 'file:///documents/',
  cacheDirectory: 'file:///cache/',
  getInfoAsync: jest.fn(async () => ({ exists: true, size: 1024 })),
  makeDirectoryAsync: jest.fn(async () => undefined),
  writeAsStringAsync: jest.fn(async () => undefined),
  deleteAsync: jest.fn(async () => undefined),
  copyAsync: jest.fn(async () => undefined),
  EncodingType: { UTF8: 'utf8', Base64: 'base64' },
}));

jest.mock('expo-document-picker', () => ({
  getDocumentAsync: jest.fn(async () => ({
    canceled: false,
    assets: [
      { uri: 'file:///picked.jpg', name: 'picked.jpg', size: 5000, mimeType: 'image/jpeg' },
    ],
  })),
}));

jest.mock('../utils/imageCompression', () => ({
  ALLOWED_MIME_TYPES: ['image/jpeg', 'image/png', 'image/webp'],
  compressImage: jest.fn(async (uri: string) => ({
    uri,
    originalUri: uri,
    width: 800,
    height: 600,
    size: 1234,
    mimeType: 'image/jpeg',
  })),
}));

jest.mock('stable-diffusion', () => ({
  __esModule: true,
  default: {
    initializeModel: jest.fn(async () => true),
    generateImage: jest.fn(async () => 'file:///documents/generated-images/native.png'),
  },
}));

jest.mock('../utils/localLlm', () => ({
  streamLocalLlmResponse: jest.fn(),
  initializeLocalModel: jest.fn(async () => undefined),
  isLocalModelLoaded: true,
  isUsingMockFallback: jest.fn(() => false),
  getLocalLlmFallbackReason: jest.fn(() => null),
}));

jest.mock('../utils/providers', () => ({
  streamCloudResponse: jest.fn(),
}));

jest.mock('expo-task-manager', () => ({
  defineTask: jest.fn(),
}));

jest.mock('expo-background-task', () => ({
  BackgroundTaskResult: { Success: 1, Failed: 2 },
}));

import AsyncStorage from '@react-native-async-storage/async-storage';
import { db } from '../db/client';
import {
  deleteThreadLocal,
  isToolMarked,
  loadMessages,
  markToolExecuted,
  queueMessageForSync,
  saveThread,
} from '../db/chatRepository';
import {
  loadCheckins,
  loadUnsyncedCheckins,
  markCheckinSynced,
  saveCheckinLocal,
} from '../db/checkinRepository';
import { syncDatabase, syncStandaloneDataToBackend } from '../utils/syncManager';
import { flushPendingMessages, getPendingQueueCount, refreshPendingQueueCount } from '../utils/offlineSync';
import { runTask } from '../utils/taskRunner';
import {
  markInterruptedOnStartup,
  pauseForApproval,
  resumeForegroundTask,
} from '../utils/foregroundTaskRunner';
import { finalizeRecording } from '../utils/transcription/voiceInputFlow';
import { pickChatImages, uploadChatAttachment } from '../utils/chatAttachments';
import {
  generateSDImage,
  initializeSDModel,
  resetSdState,
  SD_DEFAULT_MODEL_NAME,
  SD_MODEL_STORAGE_PREFIX,
} from '../utils/stableDiffusion';
import { useChatStore } from '../store/useChatStore';
import { useConfigStore } from '../store/useConfigStore';
import useForegroundTaskStore from '../store/useForegroundTaskStore';
import { useOfflineStore } from '../store/useOfflineStore';
import { reset as resetMetrics, snapshot } from '../utils/metrics';
import { ALL_METRIC_NAMES, METRIC_NAMES } from '../utils/metricsCatalog';
import {
  STORAGE_QUERY_COUNT_METRIC,
  STORAGE_QUERY_DURATION_METRIC,
  STORAGE_WRITE_COUNT_METRIC,
  STORAGE_WRITE_DURATION_METRIC,
} from '../utils/storageMetrics';

const sqlite = jest.requireMock('../db/client').__sqlite as {
  exec(sql: string): void;
  prepare(sql: string): {
    get(...params: any[]): any;
    all(...params: any[]): any[];
    run(...params: any[]): any;
  };
};

const defineTaskMock = jest.requireMock('expo-task-manager').defineTask as jest.Mock;
const runForegroundTask = defineTaskMock.mock.calls[0][1] as (body: any) => Promise<number>;

const THREAD_TIME = '2026-12-20T10:00:00.000Z';

function tableCount(table: string): number {
  const row = sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get();
  return Number(row.n);
}

function stat(name: string) {
  return snapshot().stats[name];
}

function counterValue(name: string): number | undefined {
  return snapshot().counters[name];
}

function sampleValues(name: string): number[] {
  return snapshot()
    .samples.filter((sample) => sample.name === name)
    .map((sample) => sample.value);
}

function expectRegisteredSamples(): void {
  const snap = snapshot();
  expect(snap.samples.length).toBeGreaterThan(0);
  for (const sample of snap.samples) {
    expect(ALL_METRIC_NAMES).toContain(sample.name);
    expect(Number.isFinite(sample.value)).toBe(true);
    expect(sample.value).toBeGreaterThanOrEqual(0);
  }
}

let clockValue = 0;
let clockSpy: jest.SpyInstance<number, []>;

beforeEach(async () => {
  clockValue = 0;
  clockSpy = jest.spyOn(globalThis.performance, 'now').mockImplementation(() => {
    clockValue += 5;
    return clockValue;
  });
  resetMetrics();
  await AsyncStorage.clear();
  sqlite.exec('DELETE FROM operation_log');
  sqlite.exec('DELETE FROM messages');
  sqlite.exec('DELETE FROM threads');
  sqlite.exec('DELETE FROM check_ins');
  sqlite.exec('DELETE FROM task_step_executions');
  sqlite.exec('DELETE FROM task_executions');
  sqlite.exec('DELETE FROM tasks');
  sqlite
    .prepare(
      'INSERT INTO tasks (id, title, recurrence_rule, task_prompt, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
    )
    .run('task-1', 'Task', 'daily', 'Do it', 1, 1);
  useChatStore.setState({ threads: [], activeThreadId: null, messages: {} });
  useOfflineStore.getState().reset();
  useForegroundTaskStore.getState().dispatch({ type: 'RESET' });
  resetSdState();
  globalThis.fetch = jest.fn();
});

afterEach(() => {
  clockSpy.mockRestore();
});

describe('journey metric registry integrity', () => {
  it('uses only metric names registered in the catalog', () => {
    const journeyMetrics = [
      METRIC_NAMES.STORAGE_QUERY_COUNT,
      METRIC_NAMES.STORAGE_QUERY_DURATION,
      METRIC_NAMES.STORAGE_WRITE_COUNT,
      METRIC_NAMES.STORAGE_WRITE_DURATION,
      METRIC_NAMES.SYNC_QUEUE_DEPTH,
      METRIC_NAMES.SYNC_QUEUE_OLDEST_AGE_MS,
      METRIC_NAMES.SYNC_PUSH_DURATION_MS,
      METRIC_NAMES.SYNC_PULL_DURATION_MS,
      METRIC_NAMES.NET_SYNC_ERRORS,
      METRIC_NAMES.TASK_RUN_DURATION_MS,
      METRIC_NAMES.TASK_RUN_COUNT,
      METRIC_NAMES.NET_TASKS_ERRORS,
      METRIC_NAMES.VOICE_TRANSCRIBE_MS,
      METRIC_NAMES.ATTACH_COMPRESS_MS,
      METRIC_NAMES.ATTACH_UPLOAD_MS,
      METRIC_NAMES.IMG_GENERATE_MS,
      METRIC_NAMES.LOCAL_MODEL_LOAD_MS,
    ];
    for (const name of journeyMetrics) {
      expect(ALL_METRIC_NAMES).toContain(name);
    }
  });
});

describe('chatRepository storage journey', () => {
  it('records write and query metrics for save, queue, load and thread deletion', async () => {
    await saveThread({ id: 'thread-1', title: 'Thread', updated_at: THREAD_TIME });
    await queueMessageForSync('thread-1', {
      id: 'msg-1',
      role: 'user',
      content: 'hello',
      created_at: THREAD_TIME,
    });

    const queryBefore = counterValue(STORAGE_QUERY_COUNT_METRIC) ?? 0;
    await loadMessages('thread-1');
    expect((counterValue(STORAGE_QUERY_COUNT_METRIC) ?? 0) - queryBefore).toBe(1);

    await deleteThreadLocal('thread-1');

    expect(counterValue(STORAGE_WRITE_COUNT_METRIC)).toBe(3);
    expect(stat(STORAGE_WRITE_DURATION_METRIC)?.count).toBe(3);
    expect(stat(STORAGE_QUERY_DURATION_METRIC)?.count).toBe(1);
    expect(tableCount('threads')).toBe(0);
    expect(tableCount('messages')).toBe(0);
    expect(tableCount('operation_log')).toBe(0);
    expectRegisteredSamples();
  });

  it('keeps loadMessages to exactly one instrumented query', async () => {
    await saveThread({ id: 'thread-1', title: 'Thread', updated_at: THREAD_TIME });
    resetMetrics();

    await loadMessages('thread-1');

    expect(counterValue(STORAGE_QUERY_COUNT_METRIC)).toBe(1);
    expect(stat(STORAGE_QUERY_DURATION_METRIC)?.count).toBe(1);
    expect(sampleValues(STORAGE_QUERY_DURATION_METRIC)).toHaveLength(1);
  });

  it('enforces PRAGMA foreign_keys = ON on SQLite harness', () => {
    const row = sqlite.prepare('PRAGMA foreign_keys').get();
    expect(Number(row.foreign_keys)).toBe(1);
  });

  it('instruments isToolMarked and markToolExecuted', async () => {
    resetMetrics();
    await markToolExecuted('msg-tool-1_0');
    await isToolMarked('msg-tool-1_0');

    expect(counterValue(STORAGE_WRITE_COUNT_METRIC)).toBe(1);
    expect(counterValue(STORAGE_QUERY_COUNT_METRIC)).toBe(1);
  });
});

describe('checkinRepository storage journey', () => {
  it('records reads and writes across save, load and sync mark', async () => {
    await saveCheckinLocal({ date: '2026-12-20', mood: 4, energy: 3 });
    await loadCheckins(10);
    await loadUnsyncedCheckins();
    await markCheckinSynced('checkin-2026-12-20');

    expect(counterValue(STORAGE_WRITE_COUNT_METRIC)).toBe(2);
    expect(stat(STORAGE_WRITE_DURATION_METRIC)?.count).toBe(2);
    expect(counterValue(STORAGE_QUERY_COUNT_METRIC)).toBe(2);
    expect(stat(STORAGE_QUERY_DURATION_METRIC)?.count).toBe(2);
    expectRegisteredSamples();
  });

  it('records nothing when validation rejects before touching the db', async () => {
    await expect(
      saveCheckinLocal({ date: '2026-12-20', mood: 0, energy: 3 })
    ).rejects.toThrow(RangeError);

    expect(counterValue(STORAGE_WRITE_COUNT_METRIC)).toBeUndefined();
    expect(stat(STORAGE_WRITE_DURATION_METRIC)).toBeUndefined();
  });
});

describe('syncManager journey', () => {
  it('records pull, push and queue depth for a successful sync', async () => {
    await saveThread({ id: 'thread-1', title: 'Thread', updated_at: THREAD_TIME });
    await queueMessageForSync('thread-1', {
      id: 'msg-1',
      role: 'user',
      content: 'pending',
      created_at: THREAD_TIME,
    });
    resetMetrics();

    (globalThis.fetch as jest.Mock)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ operations: [], cursor: 'cursor-1', has_more: false }),
      })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ accepted: ['msg-1'] }) });

    await syncDatabase('https://api.vela.run', 'test-key');

    expect(stat(METRIC_NAMES.SYNC_PULL_DURATION_MS)?.count).toBe(1);
    expect(stat(METRIC_NAMES.SYNC_PUSH_DURATION_MS)?.count).toBe(1);
    expect(stat(METRIC_NAMES.SYNC_QUEUE_DEPTH)?.max).toBe(1);
    expect(counterValue(METRIC_NAMES.NET_SYNC_ERRORS)).toBeUndefined();
    expect(counterValue(METRIC_NAMES.NET_DAILY_SUMMARY)).toBeGreaterThanOrEqual(2);
    expect(tableCount('operation_log')).toBe(0);
    expectRegisteredSamples();
  });

  it('records a failure and pull duration but no fabricated push duration when pull fails', async () => {
    (globalThis.fetch as jest.Mock).mockResolvedValueOnce({ ok: false, status: 503 });

    await expect(syncDatabase('https://api.vela.run', 'test-key')).rejects.toThrow(
      'Sync pull failed with status 503'
    );

    expect(counterValue(METRIC_NAMES.NET_SYNC_ERRORS)).toBe(1);
    expect(stat(METRIC_NAMES.SYNC_PULL_DURATION_MS)?.count).toBe(1);
    expect(stat(METRIC_NAMES.SYNC_PUSH_DURATION_MS)).toBeUndefined();
    expectRegisteredSamples();
  });

  it('records standalone sync push duration and clears pending messages in syncStandaloneDataToBackend', async () => {
    await saveThread({ id: 'thread-sa', title: 'Standalone', updated_at: THREAD_TIME });
    sqlite
      .prepare(
        'INSERT INTO messages (id, conversation_id, role, content, provider, created_at, pending, server_id) VALUES (?, ?, ?, ?, ?, ?, 1, NULL)'
      )
      .run('msg-sa-1', 'thread-sa', 'user', 'offline msg', 'local', Date.now());
    resetMetrics();

    (globalThis.fetch as jest.Mock)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ operations: [], cursor: 'cursor-sa', has_more: false }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ accepted: ['msg-sa-1'] }),
      });

    const result = await syncStandaloneDataToBackend('https://api.vela.run', 'test-key');

    expect(result).toEqual({ pushedCount: 1, success: true });
    expect(stat(METRIC_NAMES.SYNC_PULL_DURATION_MS)?.count).toBe(1);
    expect(stat(METRIC_NAMES.SYNC_PUSH_DURATION_MS)?.count).toBeGreaterThanOrEqual(1);
    expect(counterValue(METRIC_NAMES.NET_SYNC_ERRORS)).toBeUndefined();
  });
});

describe('offlineSync queue journey', () => {
  it('records queue depth and oldest pending age from one queue read', async () => {
    const oldestCreatedAt = Date.now() - 60_000;
    sqlite
      .prepare(
        'INSERT INTO operation_log (id, type, conversation_id, payload, created_at) VALUES (?, ?, ?, ?, ?)'
      )
      .run('op-old', 'message', 'conv-1', '{}', oldestCreatedAt);

    const count = await refreshPendingQueueCount();

    expect(count).toBe(1);
    expect(stat(METRIC_NAMES.SYNC_QUEUE_DEPTH)?.max).toBe(1);
    expect(stat(METRIC_NAMES.SYNC_QUEUE_OLDEST_AGE_MS)?.max).toBeGreaterThanOrEqual(59_000);
    expect(useOfflineStore.getState().pendingQueueCount).toBe(1);
    expectRegisteredSamples();
  });

  it('records a measured zero depth but no age on an empty queue', async () => {
    const count = await getPendingQueueCount();

    expect(count).toBe(0);
    expect(stat(METRIC_NAMES.SYNC_QUEUE_DEPTH)?.max).toBe(0);
    expect(stat(METRIC_NAMES.SYNC_QUEUE_OLDEST_AGE_MS)).toBeUndefined();
  });

  it('flushes pending messages and updates offline sync state via flushPendingMessages', async () => {
    await saveThread({ id: 'thread-flush', title: 'Flush', updated_at: THREAD_TIME });
    await queueMessageForSync('thread-flush', {
      id: 'msg-flush-1',
      role: 'user',
      content: 'queued',
      created_at: THREAD_TIME,
    });
    useConfigStore.setState({
      connectionMode: 'server',
      apiUrl: 'https://api.vela.run',
      apiKey: 'test-key',
    });
    useOfflineStore.setState({ isOnline: true, isBackendReachable: true });
    (globalThis.fetch as jest.Mock)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ operations: [], cursor: 'c-flush', has_more: false }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ accepted: ['msg-flush-1'] }),
      });
    resetMetrics();

    await flushPendingMessages();

    expect(tableCount('operation_log')).toBe(0);
    expect(useOfflineStore.getState().pendingQueueCount).toBe(0);
    expect(useOfflineStore.getState().syncState).toBe('online');
  });
});

describe('taskRunner journey', () => {
  const task = { id: 'task-1', title: 'Task', task_prompt: 'Do it' };

  it('records run count and duration for a successful server run', async () => {
    useConfigStore.setState({ connectionMode: 'server', apiUrl: 'https://api.vela.test', apiKey: 'key' });
    (globalThis.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ status: 'success', output: 'done' }),
    });
    resetMetrics();

    await expect(runTask(task, 'server')).resolves.toBe('done');

    expect(counterValue(METRIC_NAMES.TASK_RUN_COUNT)).toBe(1);
    expect(stat(METRIC_NAMES.TASK_RUN_DURATION_MS)?.count).toBe(1);
    expect(counterValue(METRIC_NAMES.NET_TASKS_ERRORS)).toBeUndefined();
    expectRegisteredSamples();
  });

  it('records a failure counter and duration when the server rejects', async () => {
    useConfigStore.setState({ connectionMode: 'server', apiUrl: 'https://api.vela.test', apiKey: 'key' });
    (globalThis.fetch as jest.Mock).mockResolvedValueOnce({ ok: false, status: 500 });
    resetMetrics();

    await expect(runTask(task, 'server')).rejects.toThrow('HTTP Error: 500');

    expect(counterValue(METRIC_NAMES.TASK_RUN_COUNT)).toBe(1);
    expect(counterValue(METRIC_NAMES.NET_TASKS_ERRORS)).toBe(1);
    expect(stat(METRIC_NAMES.TASK_RUN_DURATION_MS)?.count).toBe(1);
  });

  it('records honestly when local mode is unconfigured', async () => {
    useConfigStore.setState({ localModelName: '' });
    resetMetrics();

    await expect(runTask(task, 'local')).rejects.toThrow('no local model configured');

    expect(counterValue(METRIC_NAMES.TASK_RUN_COUNT)).toBe(1);
    expect(counterValue(METRIC_NAMES.NET_TASKS_ERRORS)).toBeUndefined();
    expect(stat(METRIC_NAMES.TASK_RUN_DURATION_MS)?.count).toBe(1);
  });
});

describe('foregroundTaskRunner journey', () => {
  function seedExecution(): void {
    sqlite
      .prepare(
        'INSERT INTO task_executions (id, task_id, status, current_step_index, started_at) VALUES (?, ?, ?, ?, ?)'
      )
      .run('exec-1', 'task-1', 'running', 0, 1);
    sqlite
      .prepare(
        'INSERT INTO task_step_executions (id, execution_id, step_index, status, started_at) VALUES (?, ?, ?, ?, ?)'
      )
      .run('step-1', 'exec-1', 0, 'running', 1);
    useForegroundTaskStore.getState().dispatch({
      type: 'START_PLANNING',
      execution_id: 'exec-1',
      task_id: 'task-1',
    });
    useForegroundTaskStore.getState().dispatch({
      type: 'START_RUNNING',
      execution_id: 'exec-1',
      lastAction: 'Step 1',
    });
  }

  it('records run count and duration for a foreground step', async () => {
    seedExecution();
    resetMetrics();

    await expect(runForegroundTask({})).resolves.toBe(1);

    expect(counterValue(METRIC_NAMES.TASK_RUN_COUNT)).toBe(1);
    expect(stat(METRIC_NAMES.TASK_RUN_DURATION_MS)?.count).toBe(1);
    expect(counterValue(METRIC_NAMES.NET_TASKS_ERRORS)).toBeUndefined();
    expectRegisteredSamples();
  });

  it('records a failure without a fabricated duration when the task never runs', async () => {
    resetMetrics();

    await expect(runForegroundTask({ error: { message: 'boom' } })).resolves.toBe(2);

    expect(counterValue(METRIC_NAMES.NET_TASKS_ERRORS)).toBeUndefined();
    expect(stat(METRIC_NAMES.TASK_RUN_DURATION_MS)).toBeUndefined();
  });

  it('records duration and failure when the handler throws', async () => {
    seedExecution();
    const selectSpy = jest.spyOn(db, 'select').mockImplementationOnce(() => {
      throw new Error('db unavailable');
    });
    resetMetrics();

    try {
      await expect(runForegroundTask({})).resolves.toBe(2);
    } finally {
      selectSpy.mockRestore();
    }

    expect(counterValue(METRIC_NAMES.NET_TASKS_ERRORS)).toBeUndefined();
    expect(stat(METRIC_NAMES.TASK_RUN_DURATION_MS)?.count).toBe(1);
  });

  it('keeps lifecycle helpers working without metric side effects', async () => {
    sqlite
      .prepare(
        'INSERT INTO task_executions (id, task_id, status, current_step_index, started_at) VALUES (?, ?, ?, ?, ?)'
      )
      .run('exec-2', 'task-1', 'running', 0, 1);
    useForegroundTaskStore.getState().dispatch({
      type: 'START_PLANNING',
      execution_id: 'exec-2',
      task_id: 'task-1',
    });
    useForegroundTaskStore.getState().dispatch({
      type: 'START_RUNNING',
      execution_id: 'exec-2',
      lastAction: 'Step',
    });
    resetMetrics();

    await pauseForApproval('exec-2', 'Approve');
    await resumeForegroundTask('exec-2');
    await markInterruptedOnStartup();

    expect(snapshot().samples).toHaveLength(0);
  });
});

describe('voiceInputFlow journey', () => {
  function baseDeps(overrides: Record<string, unknown> = {}) {
    return {
      transcriber: {
        id: 'test',
        isAvailable: async () => true,
        start: async () => undefined,
        stop: async () => ({ text: 'hello' }),
        cancel: async () => undefined,
      },
      cloudTranscribe: jest.fn(async () => 'cloud'),
      providerSlug: 'openai',
      requestConsent: async () => true,
      ...overrides,
    } as any;
  }

  it('records voice transcription duration on the on-device path', async () => {
    const result = await finalizeRecording(baseDeps());

    expect(result).toMatchObject({ text: 'hello', source: 'on-device' });
    expect(stat(METRIC_NAMES.VOICE_TRANSCRIBE_MS)?.count).toBe(1);
    expect(stat(METRIC_NAMES.VOICE_TRANSCRIBE_MS)?.max).toBeGreaterThan(0);
    expectRegisteredSamples();
  });

  it('still records and resolves when the transcriber and cloud fallback are unavailable', async () => {
    const result = await finalizeRecording(
      baseDeps({
        transcriber: {
          id: 'broken',
          isAvailable: async () => false,
          start: async () => undefined,
          stop: async () => {
            throw new Error('recognizer crashed');
          },
          cancel: async () => undefined,
        },
        providerSlug: 'gemini',
      })
    );

    expect(result.source).toBe('none');
    expect(stat(METRIC_NAMES.VOICE_TRANSCRIBE_MS)?.count).toBe(1);
  });
});

describe('chatAttachments journey', () => {
  it('records compression duration when picking images', async () => {
    const files = await pickChatImages(2);

    expect(files).toHaveLength(1);
    expect(stat(METRIC_NAMES.ATTACH_COMPRESS_MS)?.count).toBe(1);
    expect(stat(METRIC_NAMES.ATTACH_COMPRESS_MS)?.max).toBeGreaterThan(0);
    expectRegisteredSamples();
  });

  it('records upload duration on a successful attachment upload', async () => {
    (globalThis.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        id: 'att-1',
        storage_path: 'thread/msg/att-1.jpg',
        mime_type: 'image/jpeg',
        file_size: 100,
        url: 'https://cdn/att-1.jpg',
      }),
    });

    const attachment = await uploadChatAttachment({
      apiUrl: 'https://api.vela.local',
      apiKey: 'key',
      threadId: 'thread-1',
      messageId: 'msg-1',
      fileUri: 'file:///img.jpg',
      mimeType: 'image/jpeg',
    });

    expect(attachment.id).toBe('att-1');
    expect(stat(METRIC_NAMES.ATTACH_UPLOAD_MS)?.count).toBe(1);
    expectRegisteredSamples();
  });

  it('records the upload duration even when the server rejects the upload', async () => {
    (globalThis.fetch as jest.Mock).mockResolvedValueOnce({
      ok: false,
      status: 413,
      text: async () => 'too large',
    });

    await expect(
      uploadChatAttachment({
        apiUrl: 'https://api.vela.local',
        apiKey: 'key',
        threadId: 'thread-1',
        messageId: 'msg-1',
        fileUri: 'file:///img.jpg',
        mimeType: 'image/jpeg',
      })
    ).rejects.toThrow('Upload failed (413)');

    expect(stat(METRIC_NAMES.ATTACH_UPLOAD_MS)?.count).toBe(1);
  });
});

describe('stableDiffusion journey', () => {
  it('records model load duration when the native module initializes', async () => {
    await AsyncStorage.setItem(
      `${SD_MODEL_STORAGE_PREFIX}${SD_DEFAULT_MODEL_NAME}_path`,
      'file:///models/sd.gguf'
    );
    resetSdState();
    resetMetrics();

    await initializeSDModel();

    expect(stat(METRIC_NAMES.LOCAL_MODEL_LOAD_MS)?.count).toBe(1);
    expectRegisteredSamples();
  });

  it('records image generation duration and does not record a rejected concurrent run', async () => {
    await AsyncStorage.setItem(
      `${SD_MODEL_STORAGE_PREFIX}${SD_DEFAULT_MODEL_NAME}_path`,
      'file:///models/sd.gguf'
    );
    resetSdState();
    resetMetrics();

    const first = generateSDImage('first', '', 2);
    await expect(generateSDImage('second', '', 2)).rejects.toThrow('already running');
    await first;

    expect(stat(METRIC_NAMES.IMG_GENERATE_MS)?.count).toBe(1);
    expect(stat(METRIC_NAMES.IMG_GENERATE_MS)?.max).toBeGreaterThan(0);
  });
});
