import * as TaskManager from 'expo-task-manager';
import * as BackgroundTask from 'expo-background-task';
import { inArray } from 'drizzle-orm';
import { useConfigStore, clearConfigRehydrationFailure } from '../../store/useConfigStore';
import { taskRuns } from '../../db/schema';

jest.mock('drizzle-orm', () => {
  const actual = jest.requireActual('drizzle-orm');
  return {
    ...actual,
    inArray: jest.fn((...args: any[]) => actual.inArray(...args)),
  };
});
import {
  VELA_BACKGROUND_TASK,
  executeVelaBackgroundTask,
  registerVelaBackgroundTask,
  pruneTaskRuns,
} from '../backgroundTasks';
import * as taskRunner from '../taskRunner';
import * as checkinScheduler from '../checkinScheduler';

const initialDefineTaskCalls = (TaskManager.defineTask as jest.Mock).mock.calls.slice();

jest.mock('expo-task-manager', () => ({
  defineTask: jest.fn(),
  isTaskRegisteredAsync: jest.fn(async () => false),
}));

jest.mock('expo-background-task', () => ({
  BackgroundTaskResult: {
    Success: 1,
    Failed: 2,
  },
  registerTaskAsync: jest.fn(async () => undefined),
  unregisterTaskAsync: jest.fn(async () => undefined),
}));

const mockTaskRunsInsert = jest.fn();
const mockTaskRunsUpdate = jest.fn();
const mockTasksUpdate = jest.fn();
const mockTaskRunsSelect = jest.fn();
const mockTaskRunsDelete = jest.fn();
let mockActiveTasks: any[] = [];
let mockTaskRunsList: any[] = [];

jest.mock('../../db/client', () => {
  const mockDb = {
    select: jest.fn(() => ({
      from: jest.fn((table?: any) => ({
        where: jest.fn(async () => {
          const { taskRuns: mockTaskRunsTable } = require('../../db/schema');
          if (table === mockTaskRunsTable) {
            mockTaskRunsSelect();
            return mockTaskRunsList;
          }
          return mockActiveTasks;
        }),
      })),
    })),
    insert: jest.fn(() => ({
      values: jest.fn(async (vals: any) => {
        mockTaskRunsInsert(vals);
      }),
    })),
    update: jest.fn(() => ({
      set: jest.fn((updates: any) => ({
        where: jest.fn(async () => {
          if (updates?.next_run !== undefined || updates?.last_run !== undefined) {
            mockTasksUpdate(updates);
          } else if (updates?.status) {
            mockTaskRunsUpdate(updates);
          }
        }),
      })),
    })),
    delete: jest.fn((table?: any) => ({
      where: jest.fn(async (expr: any) => {
        const { taskRuns: mockTaskRunsTable } = require('../../db/schema');
        if (table === mockTaskRunsTable) {
          mockTaskRunsDelete(expr);
        }
      }),
    })),
  };

  return {
    __esModule: true,
    db: mockDb,
    default: mockDb,
    expoDb: {},
    initializeDatabase: jest.fn(async () => {}),
  };
});

jest.mock('../taskRunner', () => ({
  runTask: jest.fn(),
  resolveTaskMode: jest.fn(),
}));

jest.mock('../checkinScheduler', () => ({
  isCheckinSchedulerTask: jest.fn(() => false),
  gateCheckinTask: jest.fn(),
  presentCheckinNotification: jest.fn(),
  NUDGE_TASK_ID: 'vela-nudge',
}));

