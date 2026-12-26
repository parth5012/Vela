/**
 * Tests for the client-side metrics module (utils/metrics.ts).
 *
 * Test discipline: no Date.now()/performance.now() wall-clock deltas.
 * Timer behavior uses a scripted fake clock, and all assertions are on
 * counts, sample contents, and persisted bytes/events.
 */
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  METRICS_STORAGE_KEY,
  MAX_METRIC_SAMPLES,
  countOf,
  counter,
  flush,
  histogram,
  latestSample,
  load,
  percentile,
  record,
  reset,
  clearPersistedMetrics,
  snapshot,
  snapshotWindow,
  timer,
  toJSON,
  type MetricsSnapshot,
} from '../utils/metrics';

describe('metrics', () => {
  beforeEach(() => {
    reset();
  });

  describe('counters', () => {
    it('increments by 1 by default and accumulates the total', () => {
      const c = counter('messages_sent');
      c.inc();
      c.inc();

      expect(snapshot().counters['messages_sent']).toBe(2);
    });

    it('increments by an explicit amount', () => {
      counter('tokens_used').inc(5);

      expect(snapshot().counters['tokens_used']).toBe(5);
    });

    it('records one sample per increment event', () => {
      const c = counter('messages_sent');
      c.inc();
      c.inc(3);

      const events = snapshot().samples.filter((s) => s.name === 'messages_sent');
      expect(events).toHaveLength(2);
      expect(events.every((s) => s.kind === 'counter')).toBe(true);
      expect(events.map((s) => s.value)).toEqual([1, 3]);
    });
  });

  describe('record', () => {
    it('records a histogram sample directly', () => {
      record('tok_per_sec', 42.5);

      const events = snapshot().samples;
      expect(events).toHaveLength(1);
      expect(events[0]?.name).toBe('tok_per_sec');
      expect(events[0]?.value).toBe(42.5);
      expect(events[0]?.kind).toBe('histogram');
    });
  });

  describe('timer', () => {
    it('start/stop records exactly one timer sample of the scripted duration', () => {
      // Scripted fake clock: deterministic, asserts no real wallClock deltas.
      let fakeTime = 1000;
      const clockSpy = jest
        .spyOn(globalThis.performance, 'now')
        .mockImplementation(() => fakeTime);

      const t = timer('first_token_ms');
      t.start();
      fakeTime = 1005;
      const duration = t.stop();

      expect(duration).toBe(5);

      const events = snapshot().samples.filter((s) => s.name === 'first_token_ms');
      expect(events).toHaveLength(1);
      expect(events[0]?.value).toBe(5);
      expect(events[0]?.kind).toBe('timer');

      clockSpy.mockRestore();
    });

    it('stop without start records nothing and returns null', () => {
      const duration = timer('never_started').stop();

      expect(duration).toBeNull();
      expect(snapshot().samples).toHaveLength(0);
    });

    it('stop expires the start mark so each interval is measured once', () => {
      let fakeTime = 0;
      const clockSpy = jest
        .spyOn(globalThis.performance, 'now')
        .mockImplementation(() => fakeTime);

      const t = timer('interval_ms');
      t.start();
      fakeTime = 10;
      t.stop();
      // Without a new start() there is no pending interval left.
      expect(t.stop()).toBeNull();

      const events = snapshot().samples.filter((s) => s.name === 'interval_ms');
      expect(events).toHaveLength(1);
      expect(events[0]?.value).toBe(10);

      clockSpy.mockRestore();
    });
  });

  describe('histogram', () => {
    it('captures observed values with summarized stats', () => {
      const h = histogram('latency_ms');
      h.observe(10);
      h.observe(20);
      h.observe(30);

      const snap: MetricsSnapshot = snapshot();
      const stats = snap.stats['latency_ms'];
      expect(stats).toEqual({
        count: 3,
        sum: 60,
        min: 10,
        max: 30,
        mean: 20,
      });
      expect(snap.counters['latency_ms']).toBeUndefined();
    });

    it('ignores non-finite values', () => {
      histogram('latency_ms').observe(Number.NaN);

      expect(snapshot().samples).toHaveLength(0);
    });
  });

  describe('bounded ring buffer', () => {
    it('evicts the oldest samples beyond the 1,000-sample cap', () => {
      record('oldest', 1);
      for (let i = 0; i < 1005; i++) {
        record('bulk', i);
      }

      const snap = snapshot();
      expect(snap.samples).toHaveLength(1000);
      // The oldest sample ('oldest') was evicted by the newer bulk samples.
      expect(snap.samples.some((s) => s.name === 'oldest')).toBe(false);
      // The very first retained sample is the earliest bulk sample.
      expect(snap.samples[0]?.name).toBe('bulk');
    });

    it('keeps the most recent samples in eviction order', () => {
      for (let i = 0; i < 1002; i++) {
        record('seq', i);
      }

      const seq = snapshot().samples.map((s) => s.value);
      expect(seq[0]).toBe(2); // samples 0 and 1 evicted, 1002 recorded total
      expect(seq[seq.length - 1]).toBe(1001);
    });

    it('counts on stats reflect only retained samples after eviction', () => {
      for (let i = 0; i < 1005; i++) {
        record('bulk', i);
      }

      const stats = snapshot().stats['bulk'];
      expect(stats?.count).toBe(1000);
    });
  });

  describe('persistence', () => {
    it('flush() writes the buffer to AsyncStorage under vela_metrics_v1', async () => {
      counter('flush_counter').inc(2);
      histogram('flush_hist').observe(7);

      await flush();

      const raw = await AsyncStorage.getItem(METRICS_STORAGE_KEY);
      expect(raw).not.toBeNull();
      if (raw === null) return;
      const persisted = JSON.parse(raw) as { samples: Array<{ name: string }> };
      const names = persisted.samples.map((s) => s.name);
      expect(names).toContain('flush_counter');
      expect(names).toContain('flush_hist');
    });

    it('round-trips through flush() -> reset() -> load()', async () => {
      counter('roundtrip_counter').inc(3);
      histogram('roundtrip_hist').observe(11);
      await flush();

      reset();
      expect(snapshot().samples).toHaveLength(0);

      await load();

      const snap = snapshot();
      expect(snap.counters['roundtrip_counter']).toBe(3);
      expect(snap.stats['roundtrip_hist']?.count).toBe(1);
      expect(snap.samples.filter((s) => s.name === 'roundtrip_counter')).toHaveLength(1);
      expect(snap.samples.filter((s) => s.name === 'roundtrip_hist')).toHaveLength(1);
    });

    it('load() keeps existing in-memory samples and appends persisted ones', async () => {
      counter('mixed').inc();
      await flush();
      reset();

      counter('in_memory_only').inc();
      await load();

      const snap = snapshot();
      expect(snap.counters['mixed']).toBe(1);
      expect(snap.counters['in_memory_only']).toBe(1);
      expect(snap.samples).toHaveLength(2);
    });

    it('load() tolerates missing or malformed persisted data', async () => {
      await AsyncStorage.removeItem(METRICS_STORAGE_KEY);
      await load();
      expect(snapshot().samples).toHaveLength(0);

      await AsyncStorage.setItem(METRICS_STORAGE_KEY, 'not-json');
      await load();
      expect(snapshot().samples).toHaveLength(0);
    });

    it('guards load() with loadedOnce so double load() never doubles samples', async () => {
      counter('once_counter').inc(2);
      record('once_hist', 42);
      await flush();

      reset();
      await load();
      await load();

      const snap = snapshot();
      expect(snap.counters['once_counter']).toBe(2);
      expect(snap.samples.filter((s) => s.name === 'once_counter')).toHaveLength(1);
      expect(snap.samples.filter((s) => s.name === 'once_hist')).toHaveLength(1);
    });

    it('slices oversized persisted samples to MAX_METRIC_SAMPLES on load()', async () => {
      const largeSamples = Array.from({ length: MAX_METRIC_SAMPLES + 250 }, (_, i) => ({
        name: 'persisted_seq',
        kind: 'histogram',
        value: i,
      }));
      await AsyncStorage.setItem(METRICS_STORAGE_KEY, JSON.stringify({ samples: largeSamples }));

      reset();
      await load();

      const snap = snapshot();
      expect(snap.samples).toHaveLength(MAX_METRIC_SAMPLES);
      expect(snap.samples[0]?.value).toBe(250);
      expect(snap.samples[snap.samples.length - 1]?.value).toBe(MAX_METRIC_SAMPLES + 249);
    });

    it('single-flights concurrent flush() calls and serializes trailing writes cleanly', async () => {
      let resolveFirst!: () => void;
      const firstWrite = new Promise<void>((resolve) => {
        resolveFirst = resolve;
      });
      const setItemMock = AsyncStorage.setItem as jest.Mock;
      setItemMock.mockClear();
      setItemMock
        .mockImplementationOnce(() => firstWrite)
        .mockImplementationOnce(async () => undefined);

      counter('inflight_counter').inc(1);
      const p1 = flush();
      const p2 = flush();
      expect(p1).toBe(p2);

      // Mutate while first flush is in flight to trigger one serialized trailing write
      counter('inflight_counter').inc(4);
      resolveFirst();

      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1).toBe(true);
      expect(r2).toBe(true);
      expect(setItemMock).toHaveBeenCalledTimes(2);
      const finalPayload = JSON.parse(setItemMock.mock.calls[1][1] as string) as {
        counters: Record<string, number>;
      };
      expect(finalPayload.counters['inflight_counter']).toBe(5);
      setItemMock.mockClear();
    });

    it('returns false on flush() when AsyncStorage.setItem fails and recovers on retry', async () => {
      (AsyncStorage.setItem as jest.Mock).mockRejectedValueOnce(new Error('disk full'));
      counter('retry_flush').inc(1);

      await expect(flush()).resolves.toBe(false);

      await expect(flush()).resolves.toBe(true);
      const raw = await AsyncStorage.getItem(METRICS_STORAGE_KEY);
      expect(raw).not.toBeNull();
    });

    it('tolerates AsyncStorage.getItem rejection in load() and retries on next load()', async () => {
      counter('persisted_after_err').inc(2);
      await flush();
      reset();

      (AsyncStorage.getItem as jest.Mock).mockRejectedValueOnce(new Error('io error'));
      await expect(load()).resolves.toBeUndefined();
      expect(snapshot().samples).toHaveLength(0);

      await load();
      expect(snapshot().counters['persisted_after_err']).toBe(2);
    });

    it('ignores stale load() results if reset() runs while getItem is pending', async () => {
      let resolveGet!: (val: string | null) => void;
      (AsyncStorage.getItem as jest.Mock).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveGet = resolve;
          })
      );

      const loadPromise = load();
      reset();
      resolveGet(JSON.stringify({ samples: [{ name: 'stale', kind: 'histogram', value: 99 }], counters: { stale_c: 5 } }));
      await loadPromise;

      expect(snapshot().samples).toHaveLength(0);
      expect(snapshot().counters['stale_c']).toBeUndefined();
    });

    it('clearPersistedMetrics() waits for in-flight flush() and removes persisted key safely', async () => {
      let resolveWrite!: () => void;
      const setItemMock = AsyncStorage.setItem as jest.Mock;
      const removeMock = AsyncStorage.removeItem as jest.Mock;
      setItemMock.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveWrite = resolve;
          })
      );
      removeMock.mockClear();

      counter('race_metric').inc(3);
      const flushPromise = flush();
      const clearPromise = clearPersistedMetrics();

      resolveWrite();
      await Promise.all([flushPromise, clearPromise]);

      expect(removeMock).toHaveBeenCalledWith(METRICS_STORAGE_KEY);
      expect(snapshot().samples).toHaveLength(0);
      expect(snapshot().counters['race_metric']).toBeUndefined();
    });

    it('clearPersistedMetrics() catches errors from failing in-flight flush and removeItem', async () => {
      let rejectWrite!: (err: Error) => void;
      (AsyncStorage.setItem as jest.Mock).mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectWrite = reject;
          })
      );
      (AsyncStorage.removeItem as jest.Mock).mockRejectedValueOnce(new Error('remove failed'));

      counter('err_clear').inc(1);
      const flushPromise = flush();
      const clearPromise = clearPersistedMetrics();

      rejectWrite(new Error('write failed'));
      await expect(flushPromise).resolves.toBe(false);
      await expect(clearPromise).resolves.toBeUndefined();
    });

    it('assigns non-positive seq to prepended historical samples so snapshotWindow excludes them', async () => {
      record('boot_hist', 10);
      record('boot_hist', 20);
      await flush();
      reset();

      const preLoadBefore = snapshot();
      record('live_before', 30);
      const postLiveBefore = snapshot();

      await load();
      record('live_after', 40);

      const all = snapshot().samples;
      const historical = all.filter((s) => s.name === 'boot_hist');
      const live = all.filter((s) => s.name.startsWith('live_'));
      expect(historical.map((s) => s.seq)).toEqual([-2, -1]);
      expect(live.every((s) => (s.seq ?? 0) >= 1)).toBe(true);
      for (let i = 1; i < all.length; i++) {
        expect((all[i].seq ?? 0)).toBeGreaterThan(all[i - 1].seq ?? -Infinity);
      }

      const winFromEmpty = snapshotWindow(preLoadBefore);
      expect(winFromEmpty.samples.some((s) => s.name === 'boot_hist')).toBe(false);
      expect(winFromEmpty.samples.map((s) => s.name)).toEqual(['live_before', 'live_after']);

      const winAfterLive = snapshotWindow(postLiveBefore);
      expect(winAfterLive.samples.map((s) => s.name)).toEqual(['live_after']);
    });

    it('discards stale flush() on overlapping reset() so stale samples do not survive', async () => {
      let resolveWrite!: () => void;
      (AsyncStorage.setItem as jest.Mock).mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveWrite = resolve;
          })
      );

      counter('stale_flush_counter').inc(4);
      const flushPromise = flush();
      reset();
      resolveWrite();

      await expect(flushPromise).resolves.toBe(false);
      await load();
      expect(snapshot().samples).toHaveLength(0);
      expect(snapshot().counters['stale_flush_counter']).toBeUndefined();
    });

    it('still executes trailing post-reset flush() when reset() and flush() overlap an in-flight write', async () => {
      let resolveFirst!: () => void;
      (AsyncStorage.setItem as jest.Mock).mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveFirst = resolve;
          })
      );

      counter('stale_before_reset').inc(1);
      const p1 = flush();
      reset();
      counter('fresh_after_reset').inc(2);
      const p2 = flush();
      resolveFirst();

      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1).toBe(true);
      expect(r2).toBe(true);

      reset();
      await load();
      expect(snapshot().counters['stale_before_reset']).toBeUndefined();
      expect(snapshot().counters['fresh_after_reset']).toBe(2);
    });
  });

  describe('lifetimeCounters, percentile, countOf, snapshotWindow', () => {
    it('preserves lifetimeCounters across 1,000-sample eviction and clears on reset()', () => {
      counter('surviving_counter').inc(7);
      for (let i = 0; i < MAX_METRIC_SAMPLES + 50; i++) {
        record('fill', i);
      }

      const snap = snapshot();
      expect(snap.samples.some((s) => s.name === 'surviving_counter')).toBe(false);
      expect(snap.counters['surviving_counter']).toBe(7);
      expect(countOf('surviving_counter')).toBe(7);

      reset();
      expect(snapshot().counters['surviving_counter']).toBeUndefined();
      expect(countOf('surviving_counter')).toBe(0);
    });

    it('computes percentile(name, p) and countOf(name) accurately', () => {
      expect(percentile('missing_metric', 0.95)).toBeNull();
      expect(countOf('missing_metric')).toBe(0);

      for (let i = 1; i <= 100; i++) {
        record('lat_ms', i);
      }

      expect(countOf('lat_ms')).toBe(100);
      expect(percentile('lat_ms', 0.5)).toBe(50);
      expect(percentile('lat_ms', 0.95)).toBe(95);
      expect(percentile('lat_ms', 95)).toBe(95);
      expect(percentile('lat_ms', 0.99)).toBe(99);
      expect(percentile('lat_ms', Number.NaN)).toBeNull();
    });

    it('resolves snapshotWindow(before) accurately across buffer wrap', () => {
      counter('req_count').inc(2);
      record('req_ms', 10);
      const before = snapshot();

      for (let i = 0; i < MAX_METRIC_SAMPLES + 10; i++) {
        record('noise', i);
      }
      counter('req_count').inc(3);
      record('req_ms', 40);

      const win = snapshotWindow(before);
      expect(win.counters['req_count']).toBe(3);
      expect(win.stats['req_ms']).toMatchObject({ count: 1, min: 40, max: 40 });
    });

    it('serializes current snapshot via toJSON()', () => {
      counter('json_c').inc(2);
      const parsed = JSON.parse(toJSON()) as MetricsSnapshot;
      expect(parsed.counters['json_c']).toBe(2);
    });

    it('reads latestSample(name, snap?) from live buffer and explicit snapshots', () => {
      expect(latestSample('missing')).toBeNull();

      record('ui.fps', 45);
      record('ui.fps', 59);
      record('other', 100);

      expect(latestSample('ui.fps')).toBe(59);
      expect(
        latestSample('ui.fps', {
          samples: [
            { name: 'ui.fps', kind: 'histogram', value: 30 },
            { name: 'ui.fps', kind: 'histogram', value: 60 },
          ],
          counters: {},
          stats: {},
        })
      ).toBe(60);
    });
  });
});
