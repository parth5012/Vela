import { Platform } from 'react-native';
import * as TaskManager from 'expo-task-manager';
import * as BackgroundTask from 'expo-background-task';
import db from '../db/client';
import { tasks, taskRuns } from '../db/schema';
import { eq, and, lte, isNull, or, inArray } from 'drizzle-orm';
import { runTask } from './taskRunner';
import { calculateNextCronRun, isCronRule } from './cron';
import {
  useConfigStore,
  hasConfigRehydrationFailed,
  clearConfigRehydrationFailure,
} from '../store/useConfigStore';
import {
  isCheckinSchedulerTask,
  gateCheckinTask,
  presentCheckinNotification,
  NUDGE_TASK_ID,
} from './checkinScheduler';

export const VELA_BACKGROUND_TASK = 'vela-background-task';

export async function ensureConfigStoreHydrated(): Promise<boolean> {
  if (useConfigStore.getState().hasHydrated) {
    return !hasConfigRehydrationFailed();
  }
  if (useConfigStore.persist?.hasHydrated?.()) {
    // AsyncStorage state is already merged; do not flip store hasHydrated early
    // while native SecureStore key loading may still be running in onRehydrateStorage.
    return !hasConfigRehydrationFailed();
  }
  try {
    clearConfigRehydrationFailure();
    await useConfigStore.persist?.rehydrate?.();
    const postState = useConfigStore.getState();
    return (
      !hasConfigRehydrationFailed() &&
      (postState.hasHydrated || Boolean(useConfigStore.persist?.hasHydrated?.()))
    );
  } catch {
    return false;
  }
}

async function advanceTaskSchedule(taskId: string, recurrenceRule: string, startedAt: number): Promise<void> {
  if (!db) return;
  const nextRunTime = calculateNextRun(recurrenceRule, startedAt);
  if (nextRunTime === null) {
    console.warn(`[backgroundTasks] Task ${taskId} has unschedulable recurrence "${recurrenceRule}"; pausing task.`);
  }
  await db.update(tasks)
    .set({
      last_run: startedAt,
      next_run: nextRunTime,
      ...(nextRunTime === null ? { status: 'paused' as const } : {}),
    })
    .where(eq(tasks.id, taskId));
  await pruneTaskRuns(taskId);
}

export function calculateNextRun(recurrenceRule: string, lastRun: number): number | null {
  const base = lastRun || Date.now();
  if (recurrenceRule === '15m') {
    return base + 15 * 60 * 1000;
  } else if (recurrenceRule === '1h') {
    return base + 60 * 60 * 1000;
  } else if (recurrenceRule === '12h') {
    return base + 12 * 60 * 60 * 1000;
  } else if (recurrenceRule === '24h') {
    return base + 24 * 60 * 60 * 1000;
  } else if (recurrenceRule === 'weekly') {
    return base + 7 * 24 * 60 * 60 * 1000;
  } else if (isCronRule(recurrenceRule)) {
    return calculateNextCronRun(recurrenceRule, base);
  }
  return base + 24 * 60 * 60 * 1000;
}

export async function pruneTaskRuns(taskId: string, retentionLimit?: number): Promise<void> {
  if (!db) return;
  let resolvedLimit = retentionLimit;
  if (resolvedLimit === undefined) {
    const hydrated = await ensureConfigStoreHydrated();
    if (!hydrated) return;
    resolvedLimit = useConfigStore.getState().taskHistoryRetention;
  }
  const limit =
    typeof resolvedLimit === 'number' && Number.isFinite(resolvedLimit)
      ? Math.floor(resolvedLimit)
      : 20;
  if (limit <= 0) return;

  try {
    const runs = await db
      .select({ id: taskRuns.id, started_at: taskRuns.started_at })
      .from(taskRuns)
      .where(eq(taskRuns.task_id, taskId));

    if (runs.length <= limit) return;

    const sorted = [...runs].sort((a, b) => Number(b.started_at) - Number(a.started_at));
    const toPrune = sorted.slice(limit);
    if (toPrune.length > 0) {
      await db.delete(taskRuns).where(inArray(taskRuns.id, toPrune.map((r) => r.id)));
    }
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn('[backgroundTasks] Failed to prune task runs:', message);
  }
}

