import { counter, record, snapshot, type MetricsSnapshot } from './metrics';
import { nowMs } from './monotonicClock';
import { METRIC_NAMES } from './metricsCatalog';

export const NETWORK_ENDPOINTS = ['health', 'threads', 'messages', 'tasks', 'sync', 'other'] as const;
export type NetworkEndpoint = (typeof NETWORK_ENDPOINTS)[number];
export type HttpStatusBucket = '2xx' | '3xx' | '4xx' | '5xx';

const KEYWORDS: ReadonlyArray<{ key: NetworkEndpoint; needle: string }> = [
  { key: 'health', needle: 'health' },
  { key: 'threads', needle: 'thread' },
  { key: 'messages', needle: 'message' },
  { key: 'tasks', needle: 'task' },
  { key: 'sync', needle: 'sync' },
];

function urlPath(url: unknown): string {
  try {
    if (typeof Request !== 'undefined' && url instanceof Request) {
      return new URL(url.url).pathname;
    }
    if (typeof URL !== 'undefined' && url instanceof URL) {
      return url.pathname;
    }
    const str = String(url);
    try {
      return new URL(str).pathname;
    } catch {
      return str;
    }
  } catch {
    return String(url);
  }
}

export function classifyEndpoint(url: unknown): NetworkEndpoint {
  const path = urlPath(url).toLowerCase();
  let bestIdx = Infinity;
  let bestKey: NetworkEndpoint = 'other';
  for (const { key, needle } of KEYWORDS) {
    const idx = path.indexOf(needle);
    if (idx !== -1 && idx < bestIdx) {
      bestIdx = idx;
      bestKey = key;
    }
  }
  return bestKey;
}

export function countMetricName(endpoint: NetworkEndpoint | string): string {
  return `net.${endpoint}.count`;
}

export function durationMetricName(endpoint: NetworkEndpoint | string): string {
  return `net.${endpoint}.duration`;
}

export function errorsMetricName(endpoint: NetworkEndpoint | string): string {
  return `net.${endpoint}.errors`;
}

export function statusMetricName(endpoint: NetworkEndpoint | string, bucket: HttpStatusBucket): string {
  return `net.${endpoint}.status_${bucket}`;
}

export type FetchLike<TResponse = Response> = (
  input: RequestInfo | URL | string,
  init?: RequestInit
) => Promise<TResponse>;

export interface InstrumentFetchOptions {
  classify?: (url: unknown) => string;
}

function resolveStatusBucket(status: number): HttpStatusBucket | null {
  if (status >= 200 && status < 300) return '2xx';
  if (status >= 300 && status < 400) return '3xx';
  if (status >= 400 && status < 500) return '4xx';
  if (status >= 500 && status < 600) return '5xx';
  return null;
}

function extractUrlInput(input: RequestInfo | URL | string): string {
  if (typeof Request !== 'undefined' && input instanceof Request) {
    return input.url;
  }
  if (typeof URL !== 'undefined' && input instanceof URL) {
    return input.href;
  }
  return String(input);
}

function recordStatusBucket(endpoint: string, bucket: HttpStatusBucket): void {
  if (bucket === '2xx') counter(`net.${endpoint}.status_2xx`).inc();
  else if (bucket === '3xx') counter(`net.${endpoint}.status_3xx`).inc();
  else if (bucket === '4xx') counter(`net.${endpoint}.status_4xx`).inc();
  else counter(`net.${endpoint}.status_5xx`).inc();
}

function recordOutcome(
  endpoint: string,
  duration: number,
  response: unknown,
  thrown: unknown
): void {
  counter(`net.${endpoint}.count`).inc();
  record(`net.${endpoint}.duration`, duration);

  const respObj =
    response !== null && response !== undefined && typeof response === 'object'
      ? (response as { ok?: unknown; status?: unknown })
      : null;

  const status = typeof respObj?.status === 'number' ? respObj.status : null;
  if (status !== null) {
    const bucket = resolveStatusBucket(status);
    if (bucket !== null) {
      recordStatusBucket(endpoint, bucket);
    }
  }

  const okFailed = respObj?.ok === false;
  const statusFailed = status !== null && (status < 200 || status >= 300);
  if (thrown !== null || okFailed || statusFailed) {
    counter(`net.${endpoint}.errors`).inc();
  }
}

export function instrumentFetch<TResponse = Response>(
  fetchImpl: FetchLike<TResponse>,
  options?: InstrumentFetchOptions
): FetchLike<TResponse> {
  const classify = options?.classify ?? classifyEndpoint;
  return async (input: RequestInfo | URL | string, init?: RequestInit) => {
    const endpoint = classify(extractUrlInput(input));
    const startedAt = nowMs();
    let response: TResponse | undefined;
    let thrown: unknown = null;
    try {
      response = await fetchImpl(input, init);
    } catch (err) {
      thrown = err;
    }
    const duration = Math.max(0, nowMs() - startedAt);
    recordOutcome(endpoint, duration, response, thrown);
    if (thrown !== null) throw thrown;
    return response as TResponse;
  };
}

export const NET_DAILY_SUMMARY_METRIC = METRIC_NAMES.NET_DAILY_SUMMARY;

export interface DailySummary {
  endpoints: Record<string, { count: number; errors: number }>;
  totalRequests: number;
  totalErrors: number;
}

export function getNetworkSummary(snap?: MetricsSnapshot): DailySummary {
  const snapshot_ = snap ?? snapshot();
  const endpoints: Record<string, { count: number; errors: number }> = {};
  let totalRequests = 0;
  let totalErrors = 0;

  for (const ep of NETWORK_ENDPOINTS) {
    const c = snapshot_.counters[countMetricName(ep)] ?? 0;
    const e = snapshot_.counters[errorsMetricName(ep)] ?? 0;
    endpoints[ep] = { count: c, errors: e };
    totalRequests += c;
    totalErrors += e;
  }

  return { endpoints, totalRequests, totalErrors };
}

export function flushDailySummary(snap?: MetricsSnapshot): DailySummary {
  const summary = getNetworkSummary(snap);
  const alreadyReported = (snap ?? snapshot()).counters[NET_DAILY_SUMMARY_METRIC] ?? 0;
  const delta = Math.max(0, summary.totalRequests - alreadyReported);
  counter(NET_DAILY_SUMMARY_METRIC).inc(delta);
  return summary;
}
