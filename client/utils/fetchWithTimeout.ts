import { instrumentFetch, type FetchLike } from './networkMetrics';

const rawFetch: FetchLike<Response> = (input: RequestInfo | URL | string, init?: RequestInit) => {
  const target: RequestInfo = typeof input === 'string' ? input : 'href' in input ? input.href : input;
  // eslint-disable-next-line no-restricted-syntax -- canonical fetch wrapper (ADR-0006..0011)
  return fetch(target, init);
};

const instrumentedFetch = instrumentFetch(rawFetch);

// eslint-disable-next-line no-restricted-syntax -- canonical owner (ADR-0006..0011)
export async function fetchWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs: number,
): Promise<Response> {
  const callerSignal = options.signal ?? undefined;
  const controller = new AbortController();
  const onCallerAbort = () => controller.abort(callerSignal?.reason);
  if (callerSignal?.aborted) {
    controller.abort(callerSignal.reason);
  } else {
    callerSignal?.addEventListener?.('abort', onCallerAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await instrumentedFetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener?.('abort', onCallerAbort);
  }
}
