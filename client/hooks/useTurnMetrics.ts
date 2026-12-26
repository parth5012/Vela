import { useCallback, useMemo, useSyncExternalStore } from 'react';
import type { ChatTurnMetrics } from '../utils/chatTurnMetrics';
import {
  getMessageMetrics,
  getRecentTurnMetrics,
  subscribeMessageMetrics,
  subscribeTurnMetricsFeed,
} from '../store/useTurnMetricsStore';

const NOOP_UNSUBSCRIBE = (): void => {};

const EMPTY_SUBSCRIBER = (): (() => void) => NOOP_UNSUBSCRIBE;

const NULL_SNAPSHOT = (): ChatTurnMetrics | null => null;

export function useTurnMetrics(messageId: string | undefined): ChatTurnMetrics | null {
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!messageId) {
        return EMPTY_SUBSCRIBER();
      }
      return subscribeMessageMetrics(messageId, onStoreChange);
    },
    [messageId]
  );

  const getSnapshot = useCallback((): ChatTurnMetrics | null => {
    if (!messageId) {
      return NULL_SNAPSHOT();
    }
    return getMessageMetrics(messageId);
  }, [messageId]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useRecentTurnMetrics(limit = 20): readonly ChatTurnMetrics[] {
  const entries = useSyncExternalStore(
    subscribeTurnMetricsFeed,
    getRecentTurnMetrics,
    getRecentTurnMetrics
  );

  return useMemo(() => entries.slice(0, Math.max(0, limit)), [entries, limit]);
}
