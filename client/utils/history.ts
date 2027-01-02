import { useChatStore } from '../store/useChatStore';
import type { Thread, Message } from '../types/chat';
import { useConfigStore } from '../store/useConfigStore';
import { fetchWithTimeout } from './fetchWithTimeout';
import { BACKEND_HEALTH_TIMEOUT_MS } from './healthProbe';

// A manual refresh can be the first request after a Render instance wakes;
// it needs the same cold-start budget as the connectivity checks.
const FETCH_TIMEOUT_MS = BACKEND_HEALTH_TIMEOUT_MS;

export const DEFAULT_THREAD_LIST_LIMIT = 30;
export const DEFAULT_HISTORY_PAGE_LIMIT = 12;

const inflightHistoryRequests = new Map<string, Promise<boolean>>();

function resolveCredentials(apiUrl?: string, apiKey?: string): { url: string; key: string } | null {
  const config = useConfigStore.getState();
  const effectiveApiUrl = (apiUrl || config.apiUrl || '').trim().replace(/\/+$/, '');
  const effectiveApiKey = (apiKey || config.apiKey || '').trim();
  if (!effectiveApiUrl || !effectiveApiKey) {
    return null;
  }
  return { url: effectiveApiUrl, key: effectiveApiKey };
}

export interface FetchThreadHistoryOptions {
  apiUrl?: string;
  apiKey?: string;
  limit?: number;
  beforeId?: string;
  view?: 'compact' | 'full';
}

/**
 * Fetches one page of a single thread's history from the backend using compact
 * read-time folding by default. Deduplicates concurrent requests for the same
 * thread/cursor and never overwrites a streaming thread or an unfolded message
 * with a folded server copy.
 */
export async function fetchThreadHistory(
  threadId: string,
  options: FetchThreadHistoryOptions = {}
): Promise<boolean> {
  if (!threadId) return false;
  const creds = resolveCredentials(options.apiUrl, options.apiKey);
  if (!creds) return false;

  const limit = options.limit ?? DEFAULT_HISTORY_PAGE_LIMIT;
  const view = options.view ?? 'compact';
  const inflightKey = `${threadId}:${view}:${options.beforeId ?? 'latest'}:${limit}`;
  const existingRequest = inflightHistoryRequests.get(inflightKey);
  if (existingRequest) return existingRequest;

  const task = (async () => {
    try {
      const params = new URLSearchParams();
      params.set('limit', String(limit));
      params.set('view', view);
      if (options.beforeId) {
        params.set('before_id', options.beforeId);
      }
      const res = await fetchWithTimeout(
        `${creds.url}/chat/threads/${encodeURIComponent(threadId)}?${params.toString()}`,
        {
          method: 'GET',
          headers: {
            'Authorization': `Bearer ${creds.key}`,
            'Accept': 'application/json',
          },
        },
        FETCH_TIMEOUT_MS
      );
      if (!res.ok) {
        return false;
      }
      const messages: Message[] = await res.json();
      if (!Array.isArray(messages)) {
        return false;
      }
      const state = useChatStore.getState();
      if (state.isThreadStreaming(threadId)) {
        return true;
      }
      const currentLocal = state.messages[threadId] || [];
      if (!options.beforeId && messages.length === 0 && currentLocal.length > 0) {
        return true;
      }
      const hasMoreHeader = res.headers?.get?.('x-has-more');
      const oldestIdHeader = res.headers?.get?.('x-oldest-id') || undefined;
      const hasMore =
        hasMoreHeader === 'true'
          ? true
          : hasMoreHeader === 'false'
            ? false
            : messages.length >= limit * 2;
      state.mergeHistoryPage(threadId, messages, {
        prepend: Boolean(options.beforeId),
        hasMore,
        oldestId: oldestIdHeader || messages[0]?.id,
      });
      return true;
    } catch (err) {
      console.warn(`[fetchThreadHistory] Failed for ${threadId}:`, err);
      return false;
    } finally {
      inflightHistoryRequests.delete(inflightKey);
    }
  })();

  inflightHistoryRequests.set(inflightKey, task);
  return task;
}

/**
 * Fetches the full raw content of a single folded message on demand and swaps
 * it into the store (plus SQLite).
 */
