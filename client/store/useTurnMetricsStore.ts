import type { ChatTurnMetrics } from '../utils/chatTurnMetrics';

type TurnMetricsWithCreatedAt = ChatTurnMetrics & { createdAt?: number };

const MAX_CACHED_RECENT_TURNS = 100;

export const TURN_METRICS_DB_RETENTION = 500;

function compareTurnMetricsDesc(
  a: TurnMetricsWithCreatedAt,
  b: TurnMetricsWithCreatedAt
): number {
  return (b.createdAt ?? 0) - (a.createdAt ?? 0) || b.settledAt - a.settledAt;
}

const byMessageId = new Map<string, ChatTurnMetrics>();
const messageListeners = new Map<string, Set<() => void>>();
const feedListeners = new Set<() => void>();
let recentOrder: string[] = [];
let cachedRecent: readonly ChatTurnMetrics[] = [];

function rebuildRecentSnapshot(): void {
  const next: ChatTurnMetrics[] = [];
  for (const id of recentOrder) {
    const entry = byMessageId.get(id);
    if (entry) {
      next.push(entry);
    }
  }
  cachedRecent = next;
}

function notifyMessage(messageId: string): void {
  const listeners = messageListeners.get(messageId);
  if (!listeners) return;
  for (const listener of listeners) {
    listener();
  }
}

function notifyFeed(): void {
  for (const listener of feedListeners) {
    listener();
  }
}

export function subscribeMessageMetrics(messageId: string, listener: () => void): () => void {
  let set = messageListeners.get(messageId);
  if (!set) {
    set = new Set();
    messageListeners.set(messageId, set);
  }
  set.add(listener);
  return () => {
    const current = messageListeners.get(messageId);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      messageListeners.delete(messageId);
    }
  };
}

export function getMessageMetrics(messageId: string): ChatTurnMetrics | null {
  return byMessageId.get(messageId) ?? null;
}

export function subscribeTurnMetricsFeed(listener: () => void): () => void {
  feedListeners.add(listener);
  return () => {
    feedListeners.delete(listener);
  };
}

export function getRecentTurnMetrics(): readonly ChatTurnMetrics[] {
  return cachedRecent;
}

export function setTurnMetrics(metrics: ChatTurnMetrics): void {
  const ordered = [
    metrics,
    ...Array.from(byMessageId.values()).filter((entry) => entry.messageId !== metrics.messageId),
  ]
    .sort(compareTurnMetricsDesc)
    .slice(0, MAX_CACHED_RECENT_TURNS);
  byMessageId.clear();
  recentOrder = [];
  for (const entry of ordered) {
    byMessageId.set(entry.messageId, entry);
    recentOrder.push(entry.messageId);
  }
  rebuildRecentSnapshot();
  notifyMessage(metrics.messageId);
  notifyFeed();
}

export function seedTurnMetrics(entries: readonly ChatTurnMetrics[]): void {
  if (entries.length === 0) return;
  const affected = new Set<string>();
  for (const entry of entries) {
    byMessageId.set(entry.messageId, entry);
    affected.add(entry.messageId);
  }
  const merged = Array.from(byMessageId.values())
    .sort(compareTurnMetricsDesc)
    .slice(0, MAX_CACHED_RECENT_TURNS);
  byMessageId.clear();
  recentOrder = [];
  for (const entry of merged) {
    byMessageId.set(entry.messageId, entry);
    recentOrder.push(entry.messageId);
  }
  rebuildRecentSnapshot();
  for (const id of affected) {
    notifyMessage(id);
  }
  notifyFeed();
}

export function clearTurnMetricsForThread(
  threadId: string,
  keepMessageIds?: ReadonlySet<string>
): void {
  const removedIds: string[] = [];
  for (const [id, entry] of byMessageId.entries()) {
    if (entry.threadId === threadId && (!keepMessageIds || !keepMessageIds.has(id))) {
      byMessageId.delete(id);
      removedIds.push(id);
    }
  }
  if (removedIds.length === 0) return;
  const removedSet = new Set(removedIds);
  recentOrder = recentOrder.filter((id) => !removedSet.has(id));
  rebuildRecentSnapshot();
  for (const id of removedIds) {
    notifyMessage(id);
  }
  notifyFeed();
}

export function clearAllTurnMetrics(): void {
  const prevIds = Array.from(byMessageId.keys());
  byMessageId.clear();
  recentOrder = [];
  cachedRecent = [];
  for (const id of prevIds) {
    notifyMessage(id);
  }
  notifyFeed();
}
