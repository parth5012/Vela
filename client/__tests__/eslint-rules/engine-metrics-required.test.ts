import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/engine-metrics-required';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('engine-metrics-required', ruleModule, {
  valid: [
    {
      code: `await streamController.startStream(threadId, runner, { provider: 'openai', model: 'gpt-4o' });`,
    },
    {
      code: `await streamController.startStream(threadId, async (signal) => {}, metricsOptions);`,
    },
    {
      code: `activeStream.startStream(messageId);`,
    },
  ],
  invalid: [
    {
      code: `await streamController.startStream(threadId, async (signal) => {});`,
      errors: [{ messageId: 'engineMetricsRequired' }],
    },
    {
      code: `await streamController.startStream(threadId, runner, undefined);`,
      errors: [{ messageId: 'engineMetricsRequired' }],
    },
    {
      code: `await this.streamController.startStream(threadId, runner);`,
      errors: [{ messageId: 'engineMetricsRequired' }],
    },
    {
      code: `await (streamController as any).startStream(threadId, runner, undefined as any);`,
      errors: [{ messageId: 'engineMetricsRequired' }],
    },
    {
      code: `await streamController?.startStream(threadId, runner, null as unknown as Record<string, unknown>);`,
      errors: [{ messageId: 'engineMetricsRequired' }],
    },
  ],
});
