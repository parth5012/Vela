import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/no-console-in-ui';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('no-console-in-ui', ruleModule, {
  valid: [
    {
      code: `console.warn('Slow network'); console.error('Failed');`,
      filename: 'components/ui/Status.tsx',
    },
    {
      code: `if (__DEV__) { console.log('debug payload'); }`,
      filename: 'app/index.tsx',
    },
    {
      code: `__DEV__ && console.debug('state change');`,
      filename: 'components/chat/MessageList.tsx',
    },
    {
      code: `function logDebug() { if (!__DEV__) return; console.log('trace'); }`,
      filename: 'app/setup.tsx',
    },
    {
      code: `console.log('allowed outside UI');`,
      filename: 'utils/logger.ts',
    },
  ],
  invalid: [
    {
      code: `console.log('rendering row');`,
      filename: 'components/chat/MessageRow.tsx',
      errors: [{ messageId: 'noConsoleInUi' }],
    },
    {
      code: `console.debug('state', state);`,
      filename: 'app/index.tsx',
      errors: [{ messageId: 'noConsoleInUi' }],
    },
    {
      code: `if (!__DEV__) { console.log('leaked in prod'); }`,
      filename: 'app/settings/local-ai.tsx',
      errors: [{ messageId: 'noConsoleInUi' }],
    },
    {
      code: `globalThis.console.log('bypass'); (window as any).console?.debug('bypass2');`,
      filename: 'app/index.tsx',
      errors: [{ messageId: 'noConsoleInUi' }, { messageId: 'noConsoleInUi' }],
    },
  ],
});
