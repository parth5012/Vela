jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

const mockDbSelectRows: { execution: any[]; steps: any[]; shouldThrow: boolean } = {
  execution: [],
  steps: [],
  shouldThrow: false,
};

jest.mock('expo-task-manager', () => ({
  defineTask: jest.fn(),
}));

jest.mock('expo-background-task', () => ({
  BackgroundTaskResult: { Success: 1, Failed: 2 },
}));

jest.mock('expo-notifications', () => ({
  AndroidImportance: { NONE: 0, DEFAULT: 3, HIGH: 4, MAX: 5, LOW: 2 },
  AndroidNotificationPriority: { DEFAULT: 0, LOW: 1, HIGH: 2, MAX: 3 },
  setNotificationChannelAsync: jest.fn(async () => undefined),
  scheduleNotificationAsync: jest.fn(async () => 'scheduled-id'),
  cancelScheduledNotificationAsync: jest.fn(async () => undefined),
  dismissNotificationAsync: jest.fn(async () => undefined),
}));

jest.mock('../db/client', () => {
  let selectCall = 0;
  const mockDb = {
    select: jest.fn(() => ({
      from: jest.fn(() => ({
        where: jest.fn(() => {
          if (mockDbSelectRows.shouldThrow) {
            throw new Error('sqlite read error');
          }
          selectCall += 1;
          if (selectCall % 2 === 1) {
            return {
              limit: jest.fn(async () => mockDbSelectRows.execution),
            };
          }
          return Promise.resolve(mockDbSelectRows.steps);
        }),
      })),
    })),
    update: jest.fn(() => ({
      set: jest.fn(() => ({
        where: jest.fn(async () => undefined),
      })),
    })),
  };
  return {
    __esModule: true,
    db: mockDb,
    default: mockDb,
    expoDb: {},
    initializeDatabase: jest.fn(async () => {}),
    __resetSelectCall() {
      selectCall = 0;
    },
  };
});

jest.mock('../utils/localLlm', () => ({
  streamLocalLlmResponse: jest.fn(),
  initializeLocalModel: jest.fn(),
  isUsingMockFallback: jest.fn(() => false),
  getLocalLlmFallbackReason: jest.fn(() => null),
  isLocalModelLoaded: true,
}));

jest.mock('../utils/providers', () => ({
  streamCloudResponse: jest.fn(),
}));

import { reset, snapshot } from '../utils/metrics';
import { METRIC_NAMES } from '../utils/metricsCatalog';
import {
  useBrowserStore,
  handleWebViewLoadStart,
  handleWebViewLoadEnd,
  handleWebViewLoadError,
} from '../store/useBrowserStore';
import { InferenceForegroundService } from '../utils/inferenceService';
import useForegroundTaskStore from '../store/useForegroundTaskStore';
import * as TaskManager from 'expo-task-manager';
import '../utils/foregroundTaskRunner';
import { runTask } from '../utils/taskRunner';
import { useConfigStore } from '../store/useConfigStore';

const capturedForegroundTaskHandler: ((body: any) => Promise<number>) | null =
  ((TaskManager.defineTask as jest.Mock).mock.calls[0]?.[1] as
    | ((body: any) => Promise<number>)
    | undefined) ?? null;

