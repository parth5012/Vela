import { create } from 'zustand';
import type { SafetyTask } from './useSafetyStore';

export interface TaskPlan {
  task_id: string;
  steps: {
    id: string;
    description: string;
    action: string;
  }[];
}

export type TaskPhase =
  | { status: 'idle' }
  | { status: 'planning'; execution_id: string; task_id: string }
  | { status: 'running'; execution_id: string; currentStep: number; lastAction: string }
  | { status: 'awaiting_approval'; execution_id: string; currentStep: number; pendingAction: SafetyTask }
  | { status: 'paused'; execution_id: string; currentStep: number }
  | { status: 'cancelled'; execution_id: string; reason: string }
  | { status: 'completed'; execution_id: string; stepCount: number };

export type TaskAction =
  | { type: 'START_PLANNING'; execution_id: string; task_id: string }
  | { type: 'START_RUNNING'; execution_id: string; currentStep?: number; lastAction: string }
  | { type: 'ADVANCE_STEP'; execution_id: string; currentStep: number; lastAction: string }
  | { type: 'REQUEST_APPROVAL'; execution_id: string; pendingAction: SafetyTask }
  | { type: 'PAUSE'; execution_id: string }
  | { type: 'RESUME'; execution_id: string; lastAction?: string }
  | { type: 'CANCEL'; execution_id: string; reason: string }
  | { type: 'COMPLETE'; execution_id: string; stepCount: number }
  | { type: 'RESET' };

function failClosedTransition(phase: TaskPhase, action: TaskAction): TaskPhase {
  if (typeof __DEV__ !== 'undefined' && __DEV__) {
    console.warn(
      `[useForegroundTaskStore] Illegal transition ${action.type} from phase ${phase.status}`
    );
  }
  return phase;
}

export function taskReducer(phase: TaskPhase, action: TaskAction): TaskPhase {
  switch (action.type) {
    case 'START_PLANNING': {
      if (phase.status === 'idle' || phase.status === 'cancelled' || phase.status === 'completed') {
        return {
          status: 'planning',
          execution_id: action.execution_id,
          task_id: action.task_id,
        };
      }
      return failClosedTransition(phase, action);
    }
    case 'START_RUNNING': {
      if (
        phase.status === 'idle' ||
        (phase.status === 'planning' && phase.execution_id === action.execution_id)
      ) {
        return {
          status: 'running',
          execution_id: action.execution_id,
          currentStep: action.currentStep ?? 0,
          lastAction: action.lastAction,
        };
      }
      return failClosedTransition(phase, action);
    }
    case 'ADVANCE_STEP': {
      if (phase.status === 'running' && phase.execution_id === action.execution_id) {
        return {
          status: 'running',
          execution_id: phase.execution_id,
          currentStep: action.currentStep,
          lastAction: action.lastAction,
        };
      }
      return failClosedTransition(phase, action);
    }
    case 'REQUEST_APPROVAL': {
      if (phase.status === 'running' && phase.execution_id === action.execution_id) {
        return {
          status: 'awaiting_approval',
          execution_id: phase.execution_id,
          currentStep: phase.currentStep,
          pendingAction: action.pendingAction,
        };
      }
      return failClosedTransition(phase, action);
    }
    case 'PAUSE': {
      if (phase.status === 'running' && phase.execution_id === action.execution_id) {
        return {
          status: 'paused',
          execution_id: phase.execution_id,
          currentStep: phase.currentStep,
        };
      }
      return failClosedTransition(phase, action);
    }
    case 'RESUME': {
      if (
        (phase.status === 'paused' || phase.status === 'awaiting_approval') &&
        phase.execution_id === action.execution_id
      ) {
        const derivedAction =
          action.lastAction ??
          (phase.status === 'awaiting_approval'
            ? phase.pendingAction.target || phase.pendingAction.toolName
            : '');
        return {
          status: 'running',
          execution_id: phase.execution_id,
          currentStep: phase.currentStep,
          lastAction: derivedAction,
        };
      }
      return failClosedTransition(phase, action);
    }
    case 'CANCEL': {
      if (
        (phase.status === 'planning' ||
          phase.status === 'running' ||
          phase.status === 'awaiting_approval' ||
          phase.status === 'paused') &&
        phase.execution_id === action.execution_id
      ) {
        return {
          status: 'cancelled',
          execution_id: phase.execution_id,
          reason: action.reason,
        };
      }
      return failClosedTransition(phase, action);
    }
    case 'COMPLETE': {
      if (phase.status === 'running' && phase.execution_id === action.execution_id) {
        return {
          status: 'completed',
          execution_id: phase.execution_id,
          stepCount: action.stepCount,
        };
      }
      return failClosedTransition(phase, action);
    }
    case 'RESET': {
      return { status: 'idle' };
    }
    default: {
      const _exhaustive: never = action;
      return _exhaustive;
    }
  }
}

interface DerivedForegroundTaskFields {
  execution_id: string | null;
  currentStep: number;
  isRunning: boolean;
  isCancelled: boolean;
  isPaused: boolean;
  awaitingApproval: boolean;
  lastAction: string;
}

function deriveForegroundTaskFields(phase: TaskPhase): DerivedForegroundTaskFields {
  const isRunning = phase.status === 'running';
  const isCancelled = phase.status === 'cancelled';
  const isPaused = phase.status === 'paused';
  const awaitingApproval = phase.status === 'awaiting_approval';

  let execution_id: string | null = null;
  let currentStep = 0;
  let lastAction = '';

  switch (phase.status) {
    case 'idle':
      break;
    case 'planning':
      execution_id = phase.execution_id;
      break;
    case 'running':
      execution_id = phase.execution_id;
      currentStep = phase.currentStep;
      lastAction = phase.lastAction;
      break;
    case 'awaiting_approval':
      execution_id = phase.execution_id;
      currentStep = phase.currentStep;
      lastAction = phase.pendingAction.target || phase.pendingAction.toolName;
      break;
    case 'paused':
      execution_id = phase.execution_id;
      currentStep = phase.currentStep;
      break;
    case 'cancelled':
      lastAction = phase.reason;
      break;
    case 'completed':
      execution_id = phase.execution_id;
      currentStep = phase.stepCount;
      break;
    default: {
      const _exhaustive: never = phase;
      return _exhaustive;
    }
  }

  return {
    execution_id,
    currentStep,
    isRunning,
    isCancelled,
    isPaused,
    awaitingApproval,
    lastAction,
  };
}

export interface ForegroundTaskState extends DerivedForegroundTaskFields {
  phase: TaskPhase;
  task_plan: TaskPlan | null;
  dispatch: (action: TaskAction) => void;
  setTaskPlan: (task_plan: TaskPlan | null) => void;
}

const initialPhase: TaskPhase = { status: 'idle' };

const useForegroundTaskStore = create<ForegroundTaskState>((set) => ({
  phase: initialPhase,
  task_plan: null,
  ...deriveForegroundTaskFields(initialPhase),
  dispatch: (action) =>
    set((state) => {
      const nextPhase = taskReducer(state.phase, action);
      if (nextPhase === state.phase && action.type !== 'RESET') {
        return {};
      }
      return {
        phase: nextPhase,
        ...deriveForegroundTaskFields(nextPhase),
        ...(action.type === 'RESET' ? { task_plan: null } : {}),
      };
    }),
  setTaskPlan: (task_plan) => set({ task_plan }),
}));

export default useForegroundTaskStore;
