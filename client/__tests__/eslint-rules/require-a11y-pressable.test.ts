import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/require-a11y-pressable';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('require-a11y-pressable', ruleModule, {
  valid: [
    {
      code: `<Pressable accessibilityRole="button" onPress={onSave}><Text>Save</Text></Pressable>`,
    },
    {
      code: `<Pressable role="button" onPress={onSave}><Text>Save</Text></Pressable>`,
    },
    {
      code: `<PressableScale onPress={onClose} accessibilityLabel="Close"><Svg><Path d="M0 0" /></Svg></PressableScale>`,
    },
    {
      code: `<TouchableOpacity accessibilityRole="button" onPress={onTap}><Text>Go</Text></TouchableOpacity>`,
    },
    {
      code: `<TouchableOpacity accessibilityRole="button" accessibilityLabel="Settings" onPress={onTap}><Ionicons name="settings" /></TouchableOpacity>`,
    },
    {
      code: `<PressableScale onPress={onSubmit}><Text>Continue</Text></PressableScale>`,
    },
  ],
  invalid: [
    {
      code: `<Pressable onPress={onSave}><Text>Save</Text></Pressable>`,
      errors: [{ messageId: 'missingAccessibilityRole' }],
    },
    {
      code: `<TouchableOpacity onPress={onTap}><Text>Go</Text></TouchableOpacity>`,
      errors: [{ messageId: 'missingAccessibilityRole' }],
    },
    {
      code: `<TouchableWithoutFeedback onPress={onTap}><View><Text>Tap</Text></View></TouchableWithoutFeedback>`,
      errors: [{ messageId: 'missingAccessibilityRole' }],
    },
    {
      code: `<PressableScale onPress={onClose}><Svg><Path d="M0 0" /></Svg></PressableScale>`,
      errors: [{ messageId: 'missingAccessibilityLabel' }],
    },
    {
      code: `<Pressable accessibilityRole="button" onPress={onImg}><Image source={icon} /></Pressable>`,
      errors: [{ messageId: 'missingAccessibilityLabel' }],
    },
    {
      code: `<PressableScale onPress={onEmoji}><Text>🔥</Text></PressableScale>`,
      errors: [{ messageId: 'missingAccessibilityLabel' }],
    },
    {
      code: `<TouchableOpacity accessibilityRole="button" onPress={onTap}><Ionicons name="close" /></TouchableOpacity>`,
      errors: [{ messageId: 'missingAccessibilityLabel' }],
    },
    {
      code: `<TouchableWithoutFeedback accessibilityRole="button" onPress={onTap}><LucideX size={16} /></TouchableWithoutFeedback>`,
      errors: [{ messageId: 'missingAccessibilityLabel' }],
    },
  ],
});
