import { create } from 'zustand';

export type SafetyTaskPhase =
  | 'evaluating'
  | 'awaiting_user'
  | 'approved'
  | 'denied'
  | 'executing'
  | 'resolved';

export interface SafetyTaskBase {
  taskId: string;
  toolName: string;
  target?: string;
  value?: string;
  thoughts?: string;
  conversationId: string;
  taskToken?: string;
}

export type SafetyTask =
  | (SafetyTaskBase & { phase: 'evaluating' })
  | (SafetyTaskBase & { phase: 'awaiting_user'; expiresAt: number })
  | (SafetyTaskBase & { phase: 'approved' })
  | (SafetyTaskBase & { phase: 'denied'; reason: string })
  | (SafetyTaskBase & { phase: 'executing' })
  | (SafetyTaskBase & { phase: 'resolved'; status: 'success' | 'error'; result: string });

export interface SafetyResolution {
  status: 'success' | 'error';
  result: string;
}

export interface SafetyRequestInput {
  toolName: string;
  target?: string;
  value?: string;
  thoughts?: string;
  conversationId: string;
  taskToken?: string;
  timeoutMs?: number;
}

export interface StateReceipt {
  machine: 'SafetyTask';
  task_id: string;
  conversation_id: string;
  from_phase: SafetyTaskPhase | 'none';
  to_phase: SafetyTaskPhase;
  event: string;
  ts: string;
}

export const DEFAULT_SAFETY_APPROVAL_TIMEOUT_MS = 120_000;
const MAX_STATE_RECEIPTS = 200;

interface PendingResolverEntry {
  resolve: (res: SafetyResolution) => void;
  timerId: ReturnType<typeof setTimeout> | null;
}

const safetyResolvers = new Map<string, PendingResolverEntry>();
const stateReceipts: StateReceipt[] = [];
let taskSeq = 0;

export function emitSafetyStateReceipt(
  taskId: string,
  conversationId: string,
  fromPhase: SafetyTaskPhase | 'none',
  toPhase: SafetyTaskPhase,
  event: string
): StateReceipt {
  const receipt: StateReceipt = {
    machine: 'SafetyTask',
    task_id: taskId,
    conversation_id: conversationId,
    from_phase: fromPhase,
    to_phase: toPhase,
    event,
    ts: new Date().toISOString(),
  };
  stateReceipts.push(receipt);
  if (stateReceipts.length > MAX_STATE_RECEIPTS) {
    stateReceipts.shift();
  }
  console.info('[state_receipt]', JSON.stringify(receipt));
  return receipt;
}

export function getSafetyStateReceipts(): readonly StateReceipt[] {
  return [...stateReceipts];
}

export function clearSafetyStateReceipts(): void {
  stateReceipts.length = 0;
}

export function hasPendingSafetyResolver(taskId: string): boolean {
  return safetyResolvers.has(taskId);
}

export function getPendingSafetyResolverCount(): number {
  return safetyResolvers.size;
}

interface SafetyStore {
  pendingTask: SafetyTask | null;
  requestApproval: (task: SafetyRequestInput) => Promise<SafetyResolution>;
  resolvePending: (status: 'success' | 'error', result: string) => void;
  resolveByTaskId: (taskId: string, status: 'success' | 'error', result: string, event?: string) => boolean;
  cancelPending: (reason?: string, event?: string) => void;
}

export const useSafetyStore = create<SafetyStore>((set, get) => {
  const settleTask = (
    taskId: string,
    status: 'success' | 'error',
    result: string,
    eventName?: string
  ): boolean => {
    const entry = safetyResolvers.get(taskId);
    const current = get().pendingTask;

    if (entry) {
      if (entry.timerId !== null) {
        clearTimeout(entry.timerId);
      }
      safetyResolvers.delete(taskId);
    }

    if (current && current.taskId === taskId) {
      const nextPhase: SafetyTaskPhase = status === 'success' ? 'approved' : 'denied';
      emitSafetyStateReceipt(
        taskId,
        current.conversationId,
        current.phase,
        nextPhase,
        eventName ?? (status === 'success' ? 'user_approved' : 'user_denied')
      );
      emitSafetyStateReceipt(
        taskId,
        current.conversationId,
        nextPhase,
        'resolved',
        'settled'
      );
      set({ pendingTask: null });
    }

    if (entry) {
      entry.resolve({ status, result });
      return true;
    }
    return false;
  };

  return {
    pendingTask: null,
    requestApproval: (task) => {
      const existing = get().pendingTask;
      if (existing) {
        settleTask(existing.taskId, 'error', 'Superseded by new safety request', 'superseded');
      }

      const taskId = task.taskToken || `safety_${Date.now()}_${++taskSeq}`;
      if (safetyResolvers.has(taskId)) {
        settleTask(taskId, 'error', 'Superseded by duplicate safety task ID', 'superseded');
      }

      const timeoutMs =
        typeof task.timeoutMs === 'number' && Number.isFinite(task.timeoutMs) && task.timeoutMs > 0
          ? task.timeoutMs
          : DEFAULT_SAFETY_APPROVAL_TIMEOUT_MS;

      return new Promise<SafetyResolution>((resolve) => {
        const timerId = setTimeout(() => {
          settleTask(taskId, 'error', 'Approval timed out', 'timeout');
        }, timeoutMs);
        if (typeof timerId === 'object' && timerId !== null && 'unref' in timerId) {
          (timerId as { unref: () => void }).unref();
        }

        safetyResolvers.set(taskId, { resolve, timerId });

        emitSafetyStateReceipt(taskId, task.conversationId, 'evaluating', 'awaiting_user', 'request_approval');

        set({
          pendingTask: {
            phase: 'awaiting_user',
            taskId,
            toolName: task.toolName,
            target: task.target,
            value: task.value,
            thoughts: task.thoughts,
            conversationId: task.conversationId,
            taskToken: task.taskToken,
            expiresAt: Date.now() + timeoutMs,
          },
        });
      });
    },
    resolvePending: (status, result) => {
      const task = get().pendingTask;
      if (!task) {
        return;
      }
      const settled = settleTask(task.taskId, status, result);
      if (!settled) {
        set({ pendingTask: null });
      }
    },
    resolveByTaskId: (taskId, status, result, event) => {
      return settleTask(taskId, status, result, event);
    },
    cancelPending: (reason = 'Safety approval cancelled', event = 'cancelled') => {
      const task = get().pendingTask;
      if (!task) {
        return;
      }
      const settled = settleTask(task.taskId, 'error', reason, event);
      if (!settled) {
        set({ pendingTask: null });
      }
    },
  };
});
