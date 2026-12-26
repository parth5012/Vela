import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/cancel-flag-first';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('cancel-flag-first', ruleModule, {
  valid: [
    {
      code: 'class Downloader { cancelRequested = false; async cancel() { this.cancelRequested = true; await this.cleanup(); } }',
    },
    {
      code: 'const abort = async () => { aborted = true; await teardown(); };',
    },
    {
      code: 'export async function cancel() { try { await nativeCancel(); } finally { await detach(); } }',
    },
    {
      code: 'class Runner { cancelRequested = false; async cancel() { const bg = async () => { await waitTick(); }; this.cancelRequested = true; await bg(); } }',
    },
    {
      code: 'async function cleanup() { await closeSocket(); cancelRequested = true; }',
    },
  ],
  invalid: [
    {
      code: 'class Downloader { isCancelled = false; async cancel() { await this.cleanupAsync(); this.isCancelled = true; } }',
      errors: [{ messageId: 'cancelFlagFirst' }],
    },
    {
      code: 'async function abort() { await stopWorker(); aborted = true; }',
      errors: [{ messageId: 'cancelFlagFirst' }],
    },
    {
      code: 'const obj = { cancel: async () => { await flush(); cancelRequested = true; } };',
      errors: [{ messageId: 'cancelFlagFirst' }],
    },
    {
      code: 'class Session { cancelled = false; abort = async () => { if (await checkPending()) { this.cancelled = true; } }; }',
      errors: [{ messageId: 'cancelFlagFirst' }],
    },
    {
      code: 'async function cancel() { if (active) { cancelled = true; } await work(); }',
      errors: [{ messageId: 'cancelFlagFirst' }],
    },
  ],
});
