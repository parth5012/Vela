import { AppState, AppStateStatus, Platform } from 'react-native';
import { useOfflineStore } from '../store/useOfflineStore';
import { useConfigStore } from '../store/useConfigStore';
import { fetchWithTimeout } from './fetchWithTimeout';
import { nowMs } from './monotonicClock';
import { counter, record } from './metrics';
import { HEALTH_COLD_START_THRESHOLD_MS, METRIC_NAMES } from './metricsCatalog';

export interface HealthProbeResult {
  ok: boolean;
  status?: number;
  error?: string;
  latencyMs?: number;
}

export const BACKEND_HEALTH_TIMEOUT_MS = 90_000;

export function normalizeHealthUrl(apiUrl: string): string {
  let formatted = apiUrl.trim();
  if (!/^https?:\/\//i.test(formatted)) {
    formatted = 'https://' + formatted;
  }
  return formatted.replace(/\/+$/, '');
}

export async function checkBackendHealth(
  apiUrl: string,
  apiKey?: string,
  timeoutMs: number = BACKEND_HEALTH_TIMEOUT_MS
): Promise<boolean> {
  const result = await probeBackendHealth(apiUrl, apiKey, timeoutMs);
  return result.ok;
}

function recordProbeLatency(latencyMs: number): void {
  counter(METRIC_NAMES.HEALTH_PROBE_COUNT).inc();
  record(METRIC_NAMES.HEALTH_PROBE_RTT_MS, latencyMs);
  if (latencyMs > HEALTH_COLD_START_THRESHOLD_MS) {
    counter(METRIC_NAMES.HEALTH_PROBE_COLD_START_COUNT).inc();
  }
}

function buildProbeHeaders(apiKey?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (apiKey && apiKey.trim().length > 0) {
    headers.Authorization = `Bearer ${apiKey.trim()}`;
  }
  return headers;
}

function extractErrorDetails(err: unknown): { name: string; message: string } {
  if (err instanceof Error) {
    return { name: err.name, message: err.message };
  }
  if (err && typeof err === 'object') {
    const obj = err as { name?: unknown; message?: unknown };
    return {
      name: typeof obj.name === 'string' ? obj.name : '',
      message: typeof obj.message === 'string' ? obj.message : '',
    };
  }
  return { name: '', message: '' };
}

function buildProbeFailureResult(
  err: unknown,
  latencyMs: number,
  timeoutMs: number,
  externalSignal?: AbortSignal
): HealthProbeResult {
  const { name, message } = extractErrorDetails(err);
  const isAbort = Boolean(externalSignal?.aborted) && name === 'AbortError';
  const isTimeout = !externalSignal?.aborted && name === 'AbortError';

  recordProbeLatency(latencyMs);
  if (isAbort) {
    counter(METRIC_NAMES.HEALTH_PROBE_FAILURES_ABORT).inc();
  } else if (isTimeout) {
    counter(METRIC_NAMES.HEALTH_PROBE_FAILURES_TIMEOUT).inc();
  } else {
    counter(METRIC_NAMES.HEALTH_PROBE_FAILURES_NETWORK_ERROR).inc();
  }

  return {
    ok: false,
    error: isTimeout
      ? `Timed out after ${timeoutMs}ms`
      : isAbort
      ? 'Probe aborted'
      : message || 'Network request failed',
    latencyMs,
  };
}

export async function probeBackendHealth(
  apiUrl: string,
  apiKey?: string,
  timeoutMs: number = BACKEND_HEALTH_TIMEOUT_MS,
  externalSignal?: AbortSignal
): Promise<HealthProbeResult> {
  if (!apiUrl) {
    return { ok: false, error: 'No API URL provided' };
  }

  const base = normalizeHealthUrl(apiUrl);
  const start = nowMs();

  try {
    const response = await fetchWithTimeout(
      `${base}/health`,
      {
        method: 'GET',
        headers: buildProbeHeaders(apiKey),
        signal: externalSignal,
      },
      timeoutMs
    );

    const latencyMs = Math.max(0, nowMs() - start);
    recordProbeLatency(latencyMs);
    if (!response.ok) {
      counter(METRIC_NAMES.HEALTH_PROBE_FAILURES_HTTP_ERROR).inc();
    }

    return {
      ok: response.ok,
      status: response.status,
      latencyMs,
    };
  } catch (err: unknown) {
    const latencyMs = Math.max(0, nowMs() - start);
    return buildProbeFailureResult(err, latencyMs, timeoutMs, externalSignal);
  }
}

class HealthProbeManager {
  private intervalTimer: NodeJS.Timeout | null = null;
  private debounceTimer: NodeJS.Timeout | null = null;
  private isRunning = false;
  private currentAppState: AppStateStatus = 'active';
  private appStateSubscription: { remove: () => void } | null = null;
  private onlineListener: (() => void) | null = null;
  private offlineListener: (() => void) | null = null;
  private intervalMs: number = 30000;
  private probeInFlight: Promise<boolean> | null = null;
  private probeAbortController: AbortController | null = null;
  private probeConfigKey: string | null = null;
  private onConnectivityRestored: (() => void) | null = null;