const generateId = () => {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
};

export async function executeVelaBackgroundTask(body?: any): Promise<BackgroundTask.BackgroundTaskResult> {
  const { error } = body || {};
  if (error) {
    console.error(`Background Task ID error: ${error.message}`);
    return BackgroundTask.BackgroundTaskResult.Failed;
  }

  try {
    if (!db) {
      console.warn('[Background Task] DB client not available.');
      return BackgroundTask.BackgroundTaskResult.Failed;
    }

    const now = Date.now();
    const activeTasks = await db
      .select()
      .from(tasks)
      .where(and(eq(tasks.status, 'active'), or(isNull(tasks.next_run), lte(tasks.next_run, now))));

    if (activeTasks.length === 0) {
      return BackgroundTask.BackgroundTaskResult.Success;
    }

    for (const task of activeTasks) {
      const runId = generateId();
      const startedAt = Date.now();

      // Check-in scheduler rows are gated: suppressed rows advance without
      // firing so other due tasks still get their turn this tick.
      if (isCheckinSchedulerTask(task)) {
        const gate = await gateCheckinTask(task.id);
        if (!gate.fire) {
          await db.insert(taskRuns).values({
            id: runId,
            task_id: task.id,
            status: 'completed',
            started_at: startedAt,
            completed_at: Date.now(),
            output: gate.reason,
          });
          await advanceTaskSchedule(task.id, task.recurrence_rule, startedAt);
          continue;
        }
      }

      await db.insert(taskRuns).values({
        id: runId,
        task_id: task.id,
        status: 'running',
        started_at: startedAt,
      });

      try {
        const output = await runTask(task, task.connection_mode);
        await db.update(taskRuns)
          .set({
            status: 'completed',
            completed_at: Date.now(),
            output,
          })
          .where(eq(taskRuns.id, runId));
        if (isCheckinSchedulerTask(task)) {
          if (task.id === NUDGE_TASK_ID) {
            await presentCheckinNotification(
              'vela-checkin-nudge-note',
              'Gentle nudge 🌱',
              `${output || 'No check-in yesterday — how are you today?'} Reply 'skip' to dismiss.`
            );
          } else {
            await presentCheckinNotification(
              'vela-checkin-weekly-note',
              'Weekly reflection 📊',
              output || 'Your week in review is ready — open chat to see it.'
            );
          }
        }
      } catch (err: any) {
        await db.update(taskRuns)
          .set({
            status: 'failed',
            completed_at: Date.now(),
            output: err.name === 'TypeError' ? 'Network unavailable' : (err.message || 'Execution failed'),
          })
          .where(eq(taskRuns.id, runId));
      }

      await advanceTaskSchedule(task.id, task.recurrence_rule, startedAt);
      break;
    }

    return BackgroundTask.BackgroundTaskResult.Success;
  } catch (err) {
    console.error('[Background Task] Execution error:', err);
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
}

TaskManager.defineTask(VELA_BACKGROUND_TASK, executeVelaBackgroundTask);

export async function registerVelaBackgroundTask() {
  if (Platform.OS === 'web') return;
  try {
    const isRegistered = await TaskManager.isTaskRegisteredAsync(VELA_BACKGROUND_TASK);
    if (!isRegistered) {
      await BackgroundTask.registerTaskAsync(VELA_BACKGROUND_TASK, {
        minimumInterval: 15,
      });
      console.log('[Background Task] Registered successfully.');
    }
  } catch (err) {
    console.warn('[Background Task] Register failed:', err);
  }
}

export async function unregisterVelaBackgroundTask() {
  if (Platform.OS === 'web') return;
  try {
    const isRegistered = await TaskManager.isTaskRegisteredAsync(VELA_BACKGROUND_TASK);
    if (isRegistered) {
      await BackgroundTask.unregisterTaskAsync(VELA_BACKGROUND_TASK);
      console.log('[Background Task] Unregistered successfully.');
    }
  } catch (err) {
    console.warn('[Background Task] Unregister failed:', err);
  }
}