import useForegroundTaskStore, {
  taskReducer,
  type TaskAction,
  type TaskPhase,
} from '../store/useForegroundTaskStore';
import type { SafetyTask } from '../store/useSafetyStore';

const sampleSafetyTask: SafetyTask = {
  phase: 'awaiting_user',
  taskId: 'task-sample-1',
  toolName: 'device_click',
  target: 'Submit button',
  conversationId: 'exec-1',
  expiresAt: Date.now() + 60_000,
};

describe('SM-4 taskReducer & useForegroundTaskStore', () => {
  beforeEach(() => {
    useForegroundTaskStore.getState().dispatch({ type: 'RESET' });
  });

  it('transitions through the full legal lifecycle', () => {
    let phase: TaskPhase = { status: 'idle' };

    phase = taskReducer(phase, { type: 'START_PLANNING', execution_id: 'exec-1', task_id: 'task-1' });
    expect(phase).toEqual({ status: 'planning', execution_id: 'exec-1', task_id: 'task-1' });

    phase = taskReducer(phase, { type: 'START_RUNNING', execution_id: 'exec-1', lastAction: 'Step 0' });
    expect(phase).toEqual({
      status: 'running',
      execution_id: 'exec-1',
      currentStep: 0,
      lastAction: 'Step 0',
    });

    phase = taskReducer(phase, {
      type: 'ADVANCE_STEP',
      execution_id: 'exec-1',
      currentStep: 1,
      lastAction: 'Tap button',
    });
    expect(phase).toEqual({
      status: 'running',
      execution_id: 'exec-1',
      currentStep: 1,
      lastAction: 'Tap button',
    });

    phase = taskReducer(phase, {
      type: 'REQUEST_APPROVAL',
      execution_id: 'exec-1',
      pendingAction: sampleSafetyTask,
    });
    expect(phase.status).toBe('awaiting_approval');

    phase = taskReducer(phase, { type: 'RESUME', execution_id: 'exec-1' });
    expect(phase).toEqual({
      status: 'running',
      execution_id: 'exec-1',
      currentStep: 1,
      lastAction: 'Submit button',
    });

    phase = taskReducer(phase, { type: 'PAUSE', execution_id: 'exec-1' });
    expect(phase).toEqual({ status: 'paused', execution_id: 'exec-1', currentStep: 1 });

    phase = taskReducer(phase, { type: 'RESUME', execution_id: 'exec-1', lastAction: 'Resumed step 1' });
    expect(phase).toEqual({
      status: 'running',
      execution_id: 'exec-1',
      currentStep: 1,
      lastAction: 'Resumed step 1',
    });

    phase = taskReducer(phase, { type: 'COMPLETE', execution_id: 'exec-1', stepCount: 2 });
    expect(phase).toEqual({ status: 'completed', execution_id: 'exec-1', stepCount: 2 });

    phase = taskReducer(phase, { type: 'RESET' });
    expect(phase).toEqual({ status: 'idle' });
  });

  it('fails closed on illegal transitions and mismatched execution_id', () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const idle: TaskPhase = { status: 'idle' };
      const illegalFromIdle: TaskAction[] = [
        { type: 'ADVANCE_STEP', execution_id: 'exec-1', currentStep: 1, lastAction: 'x' },
        { type: 'REQUEST_APPROVAL', execution_id: 'exec-1', pendingAction: sampleSafetyTask },
        { type: 'PAUSE', execution_id: 'exec-1' },
        { type: 'RESUME', execution_id: 'exec-1' },
        { type: 'CANCEL', execution_id: 'exec-1', reason: 'nope' },
        { type: 'COMPLETE', execution_id: 'exec-1', stepCount: 1 },
      ];
      for (const action of illegalFromIdle) {
        expect(taskReducer(idle, action)).toBe(idle);
      }

      const running: TaskPhase = {
        status: 'running',
        execution_id: 'exec-1',
        currentStep: 0,
        lastAction: 'go',
      };
      expect(
        taskReducer(running, {
          type: 'ADVANCE_STEP',
          execution_id: 'exec-other',
          currentStep: 1,
          lastAction: 'bad',
        })
      ).toBe(running);

      const awaiting: TaskPhase = {
        status: 'awaiting_approval',
        execution_id: 'exec-1',
        currentStep: 1,
        pendingAction: sampleSafetyTask,
      };
      expect(taskReducer(awaiting, { type: 'COMPLETE', execution_id: 'exec-1', stepCount: 2 })).toBe(awaiting);
      expect(taskReducer(awaiting, { type: 'PAUSE', execution_id: 'exec-1' })).toBe(awaiting);

      const cancelled: TaskPhase = { status: 'cancelled', execution_id: 'exec-1', reason: 'User abort' };
      expect(taskReducer(cancelled, { type: 'RESUME', execution_id: 'exec-1' })).toBe(cancelled);
      expect(taskReducer(cancelled, { type: 'START_RUNNING', execution_id: 'exec-2', lastAction: 'x' })).toEqual({
        status: 'cancelled',
        execution_id: 'exec-1',
        reason: 'User abort',
      });
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('keeps computed getter shims mutually exclusive across all store dispatches', () => {
    const store = useForegroundTaskStore.getState();
    store.dispatch({ type: 'START_PLANNING', execution_id: 'exec-s1', task_id: 'task-s1' });
    expect(useForegroundTaskStore.getState().execution_id).toBe('exec-s1');
    expect(useForegroundTaskStore.getState().isRunning).toBe(false);

    store.dispatch({ type: 'START_RUNNING', execution_id: 'exec-s1', lastAction: 'Init' });
    let s = useForegroundTaskStore.getState();
    expect([s.isRunning, s.isCancelled, s.isPaused, s.awaitingApproval]).toEqual([true, false, false, false]);

    store.dispatch({ type: 'REQUEST_APPROVAL', execution_id: 'exec-s1', pendingAction: sampleSafetyTask });
    s = useForegroundTaskStore.getState();
    expect([s.isRunning, s.isCancelled, s.isPaused, s.awaitingApproval]).toEqual([false, false, false, true]);
    expect(s.lastAction).toBe('Submit button');

    store.dispatch({ type: 'CANCEL', execution_id: 'exec-s1', reason: 'Stopped' });
    s = useForegroundTaskStore.getState();
    expect([s.isRunning, s.isCancelled, s.isPaused, s.awaitingApproval]).toEqual([false, true, false, false]);
    expect(s.execution_id).toBeNull();
    expect(s.lastAction).toBe('Stopped');
  });
});
