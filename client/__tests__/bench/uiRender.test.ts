/**
 * Contract test for the ui-render bench module: runs a small iteration count
 * and asserts every metric carries a non-empty sample set with finite stats.
 */
import React from 'react';

jest.mock('expo-router', () => {
  const mockReact = require('react');
  return {
    useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
    useLocalSearchParams: () => ({}),
    useFocusEffect: (cb: () => void | (() => void)) => {
      mockReact.useEffect(() => {
        const cleanup = cb();
        return typeof cleanup === 'function' ? cleanup : undefined;
      }, []);
    },
  };
});

jest.mock('react-native-safe-area-context', () => {
  const mockReact = require('react');
  return {
    useSafeAreaInsets: () => ({ top: 20, right: 0, bottom: 16, left: 0 }),
    SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
    SafeAreaView: ({ children, ...props }: Record<string, unknown>) =>
      mockReact.createElement('View', props, children),
  };
});

jest.mock('expo-linear-gradient', () => ({
  LinearGradient: ({ children }: { children?: React.ReactNode }) => children ?? null,
}));

jest.mock('react-native-webview', () => ({
  WebView: 'WebView',
}));

import uiRender from '../../perf/bench/modules/uiRender';
import { useConfigStore } from '../../store/useConfigStore';
import { clearAllTurnMetrics } from '../../store/useTurnMetricsStore';
import { writeBenchPart } from '../../perf/bench/record';
import { DEFAULT_ITERATIONS } from '../../perf/bench/types';

const ITERATIONS = Number(process.env.BENCH_ITERATIONS) || DEFAULT_ITERATIONS;

describe('ui-render bench module', () => {
  beforeEach(() => {
    useConfigStore.getState().clearConfig();
    clearAllTurnMetrics();
  });

  it(
    'measures real render + unmount cost with finite stats and non-empty samples',
    async () => {
      const results = await uiRender.run(ITERATIONS);
      if (process.env.BENCH === '1') writeBenchPart('ui-render', results);

      expect(uiRender.id).toBe('ui-render');
      expect(uiRender.group).toBe('render');
      expect(results.map((result) => result.stat.key)).toEqual([
        'chip-mount-ms',
        'hud-compact-mount-ms',
        'hud-expanded-mount-ms',
        'message-row-markdown-mount-ms',
      ]);

      for (const result of results) {
        expect(result.module).toBe('ui-render');
        expect(result.group).toBe('render');
        expect(result.stat.unit).toBe('ms');
        expect(result.stat.samples).toHaveLength(ITERATIONS);
        expect(result.stat.samples.every((value) => Number.isFinite(value) && value >= 0)).toBe(
          true
        );

        const { min, median, p95, max } = result.stat;
        for (const value of [min, median, p95, max]) {
          expect(Number.isFinite(value)).toBe(true);
        }
        expect(min).toBeLessThanOrEqual(median);
        expect(median).toBeLessThanOrEqual(p95);
        expect(p95).toBeLessThanOrEqual(max);
      }

      for (const result of results) {
        console.log(`[bench/ui-render] ${result.stat.key} median ${result.stat.median} ms`);
      }
    },
    60_000
  );
});
