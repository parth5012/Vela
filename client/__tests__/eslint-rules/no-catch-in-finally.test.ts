import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/no-catch-in-finally';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('no-catch-in-finally', ruleModule, {
  valid: [
    {
      code: 'try { await runWork(); } finally { try { await cleanup(); } catch {} }',
    },
    {
      code: 'try { await initPromise.catch(() => undefined); } finally { release(); }',
    },
    {
      code: 'try { await work(); } catch (err) { await report(err).catch(() => {}); } finally { done(); }',
    },
    {
      code: 'fetchData().catch(() => null);',
    },
    {
      code: 'try { await work(); } finally { setTimeout(() => { cleanup().catch(() => {}); }, 0); }',
    },
  ],
  invalid: [
    {
      code: 'try { await work(); } finally { await cleanup().catch(() => {}); }',
      errors: [{ messageId: 'noCatchInFinally' }],
    },
    {
      code: 'try { await work(); } finally { if (active) { teardown()?.catch(console.error); } }',
      errors: [{ messageId: 'noCatchInFinally' }],
    },
    {
      code: 'try { await work(); } finally { try { doSync(); } catch {} await deleteFile().catch(() => undefined); }',
      errors: [{ messageId: 'noCatchInFinally' }],
    },
  ],
});
