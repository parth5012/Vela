import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/stabilize-list-render-item';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('stabilize-list-render-item', ruleModule, {
  valid: [
    {
      code: `<FlatList data={items} renderItem={renderItem} keyExtractor={keyExtractor} />`,
    },
    {
      code: `<FlashList data={items} renderItem={renderRow} getItemType={getRowType} ItemSeparatorComponent={RowDivider} />`,
    },
    {
      code: `<FlatList data={items} renderItem={useCallback(({ item }) => <Row item={item} />, [])} />`,
    },
  ],
  invalid: [
    {
      code: `<FlatList data={items} renderItem={({ item }) => <Row item={item} />} />`,
      errors: [{ messageId: 'unstableListProp' }],
    },
    {
      code: `<FlashList data={items} keyExtractor={function (item) { return item.id; }} />`,
      errors: [{ messageId: 'unstableListProp' }],
    },
    {
      code: `<FlashList data={items} getItemType={(item) => item.kind} ItemSeparatorComponent={() => <View />} />`,
      errors: [{ messageId: 'unstableListProp' }, { messageId: 'unstableListProp' }],
    },
  ],
});
