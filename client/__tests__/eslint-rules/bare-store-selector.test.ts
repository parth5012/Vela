import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/bare-store-selector';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('bare-store-selector', ruleModule, {
  valid: [
    { code: 'const theme = useConfigStore((s) => s.theme);' },
    { code: 'const threads = useChatStore.getState().threads;' },
    { code: 'const reduced = useReducedMotion();' },
    { code: 'const { a, b } = useConfigStore(useShallow((s) => ({ a: s.a, b: s.b })));' },
  ],
  invalid: [
    {
      code: 'const config = useConfigStore();',
      errors: [{ messageId: 'bareStoreSelector' }],
    },
    {
      code: 'const { messages } = useChatStore();',
      errors: [{ messageId: 'bareStoreSelector' }],
    },
    {
      code: 'const config = useConfigStore((s) => s);',
      errors: [{ messageId: 'bareStoreSelector' }],
    },
    {
      code: 'const { a } = useConfigStore((s) => ({ a: s.a }));',
      errors: [{ messageId: 'bareStoreSelector' }],
    },
  ],
});
