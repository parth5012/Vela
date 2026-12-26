import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/no-frequent-live-region';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('no-frequent-live-region', ruleModule, {
  valid: [
    {
      code: `<View accessibilityLiveRegion="polite"><Text>Connection restored</Text></View>`,
    },
    {
      code: `<Animated.View accessibilityLiveRegion="none"><Text>{formatDuration(ms)}</Text></Animated.View>`,
    },
    {
      code: `<View><MetricValue value={formatRate(rate)} /></View>`,
    },
    {
      code: `<View aria-live="polite"><Text>Saved</Text></View>`,
    },
  ],
  invalid: [
    {
      code: `<Animated.View accessibilityLiveRegion="polite"><Text>Streaming</Text></Animated.View>`,
      errors: [{ messageId: 'noFrequentLiveRegion' }],
    },
    {
      code: `<View accessibilityLiveRegion="assertive"><Animated.View /></View>`,
      errors: [{ messageId: 'noFrequentLiveRegion' }],
    },
    {
      code: `<Text accessibilityLiveRegion="polite">{formatDuration(elapsed)}</Text>`,
      errors: [{ messageId: 'noFrequentLiveRegion' }],
    },
    {
      code: `<View accessibilityLiveRegion="polite"><MetricValue value={formatRate(tps)} /></View>`,
      errors: [{ messageId: 'noFrequentLiveRegion' }],
    },
    {
      code: `<Text accessibilityLiveRegion="assertive">{currentFps} fps ({ttftMs} ms)</Text>`,
      errors: [{ messageId: 'noFrequentLiveRegion' }],
    },
    {
      code: `<Text aria-live="polite">{formatCount(tokens)} ({tokensPerSec} tok/s)</Text>`,
      errors: [{ messageId: 'noFrequentLiveRegion' }],
    },
    {
      code: `<Text aria-live="assertive">{meanLatencyMs} ms</Text>`,
      errors: [{ messageId: 'noFrequentLiveRegion' }],
    },
  ],
});