export async function fetchFullMessageContent(
  threadId: string,
  messageId: string,
  apiUrl?: string,
  apiKey?: string
): Promise<string | null> {
  const creds = resolveCredentials(apiUrl, apiKey);
  if (!creds || !threadId || !messageId) return null;
  try {
    const res = await fetchWithTimeout(
      `${creds.url}/chat/threads/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(messageId)}/full`,
      {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${creds.key}`,
          'Accept': 'application/json',
        },
      },
      FETCH_TIMEOUT_MS
    );
    if (!res.ok) return null;
    const payload = await res.json();
    if (!payload || typeof payload.content !== 'string') return null;
    useChatStore.getState().replaceMessageContent(threadId, messageId, payload.content, {
      folded: false,
      truncated: false,
      full_bytes: undefined,
      folded_summary: undefined,
    });
    return payload.content;
  } catch (err) {
    console.warn(`[fetchFullMessageContent] Failed for ${threadId}/${messageId}:`, err);
    return null;
  }
}

/**
 * Synchronizes chat history with the backend without N+1 fan-out:
 * 1. Fetches the bounded thread list (`GET /chat/threads?limit=30`).
 * 2. Selects the first thread as active if none is selected.
 * 3. Fetches only the active thread's latest compact page in the background.
 * Inactive threads load lazily when opened.
 */
export async function fetchMoreThreads(apiUrl?: string, apiKey?: string): Promise<boolean> {
  try {
    const creds = resolveCredentials(apiUrl, apiKey);
    const meta = useChatStore.getState().threadListMeta;
    if (!creds || !meta.hasMore || !meta.oldestId) {
      return false;
    }
    const params = new URLSearchParams();
    params.set('limit', String(DEFAULT_THREAD_LIST_LIMIT));
    params.set('before_id', meta.oldestId);
    const response = await fetchWithTimeout(
      `${creds.url}/chat/threads?${params.toString()}`,
      {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${creds.key}`,
          'Accept': 'application/json',
        },
      },
      FETCH_TIMEOUT_MS
    );
    if (!response.ok) return false;
    const threads: Thread[] = await response.json();
    const hasMoreHeader = response.headers?.get?.('x-has-more');
    const oldestIdHeader = response.headers?.get?.('x-oldest-id') || undefined;
    const hasMore =
      hasMoreHeader === 'true'
        ? true
        : hasMoreHeader === 'false'
          ? false
          : Array.isArray(threads) && threads.length >= DEFAULT_THREAD_LIST_LIMIT;
    useChatStore.getState().mergeThreadListPage(threads, {
      append: true,
      hasMore,
      oldestId: oldestIdHeader || (Array.isArray(threads) ? threads[threads.length - 1]?.id : undefined),
    });
    return true;
  } catch (err) {
    console.warn('[fetchMoreThreads] Failed to load older threads:', err);
    return false;
  }
}

export async function syncHistoryWithBackend(apiUrl?: string, apiKey?: string): Promise<boolean> {
  try {
    const creds = resolveCredentials(apiUrl, apiKey);
    if (!creds) {
      console.warn('[syncHistoryWithBackend] API URL or API Key is not configured.');
      return false;
    }

    const response = await fetchWithTimeout(
      `${creds.url}/chat/threads?limit=${DEFAULT_THREAD_LIST_LIMIT}`,
      {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${creds.key}`,
          'Accept': 'application/json',
        },
      },
      FETCH_TIMEOUT_MS
    );

    if (!response.ok) {
      console.error(`[syncHistoryWithBackend] Failed to fetch threads. Status: ${response.status}`);
      return false;
    }

    const threads: Thread[] = await response.json();
    const hasMoreHeader = response.headers?.get?.('x-has-more');
    const oldestIdHeader = response.headers?.get?.('x-oldest-id') || undefined;
    const hasMore =
      hasMoreHeader === 'true'
        ? true
        : hasMoreHeader === 'false'
          ? false
          : Array.isArray(threads) && threads.length >= DEFAULT_THREAD_LIST_LIMIT;
    const mergedOldestId =
      oldestIdHeader || (Array.isArray(threads) ? threads[threads.length - 1]?.id : undefined);
    useChatStore.getState().mergeThreadListPage(threads, {
      hasMore,
      oldestId: mergedOldestId,
    });

    const state = useChatStore.getState();
    let targetThreadId = state.activeThreadId;
    if (!targetThreadId && Array.isArray(threads) && threads.length > 0) {
      targetThreadId = threads[0].id;
      state.selectThread(targetThreadId);
    }

    if (targetThreadId) {
      fetchThreadHistory(targetThreadId, {
        apiUrl: creds.url,
        apiKey: creds.key,
        limit: DEFAULT_HISTORY_PAGE_LIMIT,
        view: 'compact',
      }).catch((err) => {
        console.error('[syncHistoryWithBackend] Error fetching active thread history:', err);
      });
    }

    return true;
  } catch (error) {
    console.error('[syncHistoryWithBackend] Failed to sync history with backend:', error);
    return false;
  }
}
