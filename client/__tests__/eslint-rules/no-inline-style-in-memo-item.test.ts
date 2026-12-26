import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/no-inline-style-in-memo-item';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('no-inline-style-in-memo-item', ruleModule, {
  valid: [
    {
      code: `
        const MessageRow = React.memo(function MessageRow() {
          return <View style={styles.row} />;
        });
      `,
    },
    {
      code: `
        function PlainRow() {
          return <View style={{ padding: 8 }} />;
        }
      `,
    },
    {
      code: `
        function ItemBase({ colors }) {
          return <View style={[styles.row, { backgroundColor: colors.card }]} />;
        }
        export const Item = memo(ItemBase);
      `,
    },
  ],
  invalid: [
    {
      code: `
        export const Row = React.memo(() => {
          return <View style={{ marginTop: 8 }} />;
        });
      `,
      errors: [{ messageId: 'noInlineStyleInMemo' }],
    },
    {
      code: `
        function MessageItemBase() {
          return <View style={{ gap: 8 }} />;
        }
        export const MessageItem = memo(MessageItemBase);
      `,
      errors: [{ messageId: 'noInlineStyleInMemo' }],
    },
    {
      code: `
        const Banner = () => <View style={{ padding: 12 }} />;
        export default React.memo(Banner);
      `,
      errors: [{ messageId: 'noInlineStyleInMemo' }],
    },
  ],
});
