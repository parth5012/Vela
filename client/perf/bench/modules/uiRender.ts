/**
 * Internal performance benchmark module: React render cost of the performance
 * UI and chat rows.
 *
 * Each measured iteration does one REAL mount + unmount with
 * react-test-renderer (the same pattern as
 * client/__tests__/performanceUi.test.tsx):
 *   - MessageMetricsChip with turn metrics
 *   - PerformanceHud in compact mode
 *   - PerformanceHud in expanded mode
 *   - MessageRow rendering a long markdown message (parse cache cleared so
 *     every iteration pays the real markdown parse + render cost)
 *
 * One sample per iteration per metric; stats come from summarize() in
 * ../types. Advisory only: no thresholds, no baselines.
 */
import React from 'react';
import renderer, { act } from 'react-test-renderer';
import MessageMetricsChip from '../../../components/chat/MessageMetricsChip';
import MessageRow from '../../../components/chat/MessageRow';
import PerformanceHud from '../../../components/perf/PerformanceHud';
import { useConfigStore } from '../../../store/useConfigStore';
import { setTurnMetrics } from '../../../store/useTurnMetricsStore';
import { clearParseCache } from '../../../utils/parseCache';
import { FONT_SIZES, THEME_COLORS, getAurora } from '../../../utils/theme';
import type { ChatFeedItem } from '../../../utils/chatFeed';
import type { ChatTurnMetrics } from '../../../utils/chatTurnMetrics';
import { DEFAULT_ITERATIONS, summarize, type BenchModule, type BenchResult } from '../types';

const MODULE_ID = 'ui-render';
const GROUP = 'render';
const WARMUP_ITERATIONS = 2;

const CHIP_MESSAGE_ID = 'bench-ui-chip';
const ROW_MESSAGE_ID = 'bench-ui-row';

/** Deterministic turn metrics; never reads the clock or generates ids. */
function makeTurn(messageId: string): ChatTurnMetrics {
  return {
    messageId,
    threadId: 'bench-thread',
    engine: 'cloud',
    provider: 'gemini',
    model: 'gemini-2.5-flash',
    tapAt: 1000,
    requestAt: 1020,
    firstTokenAt: 1420,
    settledAt: 2220,
    ttftMs: 420,
    engineTtftMs: 400,
    modelLoadMs: null,
    totalMs: 1220,
    generationMs: 800,
    charsGenerated: 160,
    tokensGenerated: 40,
    promptTokens: 20,
    tokensPerSec: 50,
    charsPerSec: 200,
    maxIdleGapMs: 90,
    toolCount: 1,
    toolDurationMs: 120,
    retries: 0,
    outcome: 'completed',
    errorClass: null,
    isSimulated: false,
  };
}

/** Long assistant markdown exercising headings, lists, inline code and a code fence. */
const LONG_MARKDOWN = [
  '# Benchmark reply',
  '',
  'This assistant message exercises the real markdown pipeline: **bold**, *emphasis*,',
  '`inline code`, a [link](https://example.com), and plain prose that wraps across lines.',
  '',
  '## Findings',
  '',
  '- First bullet: a fairly long sentence so the renderer has to wrap it across several lines.',
  '- Second bullet: the parser splits this list into its own block and the renderer styles it.',
  '- Third bullet: nested content follows in the next section.',
  '',
  '> A blockquote with a short observation about render cost.',
  '',
  '### Code',
  '',
  '```ts',
  'function benchmark(n: number): number {',
  '  const values = Array.from({ length: n }, (_, i) => i * 1.618);',
  '  return values.reduce((acc, value) => acc + value, 0);',
  '}',
  '```',
  '',
  '### Detail',
  '',
  'Paragraph one repeats enough prose to be realistic assistant output. '.repeat(6),
  '',
  'Paragraph two continues with more prose, a `symbol`, and an ordered list:',
  '',
  '1. Step one collects a sample.',
  '2. Step two summarizes the samples.',
  '3. Step three reports the median and the p95.',
  '',
  'Paragraph three closes the message with a final sentence that should render fine.',
].join('\n');

