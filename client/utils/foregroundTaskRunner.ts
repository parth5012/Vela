import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import * as BackgroundTask from 'expo-background-task';
import { scheduleGatedNotification } from './notificationGate';
import { db } from '../db/client';
import {
  taskExecutions,
  taskStepExecutions,
} from '../db/schema';
import { eq, and } from 'drizzle-orm';
import useForegroundTaskStore from '../store/useForegroundTaskStore';
import { counter, record } from './metrics';
import { nowMs } from './monotonicClock';
import { METRIC_NAMES } from './metricsCatalog';

export const VELA_FOREGROUND_TASK = 'vela-foreground-task';

export const FOREGROUND_NOTIFICATION_CHANNEL = 'vela-foreground-task';
export const FOREGROUND_NOTIFICATION_ID = 'vela-foreground-task-running';
export const APPROVAL_NOTIFICATION_ID = 'vela-approval-required';

async function presentNotification(identifier: string, content: any) {
  try {
    await Notifications.scheduleNotificationAsync({
      identifier,
      content,
      trigger: null,
    });
  } catch (error) {
    console.warn('[ForegroundTask] Failed to present notification:', error);
  }
}

export async function cancelNotification(identifier: string) {
  try {
    await Notifications.cancelScheduledNotificationAsync(identifier);
  } catch (error) {
    console.warn('[ForegroundTask] Failed to cancel notification:', error);
  }
}

export async function updateProgressNotification(
  executionId: string,
  stepIndex: number,
  stepCount: number,
  currentAction: string
) {
  await presentNotification(FOREGROUND_NOTIFICATION_ID, {
    title: `Vela Task Step ${stepIndex}/${stepCount}`,
    body: currentAction || 'Executing automation task...',
    data: { type: 'foreground_task', execution_id: executionId },
    sound: false,
    android: { channelId: FOREGROUND_NOTIFICATION_CHANNEL },
  });
}

export async function showApprovalNotification(
  executionId: string,
  action: string
) {
  await scheduleGatedNotification({
    identifier: APPROVAL_NOTIFICATION_ID,
    channel: 'approval',
    title: 'Vela needs your approval',
    body: action || 'A task requires your confirmation to continue.',
    channelId: 'vela_approval',
    android: {
      channelId: 'vela_approval',
      priority: Notifications.AndroidNotificationPriority.HIGH,
    },
    data: {
      type: 'approval_needed',
      execution_id: executionId,
    },
  });
}

TaskManager.defineTask(VELA_FOREGROUND_TASK, async (body: any) => {
  const error = body?.error;
  if (error) {
    console.error('[ForegroundTask] Task error:', error.message);
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
  const store = useForegroundTaskStore.getState();
  if (!store.isRunning || !store.execution_id) {
    return BackgroundTask.BackgroundTaskResult.Success;
  }
  if (!db) return BackgroundTask.BackgroundTaskResult.Failed;

  const startedAt = nowMs();
  let workRan = true;
  try {
    const execution = await db
      .select()
      .from(taskExecutions)
      .where(eq(taskExecutions.id, store.execution_id))
      .limit(1)
      .then((rows: any[]) => rows[0]);
    if (!execution) {
      workRan = false;
      return BackgroundTask.BackgroundTaskResult.Success;
    }

    counter(METRIC_NAMES.TASK_RUN_COUNT).inc();
    const stepCount = await db
      .select()
      .from(taskStepExecutions)
      .where(eq(taskStepExecutions.execution_id, execution.id));
    await updateProgressNotification(
      execution.id,
      execution.current_step_index + 1,
      stepCount.length,
      execution.last_action || 'Running...'
    );
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch (e) {
    console.error('[ForegroundTask] Task handler error:', e);
    return BackgroundTask.BackgroundTaskResult.Failed;
  } finally {
    if (workRan) {
      record(METRIC_NAMES.TASK_RUN_DURATION_MS, Math.max(0, nowMs() - startedAt));
    }
  }
});

function ensureActiveExecution(executionId: string, lastAction: string) {
  const { phase, dispatch } = useForegroundTaskStore.getState();
  if (phase.status === 'idle') {
    dispatch({ type: 'START_RUNNING', execution_id: executionId, lastAction });
  }
}

export async function cancelForegroundTask(executionId: string) {
  if (!db) return;
  await db
    .update(taskExecutions)
    .set({
      status: 'cancelled',
      completed_at: Date.now(),
      cancelled: true,
    })
    .where(eq(taskExecutions.id, executionId));

  ensureActiveExecution(executionId, 'Cancelling...');
  useForegroundTaskStore.getState().dispatch({
    type: 'CANCEL',
    execution_id: executionId,
    reason: 'Cancelled by user',
  });

  await cancelNotification(FOREGROUND_NOTIFICATION_ID);
  await cancelNotification(APPROVAL_NOTIFICATION_ID);
  console.log(`[ForegroundTask] Cancelled execution: ${executionId}`);
}

export async function pauseForApproval(
  executionId: string,
  action: string
) {
  if (!db) return;
  await db
    .update(taskExecutions)
    .set({
      status: 'interrupted',
      awaiting_approval: true,
    })
    .where(eq(taskExecutions.id, executionId));

  ensureActiveExecution(executionId, action);
  useForegroundTaskStore.getState().dispatch({
    type: 'REQUEST_APPROVAL',
    execution_id: executionId,
    pendingAction: {
      phase: 'awaiting_user',
      taskId: `fg_${executionId}`,
      toolName: 'foreground_task',
      target: action,
      conversationId: executionId,
      expiresAt: Date.now() + 120_000,
    },
  });

  await showApprovalNotification(executionId, action);
  console.log(`[ForegroundTask] Paused for approval: ${executionId}`);
}

export async function resumeForegroundTask(executionId: string) {
  if (!db) return;
  await db
    .update(taskExecutions)
    .set({
      status: 'running',
      awaiting_approval: false,
    })
    .where(eq(taskExecutions.id, executionId));

  const store = useForegroundTaskStore.getState();
  if (store.phase.status === 'idle') {
    store.dispatch({ type: 'START_RUNNING', execution_id: executionId, lastAction: 'Resumed' });
  } else {
    store.dispatch({
      type: 'RESUME',
      execution_id: executionId,
    });
  }

  await cancelNotification(APPROVAL_NOTIFICATION_ID);
  console.log(`[ForegroundTask] Resumed execution: ${executionId}`);
}

export async function markInterruptedOnStartup() {
  if (!db) return;
  try {
    await db
      .update(taskExecutions)
      .set({
        status: 'interrupted',
        interrupted: true,
      })
      .where(
        and(
          eq(taskExecutions.status, 'running'),
          eq(taskExecutions.cancelled, false)
        )
      );
    console.log('[ForegroundTask] Marked interrupted executions after restart');
  } catch (e) {
    console.error('[ForegroundTask] Failed to mark interrupted executions:', e);
  }
}
