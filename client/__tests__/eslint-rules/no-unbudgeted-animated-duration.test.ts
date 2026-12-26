import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/no-unbudgeted-animated-duration';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('no-unbudgeted-animated-duration', ruleModule, {
  valid: [
    {
      code: `Animated.timing(scale, { toValue: 1, duration: DURATIONS.press, useNativeDriver: true }).start();`,
      filename: 'components/ui/PressableScale.tsx',
    },
    {
      code: `Animated.timing(opacity, { toValue: 0, duration: reducedMotion ? 0 : DURATIONS.reveal, useNativeDriver: true }).start();`,
      filename: 'components/ui/OfflineBanner.tsx',
    },
    {
      code: `Animated.timing(val, { toValue: 1, duration: 200, useNativeDriver: true }).start();`,
      filename: 'utils/motion.ts',
    },
  ],
  invalid: [
    {
      code: `Animated.timing(pulse, { toValue: 1, duration: 800, useNativeDriver: true }).start();`,
      filename: 'components/ui/ThreadRow.tsx',
      errors: [{ messageId: 'noUnbudgetedDuration' }],
    },
    {
      code: `Animated.timing(slide, { toValue: 0, duration: 180, easing: EASING.out, useNativeDriver: true }).start();`,
      filename: 'app/index.tsx',
      errors: [{ messageId: 'noUnbudgetedDuration' }],
    },
  ],
});