const ROW_ITEM: ChatFeedItem = {
  type: 'message',
  id: ROW_MESSAGE_ID,
  message: {
    id: ROW_MESSAGE_ID,
    role: 'assistant',
    content: LONG_MARKDOWN,
    created_at: '2026-01-01T12:00:00.000Z',
  },
};

function configurePerfUi(hudMode: 'compact' | 'expanded'): void {
  const config = useConfigStore.getState();
  config.setPerfUiEnabled(true);
  config.setShowMessagePerfChip(true);
  config.setPerfDetailLevel('detailed');
  config.setPerfHudMode(hudMode);
}

function seedTurnMetrics(): void {
  setTurnMetrics(makeTurn(CHIP_MESSAGE_ID));
  setTurnMetrics(makeTurn(ROW_MESSAGE_ID));
}

/** Milliseconds from a high-resolution clock (jest-expo's performance.now is ~1 ms). */
function clockMs(): number {
  if (typeof process !== 'undefined' && typeof process.hrtime?.bigint === 'function') {
    return Number(process.hrtime.bigint()) / 1e6;
  }
  return performance.now();
}

/** One real render plus unmount, flushed synchronously by act(). */
function renderAndUnmount(element: React.ReactElement): void {
  let tree: renderer.ReactTestRenderer | null = null;
  act(() => {
    tree = renderer.create(element);
  });
  act(() => {
    tree?.unmount();
  });
}

interface RenderScenario {
  key: string;
  /** Deterministic state/parse-cache setup run immediately before each render. */
  before?: () => void;
  element: () => React.ReactElement;
}

function buildScenarios(): RenderScenario[] {
  const aurora = getAurora(undefined, 'berry');
  return [
    {
      key: 'chip-mount-ms',
      before: () => configurePerfUi('compact'),
      element: () =>
        React.createElement(MessageMetricsChip, {
          messageId: CHIP_MESSAGE_ID,
          colors: THEME_COLORS.berry,
        }),
    },
    {
      key: 'hud-compact-mount-ms',
      before: () => configurePerfUi('compact'),
      element: () => React.createElement(PerformanceHud),
    },
    {
      key: 'hud-expanded-mount-ms',
      before: () => configurePerfUi('expanded'),
      element: () => React.createElement(PerformanceHud),
    },
    {
      key: 'message-row-markdown-mount-ms',
      before: () => {
        configurePerfUi('compact');
        clearParseCache();
      },
      element: () =>
        React.createElement(MessageRow, {
          item: ROW_ITEM,
          colors: THEME_COLORS.berry,
          sizes: FONT_SIZES.medium,
          aurora,
          theme: 'berry' as const,
          isStreamingMessage: false,
          accentHex: aurora.acc1,
          inViewport: true,
          showPerfChip: true,
        }),
    },
  ];
}

function measureScenario(scenario: RenderScenario, iterations: number): BenchResult {
  for (let i = 0; i < WARMUP_ITERATIONS; i++) {
    scenario.before?.();
    renderAndUnmount(scenario.element());
  }

  const samples: number[] = [];
  for (let i = 0; i < iterations; i++) {
    scenario.before?.();
    const element = scenario.element();
    const start = clockMs();
    renderAndUnmount(element);
    samples.push(clockMs() - start);
  }

  return summarize(MODULE_ID, GROUP, scenario.key, 'ms', samples, {
    iterations,
    warmup: WARMUP_ITERATIONS,
  });
}

const uiRenderBenchModule: BenchModule = {
  id: MODULE_ID,
  group: GROUP,
  async run(iterations?: number): Promise<BenchResult[]> {
    const count = Math.max(1, Math.floor(iterations ?? DEFAULT_ITERATIONS));
    seedTurnMetrics();
    return buildScenarios().map((scenario) => measureScenario(scenario, count));
  },
};

export { uiRenderBenchModule };
export default uiRenderBenchModule;
