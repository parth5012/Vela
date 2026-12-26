import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/list-key-not-index';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('list-key-not-index', ruleModule, {
  valid: [
    {
      code: `items.map((item, idx) => <Row key={item.id} item={item} />);`,
    },
    {
      code: `items.map((item) => <Row key={item.name} />);`,
    },
    {
      code: `items.map((outer, idx) => inner.map((idx) => <Text key={idx.id} />));`,
    },
    {
      code: `items.map((outer, idx) => inner.map((idx) => <Text key={idx} />));`,
    },
    {
      code: `items.map((item, idx) => <Row key={\`row-\${item.id}-\${idx}\`} />);`,
    },
  ],
  invalid: [
    {
      code: `items.map((item, i) => <Row key={i} item={item} />);`,
      errors: [{ messageId: 'listKeyNotIndex' }],
    },
    {
      code: `items.map((item, idx) => <Row key={idx} item={item} />);`,
      errors: [{ messageId: 'listKeyNotIndex' }],
    },
    {
      code: `items.map(function (item, index) { return <Row key={index} />; });`,
      errors: [{ messageId: 'listKeyNotIndex' }],
    },
    {
      code: `items.map((item, idx) => <Row key={\`\${idx}\`} />);`,
      errors: [{ messageId: 'listKeyNotIndex' }],
    },
    {
      code: `items.map((item, idx) => <Row key={\`row-\${idx}\`} />);`,
      errors: [{ messageId: 'listKeyNotIndex' }],
    },
    {
      code: `items.flatMap((item, idx) => [<Row key={idx} />]);`,
      errors: [{ messageId: 'listKeyNotIndex' }],
    },
    {
      code: `items.map((item, i) => <Row key={i + 1} />);`,
      errors: [{ messageId: 'listKeyNotIndex' }],
    },
    {
      code: `items.map((item, i) => <Row key={String(i)} />);`,
      errors: [{ messageId: 'listKeyNotIndex' }],
    },
  ],
});
