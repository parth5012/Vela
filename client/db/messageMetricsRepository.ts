import { desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from './client';
import { flushWalWrites } from './chatRepository';
import { messageMetrics } from './schema';
import { parseChatTurnMetrics, type ChatTurnMetrics } from '../utils/chatTurnMetrics';
import { counter } from '../utils/metrics';
import { METRIC_NAMES } from '../utils/metricsCatalog';
import { instrumentQuery, instrumentWrite } from '../utils/storageMetrics';

type TurnMetricsWithCreatedAt = ChatTurnMetrics & { createdAt?: number };

function isDbAvailable(): boolean {
  return Boolean(
    db &&
      typeof db.select === 'function' &&
      typeof db.insert === 'function' &&
      typeof db.delete === 'function'
  );
}

function isForeignKeyConstraintError(err: unknown): boolean {
  const message =
    err instanceof Error
      ? err.message
      : typeof err === 'object' && err !== null && 'message' in err
        ? String((err as { message?: unknown }).message)
        : String(err);
  return /FOREIGN KEY constraint failed|SQLITE_CONSTRAINT_FOREIGNKEY/i.test(message);
}

async function upsertTurnMetricsRow(row: {
  message_id: string;
  conversation_id: string;
  turn_id: string;
  engine: string;
  created_at: number;
  data: string;
}): Promise<void> {
  await db
    .insert(messageMetrics)
    .values(row)
    .onConflictDoUpdate({
      target: messageMetrics.message_id,
      set: {
        conversation_id: row.conversation_id,
        turn_id: row.turn_id,
        engine: row.engine,
        created_at: row.created_at,
        data: row.data,
      },
    });
}

export async function saveTurnMetrics(metrics: ChatTurnMetrics): Promise<void> {
  if (!isDbAvailable()) return;
  await flushWalWrites?.();
  await instrumentWrite('messageMetrics.saveTurnMetrics', async () => {
    const m = metrics as TurnMetricsWithCreatedAt;
    const createdAt =
      typeof m.createdAt === 'number' && Number.isFinite(m.createdAt) ? m.createdAt : Date.now();
    const row = {
      message_id: metrics.messageId,
      conversation_id: metrics.threadId,
      turn_id: metrics.messageId,
      engine: metrics.engine,
      created_at: createdAt,
      data: JSON.stringify(metrics),
    };
    try {
      await upsertTurnMetricsRow(row);
    } catch (err) {
      let lastErr: unknown = err;
      for (let attempt = 1; attempt <= 3 && isForeignKeyConstraintError(lastErr); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 25 * attempt));
        await flushWalWrites?.();
        try {
          await upsertTurnMetricsRow(row);
          return;
        } catch (retryErr) {
          lastErr = retryErr;
        }
      }
      if (!isForeignKeyConstraintError(lastErr)) {
        throw lastErr;
      }
      console.warn(
        '[messageMetricsRepository] Skipping turn metrics save; parent message missing:',
        metrics.messageId,
        lastErr
      );
    }
  });
}

function parseRows(rows: Array<{ data: unknown; created_at?: number }>): ChatTurnMetrics[] {
  const parsedList: ChatTurnMetrics[] = [];
  for (const row of rows) {
    const parsed = parseChatTurnMetrics(row.data) as TurnMetricsWithCreatedAt | null;
    if (parsed) {
      const withCreatedAt: TurnMetricsWithCreatedAt =
        parsed.createdAt !== undefined
          ? parsed
          : typeof row.created_at === 'number' && Number.isFinite(row.created_at)
            ? { ...parsed, createdAt: row.created_at }
            : parsed;
      parsedList.push(withCreatedAt);
    }
  }
  return parsedList;
}

export async function loadTurnMetricsForThread(
  conversationId: string,
  limit: number = 200
): Promise<ChatTurnMetrics[]> {
  if (!isDbAvailable()) return [];
  const safeLimit = Number.isFinite(limit) ? Math.floor(limit) : 200;
  if (safeLimit <= 0) return [];
  return instrumentQuery('messageMetrics.loadTurnMetricsForThread', async () => {
    const rows = await db
      .select({ data: messageMetrics.data, created_at: messageMetrics.created_at })
      .from(messageMetrics)
      .where(eq(messageMetrics.conversation_id, conversationId))
      .orderBy(desc(messageMetrics.created_at), desc(sql`rowid`))
      .limit(safeLimit);
    return parseRows(rows);
  });
}

export async function loadRecentTurnMetrics(limit: number = 100): Promise<ChatTurnMetrics[]> {
  if (!isDbAvailable()) return [];
  const safeLimit = Number.isFinite(limit) ? Math.floor(limit) : 100;
  if (safeLimit <= 0) return [];
  return instrumentQuery('messageMetrics.loadRecentTurnMetrics', async () => {
    const rows = await db
      .select({ data: messageMetrics.data, created_at: messageMetrics.created_at })
      .from(messageMetrics)
      .orderBy(desc(messageMetrics.created_at), desc(sql`rowid`))
      .limit(safeLimit);
    return parseRows(rows);
  });
}

let pruneInFlight: Promise<number> | null = null;

export function pruneTurnMetrics(keep: number = 500): Promise<number> {
  if (pruneInFlight) return pruneInFlight;
  pruneInFlight = pruneTurnMetricsImpl(keep).finally(() => {
    pruneInFlight = null;
  });
  return pruneInFlight;
}

async function pruneTurnMetricsImpl(keep: number): Promise<number> {
  if (!isDbAvailable()) return 0;
  const safeKeep = Number.isFinite(keep) ? Math.max(0, Math.floor(keep)) : 500;
  const rows: Array<{ message_id: string }> = await instrumentQuery(
    'messageMetrics.pruneTurnMetrics.select',
    () =>
      db
        .select({ message_id: messageMetrics.message_id })
        .from(messageMetrics)
        .orderBy(desc(messageMetrics.created_at), desc(sql`rowid`))
  );
  if (rows.length <= safeKeep) return 0;
  const toDelete = rows.slice(safeKeep).map((r) => r.message_id);
  await instrumentWrite('messageMetrics.pruneTurnMetrics.delete', async () => {
    const chunkSize = 200;
    for (let i = 0; i < toDelete.length; i += chunkSize) {
      const chunk = toDelete.slice(i, i + chunkSize);
      await db.delete(messageMetrics).where(inArray(messageMetrics.message_id, chunk));
    }
  });
  counter(METRIC_NAMES.STORAGE_PRUNE_COUNT).inc(toDelete.length);
  return toDelete.length;
}

export async function clearAllTurnMetricsDb(): Promise<void> {
  if (!isDbAvailable()) return;
  await instrumentWrite('messageMetrics.clearAllTurnMetricsDb', async () => {
    await db.delete(messageMetrics);
  });
}
