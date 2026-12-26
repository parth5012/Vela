import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/no-uncleaned-listener';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('no-uncleaned-listener', ruleModule, {
  valid: [
    {
      code: `
        useEffect(() => {
          const sub = AppState.addEventListener('change', onChange);
          return () => sub.remove();
        }, []);
      `,
    },
    {
      code: `
        useEffect(() => {
          const sub = AppState.addEventListener('change', onChange);
          return () => sub.unsubscribe();
        }, []);
      `,
    },
    {
      code: `
        useEffect(() => {
          const sub = Keyboard.addListener('keyboardDidShow', onShow);
          return () => sub?.remove?.();
        }, []);
      `,
    },
    {
      code: `
        useEffect(() => {
          const unsub = NetInfo.addEventListener(onNet);
          return () => unsub();
        }, []);
      `,
    },
    {
      code: `
        useEffect(() => {
          document.addEventListener('visibilitychange', onVis);
          return () => document.removeEventListener('visibilitychange', onVis);
        }, []);
      `,
    },
    {
      code: `
        useEffect(() => {
          if (!active) return;
          let timerId: ReturnType<typeof setInterval> | null = null;
          const stopTimer = () => {
            if (timerId !== null) clearInterval(timerId);
          };
          timerId = setInterval(poll, 1000);
          return () => stopTimer();
        }, [active]);
      `,
    },
    {
      code: `
        useEffect(() => {
          const controller = new AbortController();
          document.addEventListener('keydown', onKey, { signal: controller.signal });
          return () => controller.abort();
        }, []);
      `,
    },
    {
      code: `
        function attachOutsideEffect() {
          AppState.addEventListener('change', () => {});
        }
      `,
    },
  ],
  invalid: [
    {
      code: `
        useEffect(() => {
          AppState.addEventListener('change', onChange);
        }, []);
      `,
      errors: [{ messageId: 'uncleanedListener' }],
    },
    {
      code: `
        useEffect(() => {
          const sub = Keyboard.addListener('keyboardDidHide', onHide);
          return () => { console.log(sub); };
        }, []);
      `,
      errors: [{ messageId: 'uncleanedListener' }],
    },
    {
      code: `
        useEffect(() => {
          NetInfo.addEventListener(onNet);
        }, []);
      `,
      errors: [{ messageId: 'uncleanedListener' }],
    },
    {
      code: `
        useEffect(() => {
          document.addEventListener('visibilitychange', onVis);
          return () => {};
        }, []);
      `,
      errors: [{ messageId: 'uncleanedListener' }],
    },
    {
      code: `
        useEffect(() => {
          const id = setInterval(tick, 1000);
          return () => clearTimeout(id);
        }, []);
      `,
      errors: [{ messageId: 'uncleanedListener' }],
    },
  ],
});
