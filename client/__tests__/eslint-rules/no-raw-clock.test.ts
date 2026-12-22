import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/no-raw-clock';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('no-raw-clock', ruleModule, {
  valid: [
    {
      filename: 'utils/chat.ts',
      code: "import { nowMs } from './monotonicClock'; const t0 = nowMs(); const dt = nowMs() - t0;",
    },
    {
      filename: 'utils/chat.ts',
      code: 'const createdAt = Date.now(); const expiresAt = Date.now() + 5000;',
    },
    {
      filename: 'utils/monotonicClock.ts',
      code: 'export function nowMs(): number { return typeof performance !== "undefined" ? performance.now() : Date.now(); }',
    },
    {
      filename: 'D:\\repo\\client\\utils\\perfTracker.ts',
      code: 'const start = performance.now(); const elapsed = Date.now() - start;',
    },
    {
      filename: 'perf/harness.ts',
      code: 'const t = performance.now(); const d = Date.now() - t;',
    },
    {
      filename: 'components/Timer.tsx',
      code: 'export function Timer() { const hasPerf = typeof performance.now === "function"; return <div>{String(hasPerf)}</div>; }',
    },
    {
      filename: 'utils/providers/models.ts',
      code: 'if (Date.now() - parsed.timestamp < CACHE_TTL_MS) {}',
    },
    {
      filename: 'app/tasks.tsx',
      code: 'const isRecent = Date.now() - Number(latest.started_at) < RECENT_RUN_WINDOW_MS;',
    },
    {
      filename: 'utils/cache.ts',
      code: 'function isFresh(persistedTimestamp: number, fetchedAt: number, lastSyncMs: number) { return Date.now() - persistedTimestamp < 1000 && Date.now() - fetchedAt < 1000 && Date.now() - lastSyncMs < 1000; }',
    },
  ],
  invalid: [
    {
      filename: 'utils/stream.ts',
      code: 'const start = performance.now();',
      errors: [{ messageId: 'noPerformanceNow' }],
    },
    {
      filename: 'utils/stream.ts',
      code: 'const start = globalThis.performance?.now();',
      errors: [{ messageId: 'noPerformanceNow' }],
    },
    {
      filename: 'utils/healthProbe.ts',
      code: 'const start = Date.now(); const latencyMs = Date.now() - start;',
      errors: [{ messageId: 'noDateNowElapsed' }],
    },
    {
      filename: 'hooks/useVoiceInput.ts',
      code: 'const startedAt = Date.now(); const elapsed = Date.now() - startedAt;',
      errors: [{ messageId: 'noDateNowElapsed' }],
    },
    {
      filename: 'utils/healthProbe.ts',
      code: 'const remaining = deadlineMs - Date.now();',
      errors: [{ messageId: 'noDateNowElapsed' }],
    },
    {
      filename: 'utils/stream.ts',
      code: 'const start = new Date().getTime(); const dt = new Date().getTime() - start;',
      errors: [{ messageId: 'noDateNowElapsed' }],
    },
    {
      filename: 'utils/stream.ts',
      code: 'const start = +new Date(); const dt = +new Date() - start;',
      errors: [{ messageId: 'noDateNowElapsed' }],
    },
  ],
});
