import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/no-async-use-effect';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('no-async-use-effect', ruleModule, {
  valid: [
    {
      code: `useEffect(() => { let cancelled = false; (async () => { await load(); })(); return () => { cancelled = true; }; }, []);`,
    },
    {
      code: `React.useLayoutEffect(() => { measure(); }, []);`,
    },
  ],
  invalid: [
    {
      code: `useEffect(async () => { await fetchItems(); }, []);`,
      errors: [{ messageId: 'noAsyncUseEffect' }],
    },
    {
      code: `const load = async () => { await fetchItems(); }; useEffect(load, []);`,
      errors: [{ messageId: 'noAsyncUseEffect' }],
    },
    {
      code: `useEffect(useCallback(async () => { await fetchItems(); }, []), []);`,
      errors: [{ messageId: 'noAsyncUseEffect' }],
    },
    {
      code: `React.useEffect(async function load() { await fetchItems(); }, []);`,
      errors: [{ messageId: 'noAsyncUseEffect' }],
    },
    {
      code: `useLayoutEffect(async () => { await measureAsync(); }, []);`,
      errors: [{ messageId: 'noAsyncUseEffect' }],
    },
  ],
});
