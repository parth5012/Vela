import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/no-hardcoded-color';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('no-hardcoded-color', ruleModule, {
  valid: [
    {
      code: `<View style={{ backgroundColor: colors.card, borderColor: colors.border }} />`,
      filename: 'components/ui/CardItem.tsx',
    },
    {
      code: `<View style={{ backgroundColor: 'rgba(0, 0, 0, 0.5)' }} />`,
      filename: 'components/ui/ModalBackdrop.tsx',
    },
    {
      code: `export const ACCENT = { berry: '#801D78', tint: 'rgba(255, 255, 255, 0.9)' };`,
      filename: 'utils/theme.ts',
    },
    {
      code: `export const edge = { borderTopColor: 'rgba(255, 255, 255, 0.08)' };`,
      filename: 'utils/elevation.ts',
    },
    {
      code: `export const styles = StyleSheet.create({ dangerText: { color: '#B8381F' } });`,
      filename: 'components/ui/settingsKitStyles.ts',
    },
    {
      code: `export const palette = { primary: '#123456' };`,
      filename: 'utils/colorPalette.ts',
    },
  ],
  invalid: [
    {
      code: `<View style={{ backgroundColor: '#fff' }} />`,
      filename: 'components/ui/CardItem.tsx',
      errors: [{ messageId: 'noHardcodedColor' }],
    },
    {
      code: `<Icon color="#1D1B20" />`,
      filename: 'app/index.tsx',
      errors: [{ messageId: 'noHardcodedColor' }],
    },
    {
      code: `<Text style={{ color: 'rgba(239, 68, 68, 0.22)' }}>Error</Text>`,
      filename: 'components/ui/ErrorBadge.tsx',
      errors: [{ messageId: 'noHardcodedColor' }],
    },
    {
      code: `const styles = StyleSheet.create({ box: { borderColor: '#AABBCCDD', shadowColor: 'rgb(10, 20, 30)' } });`,
      filename: 'app/settings/local-ai.tsx',
      errors: [{ messageId: 'noHardcodedColor' }, { messageId: 'noHardcodedColor' }],
    },
    {
      code: `const s = { color: '#fff' }; const getBoxStyle = () => ({ backgroundColor: '#112233' });`,
      filename: 'components/ui/Badge.tsx',
      errors: [{ messageId: 'noHardcodedColor' }, { messageId: 'noHardcodedColor' }],
    },
  ],
});
