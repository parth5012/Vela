import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/no-nested-pressable';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('no-nested-pressable', ruleModule, {
  valid: [
    {
      code: `
        <View>
          <Pressable accessibilityRole="button" onPress={onA}><Text>A</Text></Pressable>
          <PressableScale onPress={onB}><Text>B</Text></PressableScale>
        </View>
      `,
    },
    {
      code: `
        <TouchableOpacity accessibilityRole="button" onPress={onOpen}>
          <View><Text>Open</Text></View>
        </TouchableOpacity>
      `,
    },
    {
      code: `
        <Pressable accessibilityRole="button" renderExtra={() => <TouchableOpacity onPress={x} />}>
          <Text>Main</Text>
        </Pressable>
      `,
    },
  ],
  invalid: [
    {
      code: `
        <Pressable onPress={outer}>
          <Pressable onPress={inner}><Text>Inner</Text></Pressable>
        </Pressable>
      `,
      errors: [{ messageId: 'noNestedPressable' }],
    },
    {
      code: `
        <PressableScale onPress={outer}>
          <View>
            <TouchableOpacity onPress={inner}><Text>Nested</Text></TouchableOpacity>
          </View>
        </PressableScale>
      `,
      errors: [{ messageId: 'noNestedPressable' }],
    },
    {
      code: `
        <TouchableWithoutFeedback onPress={outer}>
          <View>{items.map((x) => <PressableScale key={x.id}><Text>{x.name}</Text></PressableScale>)}</View>
        </TouchableWithoutFeedback>
      `,
      errors: [{ messageId: 'noNestedPressable' }],
    },
  ],
});
