import { fetchWithTimeout } from '../utils/fetchWithTimeout';

type FetchInit = RequestInit & { signal?: AbortSignal };

function pendingFetch(captured: { init?: FetchInit; calls: number }) {
  return jest.fn(
    (_url: string, init?: FetchInit) =>
      new Promise<Response>((_resolve, reject) => {
        captured.init = init;
        captured.calls += 1;
        const signal = init?.signal;
        if (signal?.aborted) {
          reject(signal.reason ?? new Error('aborted'));
          return;
        }
        signal?.addEventListener(
          'abort',
          () => reject(signal.reason ?? new Error('aborted')),
          { once: true },
        );
      }),
  );
}

describe('fetchWithTimeout', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('honours a caller-provided AbortSignal instead of discarding it', async () => {
    const captured: { init?: FetchInit; calls: number } = { calls: 0 };
    globalThis.fetch = pendingFetch(captured) as unknown as typeof fetch;
    const caller = new AbortController();
    const reason = new Error('caller cancelled');
    const promise = fetchWithTimeout('https://example.test/x', { signal: caller.signal }, 5000);
    const assertion = expect(promise).rejects.toBe(reason);
    caller.abort(reason);
    await assertion;
    expect(captured.init?.signal).toBeDefined();
    expect(captured.init?.signal).not.toBe(caller.signal);
    expect(captured.init?.signal?.aborted).toBe(true);
  });

  it('rejects immediately when the caller signal is already aborted', async () => {
    const captured: { init?: FetchInit; calls: number } = { calls: 0 };
    globalThis.fetch = pendingFetch(captured) as unknown as typeof fetch;
    const caller = new AbortController();
    const reason = new Error('already done');
    caller.abort(reason);
    await expect(
      fetchWithTimeout('https://example.test/x', { signal: caller.signal }, 5000),
    ).rejects.toBe(reason);
    expect(captured.init?.signal?.aborted).toBe(true);
  });

  it('still aborts on timeout when no caller signal is provided', async () => {
    const captured: { init?: FetchInit; calls: number } = { calls: 0 };
    globalThis.fetch = pendingFetch(captured) as unknown as typeof fetch;
    await expect(fetchWithTimeout('https://example.test/x', {}, 20)).rejects.toThrow();
    expect(captured.init?.signal?.aborted).toBe(true);
  });

  it('passes caller options through and resolves on success', async () => {
    const ok = new Response('fine', { status: 200 });
    const seen: { init?: FetchInit } = {};
    globalThis.fetch = (async (_url: string, init?: FetchInit) => {
      seen.init = init;
      return ok;
    }) as unknown as typeof fetch;
    const caller = new AbortController();
    const res = await fetchWithTimeout(
      'https://example.test/x',
      { method: 'POST', headers: { 'x-test': '1' }, signal: caller.signal },
      5000,
    );
    expect(res).toBe(ok);
    expect(seen.init?.method).toBe('POST');
    expect(seen.init?.headers).toEqual({ 'x-test': '1' });
    expect(seen.init?.signal).toBeDefined();
    expect(seen.init?.signal).not.toBe(caller.signal);
  });
});
