jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

// The store imports the SQLite layer; stub it out so tests never load
// expo-sqlite (unavailable in jest). Null db makes repository calls no-op.
jest.mock('../db/client', () => ({
  db: null,
  expoDb: null,
  initializeDatabase: jest.fn(async () => {}),
  default: null,
}));

import { useChatStore } from '../store/useChatStore';
import { useConfigStore } from '../store/useConfigStore';
import {
  DEFAULT_HISTORY_PAGE_LIMIT,
  DEFAULT_THREAD_LIST_LIMIT,
  fetchFullMessageContent,
  fetchMoreThreads,
  fetchThreadHistory,
  syncHistoryWithBackend,
} from '../utils/history';

describe('syncHistoryWithBackend', () => {
  let originalFetch: typeof globalThis.fetch;

  beforeAll(() => {
    originalFetch = globalThis.fetch;
  });

  afterAll(() => {
    globalThis.fetch = originalFetch;
  });

  beforeEach(() => {
    useChatStore.getState().clearStore();
    useConfigStore.getState().clearConfig();
    jest.clearAllMocks();
  });

  it('should return false if API URL or API Key is missing', async () => {
    const success = await syncHistoryWithBackend();
    expect(success).toBe(false);
  });

  it('fetches bounded thread list and ONLY the active thread compact page (no N+1 fan-out)', async () => {
    useConfigStore.getState().setConfig('https://api.vela.local', 'test-key');

    const mockThreads = [
      { id: 'thread-1', title: 'Thread 1', updated_at: '2026-07-05T00:00:00Z' },
      { id: 'thread-2', title: 'Thread 2', updated_at: '2026-07-05T01:00:00Z' },
    ];

    const mockMessages1 = [
      { id: 'msg-1', role: 'user' as const, content: 'hello 1' },
      { id: 'msg-2', role: 'assistant' as const, content: 'hi 1', folded: true, full_bytes: 4000 },
    ];

    const fetchMock = jest.fn((url: string, options: any) => {
      expect(options.headers.Authorization).toBe('Bearer test-key');

      if (url === `https://api.vela.local/chat/threads?limit=${DEFAULT_THREAD_LIST_LIMIT}`) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve(mockThreads),
        } as any);
      }
      if (url.includes('/chat/threads/thread-1?')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new Map([['x-has-more', 'true'], ['x-oldest-id', 'exp-1']]),
          json: () => Promise.resolve(mockMessages1),
        } as any);
      }

      return Promise.reject(new Error('Unexpected URL: ' + url));
    });

    globalThis.fetch = fetchMock as any;

    const success = await syncHistoryWithBackend();
    expect(success).toBe(true);
    expect(useChatStore.getState().threads).toEqual(mockThreads);
    expect(useChatStore.getState().activeThreadId).toBe('thread-1');

    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(useChatStore.getState().messages['thread-1']).toEqual(mockMessages1);
    expect(useChatStore.getState().messages['thread-2']).toBeUndefined();
    expect(useChatStore.getState().threadMeta['thread-1']?.hasMore).toBe(true);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledWith(
      `https://api.vela.local/chat/threads?limit=${DEFAULT_THREAD_LIST_LIMIT}`,
      expect.any(Object)
    );
    expect(fetchMock).toHaveBeenCalledWith(
      `https://api.vela.local/chat/threads/thread-1?limit=${DEFAULT_HISTORY_PAGE_LIMIT}&view=compact`,
      expect.any(Object)
    );
  });

  it('should not change active thread if one is already selected', async () => {
    useConfigStore.getState().setConfig('https://api.vela.local', 'test-key');
    useChatStore.getState().selectThread('already-active');

    const mockThreads = [
      { id: 'thread-1', title: 'Thread 1', updated_at: '2026-07-05T00:00:00Z' },
    ];

    globalThis.fetch = jest.fn((url: string) => {
      if (url.includes('/chat/threads?')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve(mockThreads),
        } as any);
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve([]),
      } as any);
    }) as any;

    const success = await syncHistoryWithBackend();
    expect(success).toBe(true);
    expect(useChatStore.getState().activeThreadId).toBe('already-active');
  });

  it('should handle failures gracefully and return false', async () => {
    useConfigStore.getState().setConfig('https://api.vela.local', 'test-key');

    globalThis.fetch = jest.fn().mockImplementation(() =>
      Promise.resolve({
        ok: false,
        status: 500,
      } as any)
    ) as any;

    const success = await syncHistoryWithBackend();
    expect(success).toBe(false);
  });

  it('should support passing apiUrl and apiKey parameters directly', async () => {
    const mockThreads = [
      { id: 'thread-p1', title: 'Param Thread', updated_at: '2026-07-05T02:00:00Z' },
    ];

    const fetchMock = jest.fn((url: string, options: any) => {
      expect(options.headers.Authorization).toBe('Bearer param-key');
      if (url.includes('/chat/threads?')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve(mockThreads),
        } as any);
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve([]),
      } as any);
    });

    globalThis.fetch = fetchMock as any;

    const success = await syncHistoryWithBackend('https://api.param.local', 'param-key');
    expect(success).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      `https://api.param.local/chat/threads?limit=${DEFAULT_THREAD_LIST_LIMIT}`,
      expect.any(Object)
    );
    expect(useChatStore.getState().threads).toEqual(mockThreads);
  });

  it('preserves unfolded local messages when compact sync returns folded versions', async () => {
    useConfigStore.getState().setConfig('https://api.vela.local', 'test-key');
    useChatStore.getState().setHistory('thread-keep', [
      { id: 'ast-1', role: 'assistant', content: '<thought>FULL</thought>Answer', folded: false },
    ]);

    globalThis.fetch = jest.fn(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve([
            { id: 'ast-1', role: 'assistant', content: '<thought>[omitted 4 B]</thought>Answer', folded: true },
          ]),
      } as any)
    ) as any;

    const ok = await fetchThreadHistory('thread-keep');
    expect(ok).toBe(true);
    expect(useChatStore.getState().messages['thread-keep'][0].content).toBe(
      '<thought>FULL</thought>Answer'
    );
    expect(useChatStore.getState().messages['thread-keep'][0].folded).toBe(false);
  });

  it('fetches full content for a single folded message on demand', async () => {
    useConfigStore.getState().setConfig('https://api.vela.local', 'test-key');
    useChatStore.getState().setHistory('thread-full', [
      { id: 'ast-1', role: 'assistant', content: '<thought>[omitted 2 KB]</thought>Answer', folded: true },
    ]);

    globalThis.fetch = jest.fn((url: string) => {
      expect(url).toBe('https://api.vela.local/chat/threads/thread-full/messages/ast-1/full');
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            id: 'ast-1',
            role: 'assistant',
            content: '<thought>Complete trace</thought>Answer',
            folded: false,
          }),
      } as any);
    }) as any;

    const full = await fetchFullMessageContent('thread-full', 'ast-1');
    expect(full).toBe('<thought>Complete trace</thought>Answer');
    expect(useChatStore.getState().messages['thread-full'][0].folded).toBe(false);
    expect(useChatStore.getState().messages['thread-full'][0].full_bytes).toBeUndefined();
    expect(useChatStore.getState().messages['thread-full'][0].content).toBe(
      '<thought>Complete trace</thought>Answer'
    );
  });

  it('merges thread list pagination headers and preserves older threads on refresh', async () => {
    useConfigStore.getState().setConfig('https://api.vela.local', 'test-key');
    useChatStore.setState({
      threads: [
        { id: 't-old', title: 'Old', updated_at: '2026-01-01T00:00:00Z' },
      ],
      threadListMeta: { hasMore: false },
    });

    const headersFor = (more: boolean, oldest: string) => ({
      get: (k: string) => (k.toLowerCase() === 'x-has-more' ? String(more) : k.toLowerCase() === 'x-oldest-id' ? oldest : null),
    });

    globalThis.fetch = jest.fn((url: string) => {
      if (url.includes('before_id=t-2')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: headersFor(false, 't-3'),
          json: () => Promise.resolve([{ id: 't-3', title: 'T3', updated_at: '2026-01-02T00:00:00Z' }]),
        } as any);
      }
      if (url.includes('/chat/threads?limit=')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: headersFor(true, 't-2'),
          json: () =>
            Promise.resolve([
              { id: 't-1', title: 'T1', updated_at: '2026-01-04T00:00:00Z' },
              { id: 't-2', title: 'T2', updated_at: '2026-01-03T00:00:00Z' },
            ]),
        } as any);
      }
      return Promise.resolve({ ok: true, status: 200, headers: headersFor(false, ''), json: () => Promise.resolve([]) } as any);
    }) as any;

    expect(await syncHistoryWithBackend()).toBe(true);
    expect(useChatStore.getState().threads.map((t) => t.id)).toEqual(['t-1', 't-2', 't-old']);
    expect(useChatStore.getState().threadListMeta).toEqual({ hasMore: true, oldestId: 't-2' });

    expect(await fetchMoreThreads()).toBe(true);
    expect(useChatStore.getState().threads.map((t) => t.id)).toEqual(['t-1', 't-2', 't-old', 't-3']);
    expect(useChatStore.getState().threadListMeta.hasMore).toBe(false);
  });

  it('keeps already-loaded older messages when refreshing a partial latest page', () => {
    useChatStore.getState().mergeHistoryPage(
      't-page',
      [
        { id: 'usr-1', role: 'user', content: 'Q1' },
        { id: 'ast-1', role: 'assistant', content: 'A1' },
        { id: 'usr-2', role: 'user', content: 'Q2' },
        { id: 'ast-2', role: 'assistant', content: 'A2' },
      ],
      { hasMore: true, oldestId: 'usr-1' }
    );

    useChatStore.getState().mergeHistoryPage(
      't-page',
      [
        { id: 'usr-2', role: 'user', content: 'Q2' },
        { id: 'ast-2', role: 'assistant', content: 'A2 updated' },
      ],
      { prepend: false, hasMore: true, oldestId: 'usr-2' }
    );

    const msgs = useChatStore.getState().messages['t-page'];
    expect(msgs.map((m) => m.id)).toEqual(['usr-1', 'ast-1', 'usr-2', 'ast-2']);
    expect(msgs[3].content).toBe('A2 updated');
    expect(useChatStore.getState().threadMeta['t-page'].oldestId).toBe('usr-1');
  });

  it('waits through a backend cold start instead of aborting at 15s', async () => {
    jest.useFakeTimers();
    let capturedSignal: AbortSignal | undefined;
    let resolveFetch: (response: unknown) => void = () => {};
    globalThis.fetch = jest.fn().mockImplementation((_url: string, init?: RequestInit) => {
      capturedSignal = init?.signal ?? undefined;
      return new Promise((resolve) => {
        resolveFetch = resolve;
      });
    }) as any;

    try {
      const pending = syncHistoryWithBackend('https://api.vela.local', 'test-key');
      await Promise.resolve();
      jest.advanceTimersByTime(20_000);
      expect(capturedSignal?.aborted).toBe(false);

      resolveFetch({ ok: true, status: 200, json: () => Promise.resolve([]) });
      await expect(pending).resolves.toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });
});
