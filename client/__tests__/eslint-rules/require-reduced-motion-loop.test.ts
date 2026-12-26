import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/require-reduced-motion-loop';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('require-reduced-motion-loop', ruleModule, {
  valid: [
    {
      code: `
        import { useReducedMotion } from '../hooks/useReducedMotion';
        function Spinner() {
          const reducedMotion = useReducedMotion();
          if (!reducedMotion) {
            Animated.loop(Animated.timing(val, { toValue: 1, duration: 500, useNativeDriver: true })).start();
          }
          return null;
        }
      `,
    },
    {
      code: `
        function Fade() {
          Animated.timing(opacity, { toValue: 1, duration: 200, useNativeDriver: true }).start();
          return null;
        }
      `,
    },
  ],
  invalid: [
    {
      code: `
        function Pulse() {
          Animated.loop(Animated.timing(pulse, { toValue: 1, duration: 800, useNativeDriver: true })).start();
          return null;
        }
      `,
      errors: [{ messageId: 'requireReducedMotionLoop' }],
    },
    {
      code: `
        const loop = Animated.loop(Animated.sequence([a, b]));
        loop.start();
      `,
      errors: [{ messageId: 'requireReducedMotionLoop' }],
    },
  ],
});
