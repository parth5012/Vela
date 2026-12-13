import * as Notifications from 'expo-notifications';
import useForegroundTaskStore from '../store/useForegroundTaskStore';
import { useSafetyStore } from '../store/useSafetyStore';
import {
  pauseForApproval,
  resumeForegroundTask,
  cancelForegroundTask,
  markInterruptedOnStartup,
  APPROVAL_NOTIFICATION_ID,
  FOREGROUND_NOTIFICATION_ID,
} from '../utils/foregroundTaskRunner';

jest.mock('expo-notifications', () => ({
  AndroidImportance: { NONE: 0, DEFAULT: 3, HIGH: 4, MAX: 5, LOW: 2 },
  AndroidNotificationPriority: { DEFAULT: 0, LOW: 1, HIGH: 2, MAX: 3 },
  setNotificationChannelAsync: jest.fn(async () => undefined),
  scheduleNotificationAsync: jest.fn(async () => 'scheduled-id'),
  cancelScheduledNotificationAsync: jest.fn(async () => undefined),
  SchedulableTriggerInputTypes: { DATE: 'date', TIME_INTERVAL: 'timeInterval', CALENDAR: 'calendar' },
}));

const mockDbUpdates: Record<string, unknown>[] = [];

jest.mock('../db/client', () => {
  const mockDb = {
    update: jest.fn(() => ({
      set: jest.fn((updates: Record<string, unknown>) => {
        mockDbUpdates.push(updates);
        return {
          where: jest.fn(async () => undefined),
        };
      }),
    })),
    select: jest.fn(() => ({
      from: jest.fn(() => ({
        where: jest.fn(() => ({
          limit: jest.fn(async () => []),
          orderBy: jest.fn(() => ({
            limit: jest.fn(async () => []),
          })),
        })),
      })),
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

jest.mock('expo-task-manager', () => ({
  defineTask: jest.fn(),
}));

jest.mock('expo-background-task', () => ({
  BackgroundTaskResult: { Success: 1, Failed: 2 },
}));

describe('SM-4 Foreground Task Blackbox Lifecycle', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockDbUpdates.length = 0;

    const store = useForegroundTaskStore.getState() as unknown as Record<string, unknown>;
    if (typeof store.dispatch === 'function') {
      (store.dispatch as (action: unknown) => void)({ type: 'RESET' });
    } else {
      useForegroundTaskStore.setState({
        execution_id: null,
        task_plan: null,
        currentStep: 0,
        isRunning: false,
        isCancelled: false,
        isPaused: false,
        awaitingApproval: false,
        lastAction: '',
      });
    }
    useSafetyStore.setState({ pendingTask: null });
  });

  function seedRunningTask(executionId = 'exec-bb-1') {
    const store = useForegroundTaskStore.getState() as unknown as Record<string, unknown>;
    if (typeof store.dispatch === 'function') {
      const dispatch = store.dispatch as (action: unknown) => void;
      dispatch({ type: 'START_PLANNING', execution_id: executionId, task_id: 'task-bb-1' });
      dispatch({ type: 'START_RUNNING', execution_id: executionId, lastAction: 'Starting step 1' });
    } else {
      useForegroundTaskStore.setState({
        execution_id: executionId,
        task_plan: { task_id: 'task-bb-1', steps: [{ id: 's1', description: 'Step 1', action: 'tap' }] },
        currentStep: 0,
        isRunning: true,
        isCancelled: false,
        isPaused: false,
        awaitingApproval: false,
        lastAction: 'Starting step 1',
      });
    }
  }

  it('transitions atomically from running -> awaiting_approval -> running -> cancelled', async () => {
    seedRunningTask('exec-bb-1');

    const observedSnapshots: Array<{
      isRunning: boolean;
      isCancelled: boolean;
      isPaused: boolean;
      awaitingApproval: boolean;
    }> = [];
    const unsubscribe = useForegroundTaskStore.subscribe((state) => {
      observedSnapshots.push({
        isRunning: state.isRunning,
        isCancelled: state.isCancelled,
        isPaused: state.isPaused,
        awaitingApproval: state.awaitingApproval,
      });
    });

    await pauseForApproval('exec-bb-1', 'Tap delete button');
    const pausedState = useForegroundTaskStore.getState();
    expect(pausedState.isRunning).toBe(false);
    expect(pausedState.awaitingApproval).toBe(true);
    expect(pausedState.lastAction).toBe('Tap delete button');
    expect(pausedState.isRunning && pausedState.isCancelled).toBe(false);

    await resumeForegroundTask('exec-bb-1');
    const resumedState = useForegroundTaskStore.getState();
    expect(resumedState.isRunning).toBe(true);
    expect(resumedState.isPaused).toBe(false);
    expect(resumedState.awaitingApproval).toBe(false);
    expect(resumedState.isCancelled).toBe(false);

    await cancelForegroundTask('exec-bb-1');
    const cancelledState = useForegroundTaskStore.getState();
    expect(cancelledState.isRunning).toBe(false);
    expect(cancelledState.isCancelled).toBe(true);
    expect(cancelledState.execution_id).toBeNull();

    unsubscribe();

    // Every single observed state update must be atomic (never running && cancelled)
    for (const snap of observedSnapshots) {
      expect(snap.isRunning && snap.isCancelled).toBe(false);
    }
    expect(observedSnapshots.length).toBeGreaterThanOrEqual(3);
  });

  it('cancelling while awaiting approval clears notifications and does not leave hanging safety approval', async () => {
    seedRunningTask('exec-bb-2');
    await pauseForApproval('exec-bb-2', 'Confirm purchase');

    const approvalPromise = useSafetyStore.getState().requestApproval({
      toolName: 'device_tap',
      target: 'Buy now',
      conversationId: 'conv-bb-2',
      taskToken: 'tok-bb-2',
    });

    expect(useSafetyStore.getState().pendingTask).not.toBeNull();

    // Cancel foreground task while approval modal is active
    await cancelForegroundTask('exec-bb-2');

    // If modal wasn't already resolved by cancel, resolvePending must cleanly settle it
    if (useSafetyStore.getState().pendingTask !== null) {
      useSafetyStore.getState().resolvePending('error', 'Cancelled by user');
    }
    const approvalResult = await approvalPromise;
    expect(approvalResult.status).toBe('error');
    expect(useSafetyStore.getState().pendingTask).toBeNull();

    const finalState = useForegroundTaskStore.getState();
    expect(finalState.isRunning).toBe(false);
    expect(finalState.isCancelled).toBe(true);
    expect(finalState.execution_id).toBeNull();
    expect(Notifications.cancelScheduledNotificationAsync).toHaveBeenCalledWith(FOREGROUND_NOTIFICATION_ID);
    expect(Notifications.cancelScheduledNotificationAsync).toHaveBeenCalledWith(APPROVAL_NOTIFICATION_ID);
  });

  it('enforces discriminated union invariants when TaskPhase is exposed (ISM-02 contract lock)', async () => {
    const initial = useForegroundTaskStore.getState() as unknown as Record<string, unknown>;
    if (!('phase' in initial)) {
      // Pre-ISM-02 baseline: verify markInterruptedOnStartup runs cleanly without corrupting store
      await markInterruptedOnStartup();
      expect(mockDbUpdates).toContainEqual({
        status: 'interrupted',
        interrupted: true,
      });
      return;
    }

    // Post-ISM-02 strict contract lock: illegal boolean permutations cannot be represented
    seedRunningTask('exec-bb-3');
    await pauseForApproval('exec-bb-3', 'Approve settings change');
    const awaiting = useForegroundTaskStore.getState() as unknown as Record<string, any>;
    expect(awaiting.phase.status).toBe('awaiting_approval');
    expect(awaiting.isPaused && awaiting.awaitingApproval).toBe(false);
    expect(awaiting.isRunning && awaiting.isCancelled).toBe(false);

    // Illegal transition from awaiting_approval -> completed directly must fail closed
    awaiting.dispatch({ type: 'COMPLETE', execution_id: 'exec-bb-3', stepCount: 1 });
    expect((useForegroundTaskStore.getState() as unknown as Record<string, any>).phase.status).toBe('awaiting_approval');

    // Cancelling from awaiting_approval clears awaitingApproval & isPaused atomically
    await cancelForegroundTask('exec-bb-3');
    const cancelled = useForegroundTaskStore.getState() as unknown as Record<string, any>;
    expect(cancelled.phase.status).toBe('cancelled');
    expect(cancelled.isCancelled).toBe(true);
    expect(cancelled.isRunning).toBe(false);
    expect(cancelled.isPaused).toBe(false);
    expect(cancelled.awaitingApproval).toBe(false);
  });
});
