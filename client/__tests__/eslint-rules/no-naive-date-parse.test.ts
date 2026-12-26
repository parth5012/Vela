import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/no-naive-date-parse';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('no-naive-date-parse', ruleModule, {
  valid: [
    { code: 'const now = new Date();', filename: 'app/index.tsx' },
    { code: 'const d = new Date(1700000000000);', filename: 'app/tasks.tsx' },
    { code: 'const d = new Date(entry.expires * 1000);', filename: 'utils/cookieSync.ts' },
    { code: 'const d = new Date(baseMs + 1000);', filename: 'utils/cookieSync.ts' },
    { code: 'const d = new Date(timestamp);', filename: 'app/tasks.tsx' },
    { code: 'const d = new Date(timeMs);', filename: 'db/chatRepository.ts' },
    {
      code: 'const ts = Date.parse(normalized); const d = new Date(rawStr);',
      filename: 'utils/date.ts',
    },
  ],
  invalid: [
    {
      code: `const d = new Date('2026-11-27T10:15:00');`,
      filename: 'app/briefing.tsx',
      errors: [{ messageId: 'noNaiveNewDate' }],
    },
    {
      code: `const d = new Date(item.created_at);`,
      filename: 'app/briefing.tsx',
      errors: [{ messageId: 'noNaiveNewDate' }],
    },
    {
      code: `const d = new Date(dateStr + timeStr);`,
      filename: 'app/briefing.tsx',
      errors: [{ messageId: 'noNaiveNewDate' }],
    },
    {
      code: `const d = new Date(rawTimestamp);`,
      filename: 'app/briefing.tsx',
      errors: [{ messageId: 'noNaiveNewDate' }],
    },
    {
      code: `function parse(timestamp: string) { return new Date(timestamp); }`,
      filename: 'app/briefing.tsx',
      errors: [{ messageId: 'noNaiveNewDate' }],
    },
    {
      code: `const ms = Date.parse(rawTimestamp);`,
      filename: 'store/useChatStore.ts',
      errors: [{ messageId: 'noDateParse' }],
    },
  ],
});
