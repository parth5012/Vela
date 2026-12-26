import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/no-hardcoded-font-size';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('no-hardcoded-font-size', ruleModule, {
  valid: [
    {
      code: `<Text style={{ fontSize: sizes.text }}>Hello</Text>`,
      filename: 'components/ui/Label.tsx',
    },
    {
      code: `export const FONT_SIZES = { small: { text: 12 }, fontSize: 14 };`,
      filename: 'utils/theme.ts',
    },
    {
      code: `export const styles = StyleSheet.create({ dangerText: { fontSize: 14 } });`,
      filename: 'components/ui/settingsKitStyles.ts',
    },
  ],
  invalid: [
    {
      code: `<Text style={{ fontSize: 16 }}>Title</Text>`,
      filename: 'app/index.tsx',
      errors: [{ messageId: 'noHardcodedFontSize' }],
    },
    {
      code: `const styles = StyleSheet.create({ body: { fontSize: 14 } });`,
      filename: 'components/chat/Bubble.tsx',
      errors: [{ messageId: 'noHardcodedFontSize' }],
    },
  ],
});
