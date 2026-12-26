import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/no-alias-fetch-bypass';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('no-alias-fetch-bypass', ruleModule, {
  valid: [
    {
      filename: 'utils/sync.ts',
      code: "import { fetchWithTimeout } from './fetchWithTimeout'; const f = fetchWithTimeout;",
    },
    {
      filename: 'utils/sse.ts',
      code: 'let sseFetch: typeof fetch; sseFetch = fetch;',
    },
    {
      filename: 'D:\\repo\\client\\utils\\fetchWithTimeout.ts',
      code: 'const rawFetch = fetch; export { rawFetch };',
    },
    {
      filename: 'utils/__tests__/api.test.ts',
      code: 'global.fetch = jest.fn(); const fetch = jest.fn();',
    },
    {
      filename: 'utils/networkMetrics.ts',
      code: 'export function wrap(api: { fetch: () => void }, fetch: () => void) { const a = api.fetch; const b = fetch; return [a, b]; }',
    },
    {
      filename: 'utils/cloudFallback.ts',
      code: 'class Client { constructor(customFetch: typeof fetch = fetch) {} }',
    },
    {
      filename: 'utils/modelGate.ts',
      code: 'export async function fetchManifest(url: string, fetchFn: typeof fetch = fetch) { return fetchFn(url); }',
    },
  ],
  invalid: [
    {
      filename: 'utils/sync.ts',
      code: 'const f = fetch.bind(globalThis);',
      errors: [{ messageId: 'noAliasFetchBypass' }],
    },
    {
      filename: 'utils/sync.ts',
      code: 'const f = (0, globalThis.fetch);',
      errors: [{ messageId: 'noAliasFetchBypass' }],
    },
    {
      filename: 'utils/sync.ts',
      code: 'let fn: typeof fetch; fn = fetch;',
      errors: [{ messageId: 'noAliasFetchBypass' }],
    },
    {
      filename: 'utils/sync.ts',
      code: 'const f = globalThis.fetch as typeof fetch;',
      errors: [{ messageId: 'noAliasFetchBypass' }],
    },
    {
      filename: 'utils/standaloneSearch.ts',
      code: 'const fetchFn = deps.fetchFn ?? fetch;',
      errors: [{ messageId: 'noAliasFetchBypass' }],
    },
    {
      filename: 'utils/sync.ts',
      code: 'function callApi(f = fetch) { return f("/api"); }',
      errors: [{ messageId: 'noAliasFetchBypass' }],
    },
    {
      filename: 'utils/sync.ts',
      code: 'const cfg = { f: fetch };',
      errors: [{ messageId: 'noAliasFetchBypass' }],
    },
    {
      filename: 'utils/sync.ts',
      code: 'async function callGlobal() { return globalThis.fetch("/api"); }',
      errors: [{ messageId: 'noAliasFetchBypass' }],
    },
    {
      filename: 'utils/sync.ts',
      code: 'function badDi(fetchFn = window.fetch) { return fetchFn("/api"); }',
      errors: [{ messageId: 'noAliasFetchBypass' }],
    },
  ],
});