describe('browser, inference, and task runner metrics', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    reset();
    jest.clearAllMocks();
    mockDbSelectRows.execution = [];
    mockDbSelectRows.steps = [];
    mockDbSelectRows.shouldThrow = false;
    jest.requireMock('../db/client').__resetSelectCall();
    useForegroundTaskStore.getState().dispatch({ type: 'RESET' });
    useBrowserStore.setState({
      currentUrl: 'about:blank',
      isLoading: false,
      pendingAction: null,
      aiStatus: null,
    });
    global.fetch = jest.fn();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    global.fetch = originalFetch;
  });

  describe('useBrowserStore load timing and error handling', () => {
    it('starts load timing for initial navigation even when currentUrl is about:blank, and ignores about:blank target', () => {
      let fakeNow = 1000;
      jest.spyOn(globalThis.performance, 'now').mockImplementation(() => fakeNow);

      handleWebViewLoadStart('about:blank');
      fakeNow = 1200;
      handleWebViewLoadEnd();
      expect(snapshot().stats[METRIC_NAMES.BROWSER_PAGE_LOAD_MS]).toBeUndefined();

      handleWebViewLoadStart('https://example.com');
      fakeNow = 1450;
      handleWebViewLoadEnd();
      expect(snapshot().stats[METRIC_NAMES.BROWSER_PAGE_LOAD_MS]).toMatchObject({
        count: 1,
        max: 250,
      });
    });

    it('handleWebViewLoadError clears stale load start time and resets loading cleanly', () => {
      let fakeNow = 500;
      jest.spyOn(globalThis.performance, 'now').mockImplementation(() => fakeNow);

      useBrowserStore.getState().navigate('https://broken.example.com');
      expect(useBrowserStore.getState().isLoading).toBe(true);

      fakeNow = 900;
      handleWebViewLoadError();
      expect(useBrowserStore.getState().isLoading).toBe(false);

      fakeNow = 1500;
      handleWebViewLoadEnd();
      expect(snapshot().stats[METRIC_NAMES.BROWSER_PAGE_LOAD_MS]).toBeUndefined();
    });
  });

  describe('InferenceForegroundService timing exclusion of ensureLoaded()', () => {
    it('measures LOCAL_TTFT_MS, LOCAL_TOTAL_MS, and generation throughput after ensureLoaded()', async () => {
      let fakeNow = 0;
      jest.spyOn(globalThis.performance, 'now').mockImplementation(() => fakeNow);

      const mockDriver = {
        init: jest.fn(async () => {
          fakeNow += 5000;
          return true;
        }),
        generate: jest.fn(async (_p, _s, onToken) => {
          fakeNow += 100; // inferStartMs -> firstTokenAt = 100ms
          onToken('abcd');
          fakeNow += 400; // firstTokenAt -> endMs = 400ms (total infer = 500ms)
          onToken('efgh');
          return { text: 'abcdefgh', tokenCount: 4 };
        }),
        unload: jest.fn(async () => undefined),
      };

      const service = new InferenceForegroundService({
        driver: mockDriver,
        notifications: {
          presentNotification: jest.fn(async () => undefined),
          cancelNotification: jest.fn(async () => undefined),
        },
      });

      const telemetry = await service.infer({
        requestId: 'req-timing',
        prompt: 'Hi',
        onToken: () => {},
      });

      expect(telemetry.loadTimeMs).toBe(5000);
      expect(telemetry.ttftMs).toBe(100);
      expect(telemetry.durationMs).toBe(500);
      expect(telemetry.tokensPerSec).toBe(10); // 4 tokens / 0.4s generation

      const snap = snapshot();
      expect(snap.stats[METRIC_NAMES.LOCAL_MODEL_LOAD_MS]).toMatchObject({ max: 5000 });
      expect(snap.stats[METRIC_NAMES.LOCAL_TTFT_MS]).toMatchObject({ max: 100 });
      expect(snap.stats[METRIC_NAMES.LOCAL_TOTAL_MS]).toMatchObject({ max: 500 });
      expect(snap.stats[METRIC_NAMES.LOCAL_TOKENS_PER_SEC]).toMatchObject({ max: 10 });
      expect(snap.stats[METRIC_NAMES.LOCAL_CHARS_PER_SEC]).toMatchObject({ max: 20 });
    });
  });

  describe('foregroundTaskRunner idle ticks and non-network errors', () => {
    it('skips TASK_RUN_COUNT and TASK_RUN_DURATION_MS on idle or missing-execution ticks', async () => {
      expect(capturedForegroundTaskHandler).not.toBeNull();
      if (!capturedForegroundTaskHandler) return;

      const res1 = await capturedForegroundTaskHandler({});
      expect(res1).toBe(1);
      expect(snapshot().counters[METRIC_NAMES.TASK_RUN_COUNT]).toBeUndefined();
      expect(snapshot().stats[METRIC_NAMES.TASK_RUN_DURATION_MS]).toBeUndefined();

      useForegroundTaskStore.getState().dispatch({
        type: 'START_PLANNING',
        execution_id: 'exec-missing',
        task_id: 't-1',
      });
      useForegroundTaskStore.getState().dispatch({
        type: 'START_RUNNING',
        execution_id: 'exec-missing',
        lastAction: 'Running',
      });
      mockDbSelectRows.execution = [];
      const res2 = await capturedForegroundTaskHandler({});
      expect(res2).toBe(1);
      expect(snapshot().counters[METRIC_NAMES.TASK_RUN_COUNT]).toBeUndefined();
      expect(snapshot().stats[METRIC_NAMES.TASK_RUN_DURATION_MS]).toBeUndefined();
    });

    it('does not increment NET_TASKS_ERRORS for TaskManager body errors or SQLite errors', async () => {
      if (!capturedForegroundTaskHandler) return;

      const errRes = await capturedForegroundTaskHandler({ error: { message: 'task failed' } });
      expect(errRes).toBe(2);
      expect(snapshot().counters[METRIC_NAMES.NET_TASKS_ERRORS]).toBeUndefined();

      useForegroundTaskStore.getState().dispatch({
        type: 'START_PLANNING',
        execution_id: 'exec-db-err',
        task_id: 't-1',
      });
      useForegroundTaskStore.getState().dispatch({
        type: 'START_RUNNING',
        execution_id: 'exec-db-err',
        lastAction: 'Running',
      });
      mockDbSelectRows.shouldThrow = true;
      const dbErrRes = await capturedForegroundTaskHandler({});
      expect(dbErrRes).toBe(2);
      expect(snapshot().counters[METRIC_NAMES.NET_TASKS_ERRORS]).toBeUndefined();
      expect(snapshot().stats[METRIC_NAMES.TASK_RUN_DURATION_MS]?.count).toBe(1);
    });

    it('records TASK_RUN_COUNT and TASK_RUN_DURATION_MS when active execution runs', async () => {
      if (!capturedForegroundTaskHandler) return;

      useForegroundTaskStore.getState().dispatch({
        type: 'START_PLANNING',
        execution_id: 'exec-ok',
        task_id: 't-1',
      });
      useForegroundTaskStore.getState().dispatch({
        type: 'START_RUNNING',
        execution_id: 'exec-ok',
        lastAction: 'Step 1',
      });
      mockDbSelectRows.execution = [{ id: 'exec-ok', current_step_index: 0, last_action: 'Step 1' }];
      mockDbSelectRows.steps = [{ id: 's-1' }];

      const res = await capturedForegroundTaskHandler({});
      expect(res).toBe(1);
      expect(snapshot().counters[METRIC_NAMES.TASK_RUN_COUNT]).toBe(1);
      expect(snapshot().stats[METRIC_NAMES.TASK_RUN_DURATION_MS]?.count).toBe(1);
    });
  });

  describe('taskRunner NET_TASKS_ERRORS selectivity', () => {
    const task = { id: 't-1', title: 'Task', task_prompt: 'Hello' };

    it('does not increment NET_TASKS_ERRORS for local errors or JSON parse errors', async () => {
      useConfigStore.setState({
        connectionMode: 'local',
        localModelName: '',
        apiUrl: 'https://api.vela.test',
        apiKey: 'test-key',
      });

      await expect(runTask(task, 'local')).rejects.toThrow('no local model configured');
      expect(snapshot().counters[METRIC_NAMES.NET_TASKS_ERRORS]).toBeUndefined();

      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        json: async () => {
          throw new SyntaxError('Unexpected token');
        },
      });
      await expect(runTask(task, 'server')).rejects.toThrow('Unexpected token');
      expect(snapshot().counters[METRIC_NAMES.NET_TASKS_ERRORS]).toBeUndefined();
    });

    it('increments NET_TASKS_ERRORS for HTTP errors and fetch network rejections', async () => {
      useConfigStore.setState({
        apiUrl: 'https://api.vela.test',
        apiKey: 'test-key',
      });

      (global.fetch as jest.Mock).mockResolvedValueOnce({ ok: false, status: 503 });
      await expect(runTask(task, 'server')).rejects.toThrow('HTTP Error: 503');
      expect(snapshot().counters[METRIC_NAMES.NET_TASKS_ERRORS]).toBe(1);

      (global.fetch as jest.Mock).mockRejectedValueOnce(new TypeError('Network request failed'));
      await expect(runTask(task, 'server')).rejects.toThrow('Network request failed');
      expect(snapshot().counters[METRIC_NAMES.NET_TASKS_ERRORS]).toBe(2);
    });
  });
});
