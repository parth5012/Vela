import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/require-signal-forward';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('require-signal-forward', ruleModule, {
  valid: [
    {
      code: 'async function load(url: string, signal?: AbortSignal) { return fetchWithTimeout(url, { method: "GET", signal }, 5000); }',
    },
    {
      code: 'async function load(url: string, externalSignal?: AbortSignal) { const controller = new AbortController(); return fetch(url, { signal: controller.signal }); }',
    },
    {
      code: 'async function load({ url, signal }: { url: string; signal?: AbortSignal }) { const opts = { method: "POST", signal }; return fetchWithTimeout(url, opts, 5000); }',
    },
    {
      code: 'async function loadUnabortable(url: string) { return fetchWithTimeout(url, { method: "GET" }, 5000); }',
    },
    {
      code: 'const run = async (url: string, signal?: AbortSignal) => fetch(url, { ...(signal ? { signal } : {}) });',
    },
  ],
  invalid: [
    {
      code: 'async function load(url: string, signal?: AbortSignal) { return fetchWithTimeout(url, { method: "GET" }, 5000); }',
      errors: [{ messageId: 'requireSignalForward' }],
    },
    {
      code: 'async function load(url: string, signal: AbortSignal) { return fetch(url); }',
      errors: [{ messageId: 'requireSignalForward' }],
    },
    {
      code: 'const run = async (url: string, abortSignal: AbortSignal) => { const opts = { method: "POST" }; return fetchWithTimeout(url, opts, 5000); };',
      errors: [{ messageId: 'requireSignalForward' }],
    },
    {
      code: 'async function loadAll(urls: string[], signal?: AbortSignal) { return Promise.all(urls.map((u) => fetch(u, { method: "GET" }))); }',
      errors: [{ messageId: 'requireSignalForward' }],
    },
    {
      code: 'async function load({ url, signal }: { url: string; signal?: AbortSignal }, options: RequestInit) { return fetch(url, { ...options }); }',
      errors: [{ messageId: 'requireSignalForward' }],
    },
  ],
});