  setOnConnectivityRestored(callback: (() => void) | null) {
    this.onConnectivityRestored = callback;
  }

  start(intervalMs: number = 30000) {
    if (this.isRunning) return;
    this.isRunning = true;
    this.intervalMs = intervalMs;

    this.executeProbe().catch(() => undefined);
    this.startInterval();

    try {
      this.currentAppState = AppState.currentState;
      const sub = AppState.addEventListener('change', (nextState: AppStateStatus) => {
        const wasBackground = this.currentAppState !== 'active';
        this.currentAppState = nextState;
        if (nextState === 'active') {
          if (wasBackground) {
            this.executeProbe().catch(() => undefined);
          }
          this.startInterval();
        } else {
          this.stopInterval();
        }
      });
      this.appStateSubscription = sub;
    } catch {
      // AppState may be absent in some test environments
    }

    if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      this.onlineListener = () => {
        useOfflineStore.getState().setOnline(true);
        this.debouncedProbe(2000);
      };
      this.offlineListener = () => {
        useOfflineStore.getState().setOnline(false);
      };

      window.addEventListener('online', this.onlineListener);
      window.addEventListener('offline', this.offlineListener);
    }
  }

  private startInterval() {
    if (this.intervalTimer) return;
    this.intervalTimer = setInterval(() => {
      if (this.currentAppState === 'active') {
        this.executeProbe().catch(() => undefined);
      }
    }, this.intervalMs);
  }

  private stopInterval() {
    if (this.intervalTimer) {
      clearInterval(this.intervalTimer);
      this.intervalTimer = null;
    }
  }

  stop() {
    this.isRunning = false;
    this.probeAbortController?.abort();
    this.probeAbortController = null;
    this.probeInFlight = null;
    this.probeConfigKey = null;
    useOfflineStore.getState().setIsChecking(false);
    this.stopInterval();
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.appStateSubscription) {
      this.appStateSubscription.remove();
      this.appStateSubscription = null;
    }
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      if (this.onlineListener) {
        window.removeEventListener('online', this.onlineListener);
        this.onlineListener = null;
      }
      if (this.offlineListener) {
        window.removeEventListener('offline', this.offlineListener);
        this.offlineListener = null;
      }
    }
  }

  debouncedProbe(delayMs: number = 2000) {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.executeProbe().catch(() => undefined);
    }, delayMs);
  }

  async executeProbe(): Promise<boolean> {
    const config = useConfigStore.getState();
    const configKey = `${config.connectionMode}|${config.apiUrl ?? ''}|${config.apiKey ?? ''}`;
    if (this.probeInFlight) {
      if (this.probeConfigKey === configKey) return this.probeInFlight;
      this.probeAbortController?.abort();
    }
    const controller = new AbortController();
    this.probeAbortController = controller;
    this.probeConfigKey = configKey;
    const probe = this.runProbe(controller.signal);
    this.probeInFlight = probe;
    try {
      return await probe;
    } finally {
      if (this.probeInFlight === probe) {
        this.probeInFlight = null;
        this.probeConfigKey = null;
      }
      if (this.probeAbortController === controller) this.probeAbortController = null;
    }
  }

  private async runProbe(externalSignal: AbortSignal): Promise<boolean> {
    const config = useConfigStore.getState();
    const offlineStore = useOfflineStore.getState();

    if (!config.isConfigured || !config.apiUrl || config.connectionMode !== 'server') {
      offlineStore.setBackendReachable(true);
      offlineStore.setIsChecking(false);
      offlineStore.setLastChecked(Date.now());
      return true;
    }

    if (!offlineStore.isOnline) {
      offlineStore.setIsChecking(false);
      return false;
    }

    offlineStore.setIsChecking(true);
    const result = await probeBackendHealth(
      config.apiUrl,
      config.apiKey,
      BACKEND_HEALTH_TIMEOUT_MS,
      externalSignal
    );
    if (externalSignal.aborted) {
      return result.ok;
    }
    const currentOffline = useOfflineStore.getState();
    const wasUnreachable = !currentOffline.isBackendReachable;
    const checkedAt = Date.now();
    currentOffline.setIsChecking(false);
    currentOffline.setBackendReachable(result.ok);
    currentOffline.setLastChecked(checkedAt);
    currentOffline.setLastHealthProbe({
      ok: result.ok,
      latencyMs: result.latencyMs ?? null,
      status: result.status,
      error: result.error,
      checkedAt,
    });

    if (wasUnreachable && result.ok && this.onConnectivityRestored) {
      this.onConnectivityRestored();
    }

    return result.ok;
  }
}

export const healthProbeManager = new HealthProbeManager();

export function startHealthProbeService(intervalMs: number = 30000): () => void {
  healthProbeManager.start(intervalMs);
  return () => healthProbeManager.stop();
}

export function stopHealthProbeService(): void {
  healthProbeManager.stop();
}
