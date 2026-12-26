import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/no-unbounded-metric-array';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('no-unbounded-metric-array', ruleModule, {
  valid: [
    {
      filename: 'utils/otherHelper.ts',
      code: 'const items: number[] = []; items.push(1);',
    },
    {
      filename: 'utils/customMetrics.ts',
      code: 'const MAX_SAMPLES = 1000; const samples: number[] = []; export function add(v: number) { if (samples.length < MAX_SAMPLES) samples.push(v); }',
    },
    {
      filename: 'utils/customMetrics.ts',
      code: 'const samples: number[] = []; export function add(v: number) { samples.push(v); if (samples.length > 100) samples.shift(); }',
    },
    {
      filename: 'utils/customMetrics.ts',
      code: 'let samples: number[] = []; export function add(v: number) { samples.push(v); samples = samples.slice(-50); }',
    },
    {
      filename: 'utils/perfTracker.ts',
      code: 'class Tracker { private head = 0; private arr: number[] = []; add(v: number) { if (this.arr.length < 64) this.arr.push(v); this.arr[this.head % 64] = v; } }',
    },
    {
      filename: 'db/messageMetricsRepository.ts',
      code: 'export function parseRows(rows: number[]) { const parsedList: number[] = []; for (const r of rows) { parsedList.push(r); } return parsedList; }',
    },
  ],
  invalid: [
    {
      filename: 'utils/customMetrics.ts',
      code: 'const samples: number[] = []; export function add(v: number) { samples.push(v); }',
      errors: [{ messageId: 'unboundedMetricArray' }],
    },
    {
      filename: 'utils/customMetrics.ts',
      code: 'const MAX_UNRELATED = 100; const parity = 3 % 2; const samples: number[] = []; export function add(v: number) { samples.push(v); }',
      errors: [{ messageId: 'unboundedMetricArray' }],
    },
    {
      filename: 'utils/customMetrics.ts',
      code: 'const bounded: number[] = []; const leaked: number[] = []; export function add(v: number) { bounded.push(v); bounded.shift(); leaked.push(v); }',
      errors: [{ messageId: 'unboundedMetricArray' }],
    },
    {
      filename: 'D:\\repo\\client\\utils\\perfTracker.ts',
      code: 'class Tracker { private values: number[] = []; record(v: number) { this.values.push(v); } }',
      errors: [{ messageId: 'unboundedMetricArray' }],
    },
    {
      filename: 'utils/sessionMetrics.ts',
      code: 'class Bounded { shiftAll(a: number[]) { a.shift(); } } class Unbounded { list: number[] = []; add(v: number) { this.list.push(v); } }',
      errors: [{ messageId: 'unboundedMetricArray' }],
    },
    {
      filename: 'store/useTurnMetricsStore.ts',
      code: 'const history: number[] = []; export function pushTurn(v: number) { history.push(v); }',
      errors: [{ messageId: 'unboundedMetricArray' }],
    },
  ],
});
