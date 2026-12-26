import { RuleTester } from 'eslint';
import rule from '../../eslint-rules/no-comments';

const tester = new RuleTester({
  languageOptions: { ecmaVersion: 2022, sourceType: 'module' },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('no-comments', ruleModule, {
  valid: [
    { code: 'const answer = 42;' },
    { code: '// eslint-disable-next-line no-console -- deliberate\nconsole.log(1);' },
    { code: '/* eslint eqeqeq: "off" */\nconst x = 1;' },
    { code: '// @ts-expect-error the upstream types are wrong here for reasons\nthing();' },
    { code: '// @ts-check\nconst x = 1;' },
    { code: '/* v8 ignore next */\nconst x = 1;' },
    { code: '/* @jest-environment jsdom */\nconst x = 1;' },
    { code: '/// <reference types="node" />\nconst x = 1;' },
    { code: '#!/usr/bin/env node\n/* Copyright 2026 Example Corp. MIT License. */\nconst x = 1;' },
    { code: '/* Copyright 2026 Example Corp. MIT License. */\n// @ts-check\nconst x = 1;' },
    { code: '/// <reference types="node" />\n/* Copyright 2026 Example Corp. MIT License. */\nconst x = 1;' },
    { code: 'try { mayThrow(); } catch {\n  // reason this stays empty in the historical bug\n}' },
    { code: 'try { mayThrow(); } catch (err) {\n  /* swallowed flag-like behaviour documented elsewhere */\n}' },
  ],
  invalid: [
    {
      code: '// explains the next line\nconst x = 1;',
      errors: [{ messageId: 'noComment' }],
    },
    {
      code: '/* block explanation */\nconst x = 1;',
      errors: [{ messageId: 'noComment' }],
    },
    {
      code: '/** JSDoc style documentation */\nfunction f() {}',
      errors: [{ messageId: 'noComment' }],
    },
    {
      code: '// first plain comment\n/* Copyright 2026 but not first */\nconst x = 1;',
      errors: [{ messageId: 'noComment' }, { messageId: 'noComment' }],
    },
    {
      code: 'try { mayThrow(); } catch {\n  recover();\n  // comment beside real recovery code\n}',
      errors: [{ messageId: 'noComment' }],
    },
  ],
});
