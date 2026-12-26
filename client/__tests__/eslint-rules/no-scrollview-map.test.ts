import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/no-scrollview-map';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('no-scrollview-map', ruleModule, {
  valid: [
    {
      code: `<ScrollView><View><Text>Settings</Text></View></ScrollView>`,
    },
    {
      code: `<FlatList data={items} renderItem={renderItem} />`,
    },
    {
      code: `
        <ScrollView>
          <Pressable accessibilityRole="button" onPress={() => items.map((x) => log(x))}>
            <Text>Save</Text>
          </Pressable>
        </ScrollView>
      `,
    },
  ],
  invalid: [
    {
      code: `<ScrollView>{items.map((item) => <Row key={item.id} item={item} />)}</ScrollView>`,
      errors: [{ messageId: 'noScrollViewMap' }],
    },
    {
      code: `<ScrollView><View>{items.filter(Boolean).map(renderRow)}</View></ScrollView>`,
      errors: [{ messageId: 'noScrollViewMap' }],
    },
  ],
});
