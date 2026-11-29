/**
 * Module intent: single authoritative abort-on-timeout fetch wrapper.
 * The timeout is explicit so callers keep their own semantics (history sync
 * vs. stop-stream fire-and-forget) instead of hiding a default in this module.
 */

// eslint-disable-next-line no-restricted-syntax -- canonical owner (ADR-0006..0011)
export async function fetchWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}
