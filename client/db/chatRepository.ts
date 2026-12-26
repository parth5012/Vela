import { db } from './client';
import { threads, messages, operationLog, executedToolMarks, messageMetrics } from './schema';
import { eq, asc, desc, and, notInArray } from 'drizzle-orm';
import { useChatStore } from '../store/useChatStore';
import type { Thread, Message } from '../types/chat';
import { parseSafeDate } from '../utils/date';
import { perfTracker } from '../utils/perfTracker';
import { instrumentQuery, instrumentWrite } from '../utils/storageMetrics';
import { nowMs } from '../utils/monotonicClock';

/**
 * Local-first chat repository.
 *
 * SQLite is the source of truth for chat threads/messages on the device.
 * Every write goes through the zustand store (see useChatStore), which calls
 * into this module so rows are persisted locally. At launch the store hydrates
 * from here before any backend sync, so history renders without a connection.
 *
 * All functions are safe to call when the database is unavailable
 * (test / non-native environments): they no-op or return [].
 */

export function isLocalDbAvailable(): boolean {
  return !!db;
}

function toThreadRow(thread: Thread) {
  return {
    id: thread.id,
    title: thread.title,
    agent: thread.agent || 'personal assistant',
    updated_at: thread.updated_at,
    is_pinned: thread.is_pinned ?? false,
    active_skill: thread.active_skill ?? null,
  };
}

function toMessageRow(conversationId: string, message: Message) {
  return {
    id: message.id,
    conversation_id: conversationId,
    role: message.role,
    content: message.content,
    provider: 'local',
    created_at: message.created_at ? (parseSafeDate(message.created_at)?.getTime() ?? Date.now()) : Date.now(),
    pending: false,
    server_id: null as string | null,
  };
}

function fromThreadRow(row: any): Thread {
  return {
    id: row.id,
    title: row.title,
    agent: row.agent,
    updated_at: row.updated_at,
    is_pinned: !!row.is_pinned,
    active_skill: row.active_skill ?? undefined,
  };
}

function fromMessageRow(row: any): Message {
  const rawMs = Number(row.created_at);
  const timeMs = Number.isFinite(rawMs) && rawMs > 0 ? new Date(rawMs).getTime() : NaN;
  return {
    id: row.id,
    role: row.role,
    content: row.content,
    created_at: Number.isFinite(timeMs) ? new Date(timeMs).toISOString() : undefined,
  };
}

export async function saveThread(thread: Thread): Promise<void> {
  if (!db) return;
  const row = toThreadRow(thread);
  await instrumentWrite('thread_save', async () => {
    await db
      .insert(threads)
      .values(row)
      .onConflictDoUpdate({
        target: threads.id,
        set: {
          title: row.title,
          agent: row.agent,
          updated_at: row.updated_at,
          is_pinned: row.is_pinned,
          active_skill: row.active_skill,
        },
      });
  });
}

export async function saveThreads(threadList: Thread[]): Promise<void> {
  if (!db) return;
  for (const thread of threadList) {
    await saveThread(thread);
  }
}

export async function deleteThreadLocal(threadId: string): Promise<void> {
  if (!db) return;
  await instrumentWrite('thread_delete', async () => {
    await db.delete(messageMetrics).where(eq(messageMetrics.conversation_id, threadId));
    await db.delete(messages).where(eq(messages.conversation_id, threadId));
    await db.delete(operationLog).where(eq(operationLog.conversation_id, threadId));
    await db.delete(threads).where(eq(threads.id, threadId));
  });
}

export async function deleteMessageLocal(messageId: string): Promise<void> {
  if (!db) return;
  await instrumentWrite('message_delete', async () => {
    await db.delete(messageMetrics).where(eq(messageMetrics.message_id, messageId));
    await db.delete(messages).where(eq(messages.id, messageId));
  });
}

// Asynchronous WAL Background Write Queue: processes SQLite writes without blocking JS thread
const walWriteQueue: Array<() => Promise<void>> = [];
let isProcessingWalQueue = false;
const walIdleResolvers: Array<() => void> = [];

export async function flushWalWrites(): Promise<void> {
  if (!isProcessingWalQueue && walWriteQueue.length === 0) {
    return;
  }
  await new Promise<void>((resolve) => {
    walIdleResolvers.push(resolve);
  });
}

export function enqueueWalWrite(task: () => Promise<void>): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    walWriteQueue.push(async () => {
      try {
        await task();
        resolve();
      } catch (err) {
        reject(err);
      }
    });

    if (!isProcessingWalQueue) {
      isProcessingWalQueue = true;
      if (typeof queueMicrotask === 'function') {
        queueMicrotask(processWalQueue);
      } else {
        setTimeout(processWalQueue, 0);
      }
    }
  });
}

