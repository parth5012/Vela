import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/metric-name-literal';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('metric-name-literal', ruleModule, {
  valid: [
    {
      code: 'record("sse.chunk_count", 10); counter("sse.attempts").inc(); timer("sse.ttfc").start(); histogram("storage.size").observe(2);',
    },
    {
      code: 'record(LONG_TASK_MAX_METRIC, 55); counter(METRIC_NAMES.SSE_SUCCESS).inc(); timer(METRIC_NAMES.chatLatency).start();',
    },
    {
      code: 'counter(`sse.failures.${failureType ?? "other"}`).inc(); record(`net.${endpoint}.duration`, 12); counter(`storage.source.${src}`).inc(); record(`task.run.${mode}.duration_ms`, 30);',
    },
    {
      code: 'const schema = z.record(z.string(), z.unknown());',
    },
    {
      filename: 'utils/metrics.ts',
      code: 'export function histogram(name: string) { return { observe(v: number) { record(name, v); } }; }',
    },
  ],
  invalid: [
    {
      code: 'record(`chat.${threadId}.ms`, 10);',
      errors: [{ messageId: 'invalidMetricName' }],
    },
    {
      code: 'counter(dynamicMetricName).inc();',
      errors: [{ messageId: 'invalidMetricName' }],
    },
    {
      code: 'timer("sse." + kind).start();',
      errors: [{ messageId: 'invalidMetricName' }],
    },
    {
      code: 'histogram(getMetricName()).observe(5);',
      errors: [{ messageId: 'invalidMetricName' }],
    },
    {
      code: 'record(`net.${endpoint}`, 5);',
      errors: [{ messageId: 'invalidMetricName' }],
    },
    {
      code: 'record(MY_CONST.dynamicProp, 5);',
      errors: [{ messageId: 'invalidMetricName' }],
    },
  ],
});
