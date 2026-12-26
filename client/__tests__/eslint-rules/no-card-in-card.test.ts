import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/no-card-in-card';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('no-card-in-card', ruleModule, {
  valid: [
    {
      code: `<Card><View><Text>Content</Text></View></Card>`,
    },
    {
      code: `
        <AuroraScreen title="Settings">
          <Card><Text>One</Text></Card>
          <Card><Text>Two</Text></Card>
        </AuroraScreen>
      `,
    },
  ],
  invalid: [
    {
      code: `<Card><Card><Text>Nested</Text></Card></Card>`,
      errors: [{ messageId: 'noCardInCard' }],
    },
    {
      code: `
        <Card>
          <View>
            {items.map((item) => <Card key={item.id}><Text>{item.title}</Text></Card>)}
          </View>
        </Card>
      `,
      errors: [{ messageId: 'noCardInCard' }],
    },
    {
      code: `<Card header={<Card><Text>Inner</Text></Card>}><Text>Outer</Text></Card>`,
      errors: [{ messageId: 'noCardInCard' }],
    },
  ],
});