async function processWalQueue() {
  try {
    while (walWriteQueue.length > 0) {
      const nextTask = walWriteQueue.shift();
      if (nextTask) {
        try {
          await nextTask();
        } catch (err) {
          // Error ownership transfers to the WAL-queue caller, which owns retry/removal; swallowing here only keeps the drain loop moving.
        }
      }
    }
  } finally {
    isProcessingWalQueue = false;
    while (walIdleResolvers.length > 0) {
      const resolve = walIdleResolvers.shift();
      resolve?.();
    }
  }
}

export async function clearChatLocal(): Promise<void> {
  if (!db) return;
  await instrumentWrite('chat_clear', async () => {
    await db.delete(messageMetrics);
    await db.delete(messages);
    await db.delete(threads);
  });
}

export async function saveMessage(conversationId: string, message: Message): Promise<void> {
  return enqueueWalWrite(async () => {
    if (!db) return;
    try {
      const existingThread = await db.select({ id: threads.id }).from(threads).where(eq(threads.id, conversationId)).limit(1);
      if (!existingThread || existingThread.length === 0) {
        const memoryThread = useChatStore.getState().threads.find((t) => t.id === conversationId);
        if (memoryThread) {
          await saveThread(memoryThread);
        }
      }
    } catch (err) {
      // Thread existence check/auto-create is best-effort; the message insert below proceeds regardless.
    }

    const startedAt = nowMs();
    try {
      const row = toMessageRow(conversationId, message);
      await instrumentWrite('message_save', async () => {
        await db
          .insert(messages)
          .values(row)
          .onConflictDoUpdate({
            target: messages.id,
            set: {
              content: row.content,
              role: row.role,
              created_at: row.created_at,
            },
          });
      });
    } finally {
      perfTracker.recordMetric('sqlite_insert_duration_ms', Math.max(0, nowMs() - startedAt), 'ms');
    }
  });
}

/**
 * Queues a locally-created message for append-only sync: marks the message
 * row as pending and records an operation in `operation_log` so the next
 * flush pushes it to `/api/sync/push`. Idempotent per message id.
 */
export async function queueMessageForSync(conversationId: string, message: Message): Promise<void> {
  if (!db) return;
  try {
    const existingThread = await db.select({ id: threads.id }).from(threads).where(eq(threads.id, conversationId)).limit(1);
    if (!existingThread || existingThread.length === 0) {
      const memoryThread = useChatStore.getState().threads.find((t) => t.id === conversationId);
      if (memoryThread) {
        await saveThread(memoryThread);
      }
    }
  } catch (err) {
    // Thread existence check/auto-create is best-effort; the sync insert below proceeds regardless.
  }

  const row = toMessageRow(conversationId, message);

  await instrumentWrite('message_queue_sync', async () => {
    await db
      .insert(messages)
      .values({ ...row, pending: true })
      .onConflictDoUpdate({
        target: messages.id,
        set: {
          content: row.content,
          role: row.role,
          created_at: row.created_at,
          pending: true,
        },
      });

    await db.insert(operationLog).values({
      id: message.id,
      type: 'message',
      conversation_id: conversationId,
      // Provider must be 'android_client' so the backend's pull filter
      // (provider != android_client) does not echo the message back.
      payload: JSON.stringify({
        role: row.role,
        content: row.content,
        provider: 'android_client',
        created_at: row.created_at,
      }),
      created_at: row.created_at,
    }).onConflictDoNothing();
  });
}

/**
 * Marks a queued message as acknowledged by the backend after a successful
 * push: clears `pending` and records the server-side id.
 */
export async function markMessageSynced(messageId: string, serverId: string): Promise<void> {
  if (!db) return;
  await instrumentWrite('message_mark_synced', async () => {
    await db
      .update(messages)
      .set({ pending: false, server_id: serverId })
      .where(eq(messages.id, messageId));
  });
}

export async function saveMessagesBatch(conversationId: string, messageList: Message[]): Promise<void> {
  if (!db || messageList.length === 0) return;
  const startedAt = nowMs();
  try {
    await instrumentWrite('messages_batch_save', async () => {
      if (typeof db.transaction === 'function') {
        await db.transaction(async (tx: any) => {
          for (const message of messageList) {
            const row = toMessageRow(conversationId, message);
            await tx
              .insert(messages)
              .values(row)
              .onConflictDoUpdate({
                target: messages.id,
                set: {
                  content: row.content,
                  role: row.role,
                  created_at: row.created_at,
                },
              });
          }
        });
      } else {
        for (const message of messageList) {
          const row = toMessageRow(conversationId, message);
          await db
            .insert(messages)
            .values(row)
            .onConflictDoUpdate({
              target: messages.id,
              set: {
                content: row.content,
                role: row.role,
                created_at: row.created_at,
              },
            });
        }
      }
    });
  } finally {
    perfTracker.recordMetric('sqlite_insert_duration_ms', Math.max(0, nowMs() - startedAt), 'ms');
  }
}

