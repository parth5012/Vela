import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/no-secret-in-metric';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('no-secret-in-metric', ruleModule, {
  valid: [
    {
      code: 'console.log("[auth] apiKey check skipped — missing configuration");',
    },
    {
      code: 'record("sse.latency", durationMs); perfTracker.recordMetric("tokens", count);',
    },
    {
      code: 'console.error("[config] status", { hasKey: hasApiKey, apiKey: "[REDACTED]" });',
    },
    {
      code: 'setTurnMetrics({ latencyMs: 40, tokenCount: 120 });',
    },
  ],
  invalid: [
    {
      code: 'console.log("key:", apiKey);',
      errors: [{ messageId: 'noSecretInMetric' }],
    },
    {
      code: 'console.warn({ cloudApiKeys, authToken });',
      errors: [{ messageId: 'noSecretInMetric' }, { messageId: 'noSecretInMetric' }],
    },
    {
      code: 'perfTracker.recordMetric("token", accessToken as unknown as number);',
      errors: [{ messageId: 'noSecretInMetric' }],
    },
    {
      code: 'record("auth", config.secret);',
      errors: [{ messageId: 'noSecretInMetric' }],
    },
    {
      code: 'setTurnMetrics({ token: `Bearer ${bearer}`, refresh: refreshToken, pass: password });',
      errors: [
        { messageId: 'noSecretInMetric' },
        { messageId: 'noSecretInMetric' },
        { messageId: 'noSecretInMetric' },
      ],
    },
    {
      code: 'console.log("leak", userApiKey, clientSecret, oauthCredential, authorizationHeader);',
      errors: [
        { messageId: 'noSecretInMetric' },
        { messageId: 'noSecretInMetric' },
        { messageId: 'noSecretInMetric' },
        { messageId: 'noSecretInMetric' },
      ],
    },
    {
      code: 'console.log("computed", obj["apiKey"], (cfg as any).privateKey);',
      errors: [{ messageId: 'noSecretInMetric' }, { messageId: 'noSecretInMetric' }],
    },
  ],
});
