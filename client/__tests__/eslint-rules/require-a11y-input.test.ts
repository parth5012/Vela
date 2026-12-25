import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/require-a11y-input';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('require-a11y-input', ruleModule, {
  valid: [
    { code: `<TextInput accessibilityLabel="API Key" value={val} onChangeText={setVal} />` },
    { code: `<TextInput style={styles.input} {...rest} />` },
  ],
  invalid: [
    {
      code: `<TextInput placeholder="API Key" value={val} onChangeText={setVal} />`,
      errors: [{ messageId: 'missingAccessibilityLabel' }],
    },
    {
      code: `<TextInput accessibilityLabel="" value={val} />`,
      errors: [{ messageId: 'missingAccessibilityLabel' }],
    },
  ],
});
