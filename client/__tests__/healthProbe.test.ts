import { reset, snapshot } from '../utils/metrics';
import { METRIC_NAMES } from '../utils/metricsCatalog';
import { countMetricName, durationMetricName, errorsMetricName } from '../utils/networkMetrics';
import {
  probeBackendHealth,
  healthProbeManager,
} from '../utils/healthProbe';
import { useOfflineStore } from '../store/useOfflineStore';
import { useConfigStore } from '../store/useConfigStore';

describe('healthProbe metrics and store wiring', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    reset();
    useOfflineStore.getState().reset();
    useConfigStore.setState({
      isConfigured: true,
      connectionMode: 'server',
      apiUrl: 'https://node.vela.test',
      apiKey: 'test-probe-key',
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    healthProbeManager.stop();
    jest.restoreAllMocks();
  });

  it('routes through fetchWithTimeout and nowMs() and emits health + net metrics', async () => {
    let clock = [100, 100, 220, 220];
    jest.spyOn(globalThis.performance, 'now').mockImplementation(() => clock.shift() ?? 220);
    globalThis.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200 }) as unknown as typeof fetch;

    const result = await probeBackendHealth('https://node.vela.test', 'key');

    expect(result).toEqual({ ok: true, status: 200, latencyMs: 120 });
    const snap = snapshot();
    expect(snap.counters[METRIC_NAMES.HEALTH_PROBE_COUNT]).toBe(1);
    expect(snap.stats[METRIC_NAMES.HEALTH_PROBE_RTT_MS]).toMatchObject({ count: 1, max: 120 });
    expect(snap.counters[METRIC_NAMES.HEALTH_PROBE_COLD_START_COUNT]).toBeUndefined();
    expect(snap.counters[countMetricName('health')]).toBe(1);
    expect(snap.stats[durationMetricName('health')]).toMatchObject({ count: 1 });
    expect(snap.counters[errorsMetricName('health')]).toBeUndefined();
  });

  it('increments health.probe.cold_start_count only when latency exceeds 5000ms', async () => {
    let clock = [0, 0, 5000, 5000];
    jest.spyOn(globalThis.performance, 'now').mockImplementation(() => clock.shift() ?? 5000);
    globalThis.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200 }) as unknown as typeof fetch;

    await probeBackendHealth('https://node.vela.test', 'key');
    expect(snapshot().counters[METRIC_NAMES.HEALTH_PROBE_COLD_START_COUNT]).toBeUndefined();

    clock = [0, 0, 5001, 5001];
    await probeBackendHealth('https://node.vela.test', 'key');
    expect(snapshot().counters[METRIC_NAMES.HEALTH_PROBE_COLD_START_COUNT]).toBe(1);
  });

  it('records failure reason counters for http_error, network_error, timeout, and abort', async () => {
    globalThis.fetch = jest.fn().mockResolvedValue({ ok: false, status: 503 }) as unknown as typeof fetch;
    await probeBackendHealth('https://node.vela.test', 'key');
    expect(snapshot().counters[METRIC_NAMES.HEALTH_PROBE_FAILURES_HTTP_ERROR]).toBe(1);

    globalThis.fetch = jest.fn().mockRejectedValue(new Error('ECONNREFUSED')) as unknown as typeof fetch;
    await probeBackendHealth('https://node.vela.test', 'key');
    expect(snapshot().counters[METRIC_NAMES.HEALTH_PROBE_FAILURES_NETWORK_ERROR]).toBe(1);

    const abortErr = new Error('Timed out');
    abortErr.name = 'AbortError';
    globalThis.fetch = jest.fn().mockRejectedValue(abortErr) as unknown as typeof fetch;
    const timeoutRes = await probeBackendHealth('https://node.vela.test', 'key', 250);
    expect(timeoutRes.error).toBe('Timed out after 250ms');
    expect(snapshot().counters[METRIC_NAMES.HEALTH_PROBE_FAILURES_TIMEOUT]).toBe(1);

    const externalController = new AbortController();
    externalController.abort();
    const abortRes = await probeBackendHealth(
      'https://node.vela.test',
      'key',
      250,
      externalController.signal
    );
    expect(abortRes.error).toBe('Probe aborted');
    expect(snapshot().counters[METRIC_NAMES.HEALTH_PROBE_FAILURES_ABORT]).toBe(1);
  });

  it('stores lastHealthProbe in useOfflineStore when HealthProbeManager runs a probe', async () => {
    let clock = [10, 10, 55, 55];
    jest.spyOn(globalThis.performance, 'now').mockImplementation(() => clock.shift() ?? 55);
    globalThis.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200 }) as unknown as typeof fetch;

    const ok = await healthProbeManager.executeProbe();
    expect(ok).toBe(true);

    const lastProbe = useOfflineStore.getState().lastHealthProbe;
    expect(lastProbe).not.toBeNull();
    expect(lastProbe?.ok).toBe(true);
    expect(lastProbe?.status).toBe(200);
    expect(lastProbe?.latencyMs).toBe(45);
    expect(typeof lastProbe?.checkedAt).toBe('number');
  });
});
