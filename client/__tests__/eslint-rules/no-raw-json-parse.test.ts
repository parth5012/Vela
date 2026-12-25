import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/no-raw-json-parse';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('no-raw-json-parse', ruleModule, {
  valid: [
    {
      code: 'try { const data = JSON.parse(raw); } catch { return null; }',
    },
    {
      code: 'try { if (raw) { return JSON.parse(raw); } } catch (e) { console.warn(e); } finally { cleanup(); }',
    },
    {
      filename: 'utils/safeJson.ts',
      code: 'export function safeJsonParse(raw: string) { return JSON.parse(raw); }',
    },
    {
      filename: 'D:\\repo\\client\\utils\\safeJson.ts',
      code: 'export const parse = (s: string) => JSON.parse(s);',
    },
  ],
  invalid: [
    {
      code: 'const data = JSON.parse(raw);',
      errors: [{ messageId: 'noRawJsonParse' }],
    },
    {
      code: 'try { doWork(); } catch { const fallback = JSON.parse(raw); }',
      errors: [{ messageId: 'noRawJsonParse' }],
    },
    {
      code: 'try { doWork(); } finally { const info = JSON?.parse(raw); }',
      errors: [{ messageId: 'noRawJsonParse' }],
    },
    {
      code: 'try { const fn = () => JSON.parse(raw); fn(); } catch {}',
      errors: [{ messageId: 'noRawJsonParse' }],
    },
    {
      code: 'try { const x = globalThis.JSON.parse(raw); } finally { cleanup(); }',
      errors: [{ messageId: 'noRawJsonParse' }],
    },
  ],
});
