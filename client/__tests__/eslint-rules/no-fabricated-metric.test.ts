import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/no-fabricated-metric';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('no-fabricated-metric', ruleModule, {
  valid: [
    {
      code: 'const telemetry = { ttftMs: measuredTtft ?? null, tokensPerSec: measuredTps ?? undefined };',
    },
    {
      code: 'const anim = { duration: props.duration ?? 250 };',
    },
    {
      code: 'const durationMaxMs = input.durationMaxMs ?? 0;',
    },
    {
      code: 'const usage = { completionTokens: Number(json.usage?.output_tokens ?? 0) };',
    },
    {
      code: 'record("sse.ttfc", measuredTtft);',
    },
    {
      code: 'const telemetry = { ttftMs: raw != null ? raw : null };',
    },
  ],
  invalid: [
    {
      code: 'const telemetry = { ttftMs: telemetryData.ttftMs || 150, peakRamMb: telemetryData.peakRamMb || 1850 };',
      errors: [{ messageId: 'noFabricatedMetric' }, { messageId: 'noFabricatedMetric' }],
    },
    {
      code: 'record("chat.latency", latencyMs ?? 0);',
      errors: [{ messageId: 'noFabricatedMetric' }],
    },
    {
      code: 'setTurnMetrics({ tokensPerSec: rawPerSec ?? 12.5, thermalStatus: status || "nominal" });',
      errors: [{ messageId: 'noFabricatedMetric' }, { messageId: 'noFabricatedMetric' }],
    },
    {
      code: 'const benchmarkRunner = { runInference: () => ({ durationMs: rawDuration ?? -1, fps: currentFps || 60 }) };',
      errors: [{ messageId: 'noFabricatedMetric' }, { messageId: 'noFabricatedMetric' }],
    },
    {
      code: 'const telemetry = { ttftMs: raw != null ? raw : 150 };',
      errors: [{ messageId: 'noFabricatedMetric' }],
    },
    {
      code: 'function recordTurnMetrics(raw: number | null) { const ttftMs = raw ?? 150; setTurnMetrics({ ttftMs }); }',
      errors: [{ messageId: 'noFabricatedMetric' }],
    },
  ],
});