describe('backgroundTasks scheduler (wayfinder #363)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockTaskRunsInsert.mockClear();
    mockTaskRunsUpdate.mockClear();
    mockTasksUpdate.mockClear();
    mockTaskRunsSelect.mockClear();
    mockTaskRunsDelete.mockClear();
    mockActiveTasks = [];
    mockTaskRunsList = [];

    // Explicitly unset backend server credentials (simulating pure standalone mode)
    clearConfigRehydrationFailure();
    useConfigStore.setState({
      apiUrl: '',
      apiKey: '',
      connectionMode: 'local',
      localModelName: 'Needle-3 (20-layer)',
    });
  });

  it('registers background task handler with TaskManager', () => {
    expect(initialDefineTaskCalls).toContainEqual([
      VELA_BACKGROUND_TASK,
      executeVelaBackgroundTask,
    ]);
  });

  it('registers background task with 15-minute minimum interval', async () => {
    (TaskManager.isTaskRegisteredAsync as jest.Mock).mockResolvedValueOnce(false);
    await registerVelaBackgroundTask();
    expect(BackgroundTask.registerTaskAsync).toHaveBeenCalledWith(
      VELA_BACKGROUND_TASK,
      { minimumInterval: 15 }
    );
  });

  it('executes due tasks when apiUrl and apiKey are completely unset (no credential gate short-circuit)', async () => {
    const dueTask = {
      id: 'task-standalone-1',
      title: 'Local Standalone Task',
      description: 'Runs offline',
      status: 'active',
      recurrence_rule: '24h',
      linked_agent: 'personal assistant',
      task_prompt: 'Perform offline summary',
      connection_mode: 'local',
      last_run: null,
      next_run: Date.now() - 1000,
      created_at: Date.now() - 10000,
    };
    mockActiveTasks = [dueTask];

    (taskRunner.runTask as jest.Mock).mockResolvedValueOnce('Offline summary succeeded');

    const result = await executeVelaBackgroundTask({});

    expect(result).toBe(BackgroundTask.BackgroundTaskResult.Success);
    expect(taskRunner.runTask).toHaveBeenCalledWith(dueTask, 'local');

    // Verifies task_runs row transitioned running -> completed with output
    expect(mockTaskRunsInsert).toHaveBeenCalledWith(
      expect.objectContaining({
        task_id: 'task-standalone-1',
        status: 'running',
      })
    );
    expect(mockTaskRunsUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'completed',
        output: 'Offline summary succeeded',
      })
    );

    // Verifies schedule was advanced
    expect(mockTasksUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        last_run: expect.any(Number),
        next_run: expect.any(Number),
      })
    );
    expect(mockTasksUpdate.mock.calls[0][0].next_run).toBeGreaterThan(Date.now());
  });

  it('produces failed task_runs row with reason AND advances next_run when mode is unavailable', async () => {
    const misconfiguredTask = {
      id: 'task-cloud-unconfigured',
      title: 'Cloud Task Without Key',
      description: null,
      status: 'active',
      recurrence_rule: '1h',
      linked_agent: 'personal assistant',
      task_prompt: 'Run something in cloud',
      connection_mode: 'cloud',
      last_run: null,
      next_run: Date.now() - 5000,
      created_at: Date.now() - 10000,
    };
    mockActiveTasks = [misconfiguredTask];

    (taskRunner.runTask as jest.Mock).mockRejectedValueOnce(
      new Error('Mode "cloud" not configured: no cloud provider key')
    );

    const result = await executeVelaBackgroundTask({});

    expect(result).toBe(BackgroundTask.BackgroundTaskResult.Success);
    expect(taskRunner.runTask).toHaveBeenCalledWith(misconfiguredTask, 'cloud');

    // Verifies failed status and human-readable reason written to task_runs.output
    expect(mockTaskRunsUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'failed',
        output: 'Mode "cloud" not configured: no cloud provider key',
      })
    );

    // Verifies next_run was still advanced into future so task does not wedge
    expect(mockTasksUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        last_run: expect.any(Number),
        next_run: expect.any(Number),
      })
    );
    const updatedNextRun = mockTasksUpdate.mock.calls[0][0].next_run;
    expect(updatedNextRun).toBeGreaterThan(Date.now());
  });

  it('preserves check-in scheduler gating when check-in row is suppressed', async () => {
    const checkinTask = {
      id: 'vela-nudge',
      title: 'Checkin Nudge',
      description: 'vela:checkin',
      status: 'active',
      recurrence_rule: '24h',
      linked_agent: 'check-in',
      task_prompt: 'Check in with user',
      connection_mode: null,
      last_run: null,
      next_run: Date.now() - 1000,
      created_at: Date.now() - 20000,
    };
    mockActiveTasks = [checkinTask];

    (checkinScheduler.isCheckinSchedulerTask as unknown as jest.Mock).mockReturnValueOnce(true);
    (checkinScheduler.gateCheckinTask as jest.Mock).mockResolvedValueOnce({
      fire: false,
      reason: 'User already checked in today',
    });

    const result = await executeVelaBackgroundTask({});

    expect(result).toBe(BackgroundTask.BackgroundTaskResult.Success);
    expect(taskRunner.runTask).not.toHaveBeenCalled();

    // Verifies suppressed row records completed with gate reason
    expect(mockTaskRunsInsert).toHaveBeenCalledWith(
      expect.objectContaining({
        task_id: 'vela-nudge',
        status: 'completed',
        output: 'User already checked in today',
      })
    );

    // Verifies schedule advances without firing
    expect(mockTasksUpdate).toHaveBeenCalled();
  });

  it('awaits config store hydration before pruning runs on background execution', async () => {
    const checkinTask = {
      id: 'vela-nudge',
      title: 'Checkin Nudge',
      description: 'vela:checkin',
      status: 'active',
      recurrence_rule: '24h',
      linked_agent: 'check-in',
      task_prompt: 'Check in with user',
      connection_mode: null,
      last_run: null,
      next_run: Date.now() - 1000,
      created_at: Date.now() - 20000,
    };
    mockActiveTasks = [checkinTask];
    mockTaskRunsList = Array.from({ length: 28 }, (_, i) => ({
      id: `run-${i}`,
      task_id: 'vela-nudge',
      started_at: 1000 + i,
    }));

    useConfigStore.setState({ hasHydrated: false, taskHistoryRetention: 20 });
    const persistObj = useConfigStore.persist;
    const hasHydratedSpy = jest.spyOn(persistObj, 'hasHydrated').mockReturnValue(false);
    let resolveRehydrate!: () => void;
    let rehydrateSpy: jest.SpyInstance;
    const rehydrateStarted = new Promise<void>((resolve) => {
      rehydrateSpy = jest.spyOn(persistObj, 'rehydrate').mockImplementation(
        () =>
          new Promise<void>((res) => {
            resolveRehydrate = () => {
              useConfigStore.setState({ hasHydrated: true, taskHistoryRetention: 25 });
              res();
            };
            resolve();
          })
      );
    });

    (checkinScheduler.isCheckinSchedulerTask as unknown as jest.Mock).mockReturnValueOnce(true);
    (checkinScheduler.gateCheckinTask as jest.Mock).mockResolvedValueOnce({
      fire: false,
      reason: 'Suppressed for test',
    });

    const executionPromise = executeVelaBackgroundTask({});
    await rehydrateStarted;

    // Before hydration resolves, pruning must not have queried or deleted task runs.
    expect(mockTaskRunsSelect).not.toHaveBeenCalled();
    expect(mockTaskRunsDelete).not.toHaveBeenCalled();

    resolveRehydrate();
    const result = await executionPromise;

    expect(result).toBe(BackgroundTask.BackgroundTaskResult.Success);
    expect(useConfigStore.getState().taskHistoryRetention).toBe(25);
    expect(mockTaskRunsSelect).toHaveBeenCalledTimes(1);
    expect(mockTaskRunsDelete).toHaveBeenCalledTimes(1);
    expect(inArray).toHaveBeenCalledWith(taskRuns.id, ['run-2', 'run-1', 'run-0']);

    hasHydratedSpy.mockRestore();
    rehydrateSpy!.mockRestore();
  });

  it('pauses task with null next_run when cron expression never matches a calendar date', async () => {
    const impossibleTask = {
      id: 'task-impossible-cron',
      title: 'Impossible Cron',
      description: null,
      status: 'active',
      recurrence_rule: '0 0 31 2 *',
      linked_agent: 'personal assistant',
      task_prompt: 'Never runs',
      connection_mode: 'local',
      last_run: null,
      next_run: Date.now() - 1000,
      created_at: Date.now() - 10000,
    };
    mockActiveTasks = [impossibleTask];
    (taskRunner.runTask as jest.Mock).mockResolvedValueOnce('ok');

    const result = await executeVelaBackgroundTask({});
    expect(result).toBe(BackgroundTask.BackgroundTaskResult.Success);
    expect(mockTasksUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        next_run: null,
        status: 'paused',
      })
    );
  });

  it('sanitizes NaN retention limit so run history is never wiped', async () => {
    useConfigStore.getState().setTaskHistoryRetention(Number.NaN);
    expect(useConfigStore.getState().taskHistoryRetention).toBe(20);

    mockTaskRunsList = Array.from({ length: 23 }, (_, i) => ({
      id: `nan-run-${i}`,
      task_id: 'task-nan',
      started_at: 2000 + i,
    }));

    await pruneTaskRuns('task-nan', Number.NaN);
    expect(mockTaskRunsDelete).toHaveBeenCalledTimes(1);
    expect(inArray).toHaveBeenCalledWith(taskRuns.id, ['nan-run-2', 'nan-run-1', 'nan-run-0']);
  });

  it('skips automatic run pruning when config storage rehydration fails via onRehydrateStorage', async () => {
    const AsyncStorage = require('@react-native-async-storage/async-storage');
    mockTaskRunsList = Array.from({ length: 60 }, (_, i) => ({
      id: `keep-run-${i}`,
      task_id: 'task-hydration-fail',
      started_at: 3000 + i,
    }));

    useConfigStore.setState({ hasHydrated: false, taskHistoryRetention: 20 });
    const persistObj = useConfigStore.persist;
    const hasHydratedSpy = jest.spyOn(persistObj, 'hasHydrated').mockReturnValue(false);
    const getItemSpy = jest
      .spyOn(AsyncStorage, 'getItem')
      .mockRejectedValueOnce(new Error('Storage read failed'));

    await pruneTaskRuns('task-hydration-fail');

    expect(mockTaskRunsSelect).not.toHaveBeenCalled();
    expect(mockTaskRunsDelete).not.toHaveBeenCalled();

    // Subsequent prune calls in the same failed boot state must also skip deletion
    await pruneTaskRuns('task-hydration-fail');

    expect(mockTaskRunsSelect).not.toHaveBeenCalled();
    expect(mockTaskRunsDelete).not.toHaveBeenCalled();

    hasHydratedSpy.mockRestore();
    getItemSpy.mockRestore();
  });
});