export async function saveMessages(conversationId: string, messageList: Message[]): Promise<void> {
  return saveMessagesBatch(conversationId, messageList);
}

/**
 * Replaces the local message set for a conversation with the given list.
 * Used by branch/truncate so stale rows do not survive history edits.
 */
export async function replaceThreadMessages(conversationId: string, messageList: Message[]): Promise<void> {
  if (!db) return;
  await instrumentWrite('messages_replace', async () => {
    if (messageList.length === 0) {
      await db.delete(messages).where(eq(messages.conversation_id, conversationId));
    } else {
      const keepIds = messageList.map((m) => m.id);
      await db
        .delete(messages)
        .where(and(eq(messages.conversation_id, conversationId), notInArray(messages.id, keepIds)));
    }
  });
  await saveMessages(conversationId, messageList);
}

export async function loadThreads(): Promise<Thread[]> {
  if (!db) return [];
  return instrumentQuery('thread_list', async () => {
    const startedAt = nowMs();
    try {
      // Store keeps threads newest-first (createThread prepends, addMessage moves
      // to front); mirror that ordering so hydration renders the same list.
      const rows = await db.select().from(threads).orderBy(desc(threads.updated_at));
      return rows.map(fromThreadRow);
    } finally {
      perfTracker.recordMetric('sqlite_query_duration_ms', Math.max(0, nowMs() - startedAt), 'ms');
    }
  });
}

export async function loadMessages(conversationId: string): Promise<Message[]> {
  if (!db) return [];
  return instrumentQuery('history_load', async () => {
    const startedAt = nowMs();
    try {
      const rows = await db
        .select()
        .from(messages)
        .where(eq(messages.conversation_id, conversationId))
        .orderBy(asc(messages.created_at));
      return rows.map(fromMessageRow);
    } finally {
      perfTracker.recordMetric('sqlite_query_duration_ms', Math.max(0, nowMs() - startedAt), 'ms');
    }
  });
}

/**
 * Hydrates the chat store from SQLite (source of truth) at launch.
 *
 * Runs after AsyncStorage rehydration. If SQLite has threads, it wins over
 * the AsyncStorage cache. If SQLite is empty (first run after migration),
 * the existing store state is left untouched so we never wipe data.
 */
export async function hydrateChatFromLocalDb(): Promise<void> {
  if (!db) return;
  try {
    const threadList = await loadThreads();
    if (threadList.length === 0) return;

    const messagesByThread: Record<string, Message[]> = {};
    for (const thread of threadList) {
      const history = await loadMessages(thread.id);
      if (history.length > 0) {
        messagesByThread[thread.id] = history;
      }
    }

    useChatStore.setState((state) => {
      const mergedMessages = { ...state.messages };
      for (const [threadId, history] of Object.entries(messagesByThread)) {
        if (state.isThreadStreaming(threadId)) continue;
        mergedMessages[threadId] = history;
      }
      return {
        threads: threadList,
        messages: mergedMessages,
        activeThreadId: state.activeThreadId ?? threadList[0]?.id ?? null,
      };
    });
  } catch (error) {
    console.error('[ChatRepository] Failed to hydrate from local db:', error);
  }
}

/**
 * Check if a tool execution (message_key = messageId + '_' + callIndex) has already been dispatched.
 */
export async function isToolMarked(messageKey: string): Promise<boolean> {
  if (!db) return false;
  try {
    return await instrumentQuery('tool_mark_check', async () => {
      const rows = await db
        .select({ key: executedToolMarks.message_key })
        .from(executedToolMarks)
        .where(eq(executedToolMarks.message_key, messageKey))
        .limit(1);
      return rows.length > 0;
    });
  } catch (err) {
    console.error('[ChatRepository] Failed to check tool mark:', err);
    return false;
  }
}

/**
 * Persist an executed tool mark in SQLite before dispatching the action.
 */
export async function markToolExecuted(messageKey: string): Promise<void> {
  if (!db) return;
  try {
    await instrumentWrite('tool_mark_save', async () => {
      await db
        .insert(executedToolMarks)
        .values({
          message_key: messageKey,
          created_at: Date.now(),
        })
        .onConflictDoNothing();
    });
  } catch (err) {
    console.error('[ChatRepository] Failed to mark tool executed:', err);
  }
}
