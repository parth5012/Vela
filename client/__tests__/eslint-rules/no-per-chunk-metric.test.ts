import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/no-per-chunk-metric';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('no-per-chunk-metric', ruleModule, {
  valid: [
    {
      code: 'function finalizeTurn() { record("sse.chunk_count", 10); counter("sse.successes").inc(); perfTracker.recordMetric("turn_ms", 50); }',
    },
    {
      code: 'function startLoop() { const c = counter("frames.dropped"); function tick() { c.inc(); } return tick; }',
    },
    {
      code: 'const handleDelta = (delta: string) => { const schema = z.record(z.string(), z.any()); return delta + String(Boolean(schema)); };',
    },
    {
      code: 'function onTurnDone() { setTurnMetrics({ tokens: 42 }); timer("sse.turn").stop(); histogram("sse.bytes").observe(100); }',
    },
  ],
  invalid: [
    {
      code: 'function appendChunk(chunk: string) { record("sse.chunk_size", chunk.length); }',
      errors: [{ messageId: 'noPerChunkMetric' }],
    },
    {
      code: 'class Streamer { deliverTokens(tokens: string) { counter("tokens.delivered").inc(); } }',
      errors: [{ messageId: 'noPerChunkMetric' }],
    },
    {
      code: 'const handleDelta = (delta: string) => { perfTracker.recordMetric("delta_len", delta.length); };',
      errors: [{ messageId: 'noPerChunkMetric' }],
    },
    {
      code: 'const opts = { onToken: (tok: string) => { setTurnMetrics({ lastToken: tok.length }); } };',
      errors: [{ messageId: 'noPerChunkMetric' }],
    },
    {
      code: 'function tick() { const t = timer("frame.tick"); [1].forEach(() => histogram("frame.hist").observe(1)); return t; }',
      errors: [{ messageId: 'noPerChunkMetric' }, { messageId: 'noPerChunkMetric' }],
    },
    {
      code: 'const onChunk = (c: string) => { record("chunk.bytes", c.length); };',
      errors: [{ messageId: 'noPerChunkMetric' }],
    },
    {
      code: 'stream.onChunk((c: string) => { record("chunk.bytes", c.length); });',
      errors: [{ messageId: 'noPerChunkMetric' }],
    },
    {
      code: 'const onToken = useCallback((t: string) => { record("token.bytes", t.length); }, []);',
      errors: [{ messageId: 'noPerChunkMetric' }],
    },
    {
      code: 'function onDelta(d: string) { record("delta.bytes", d.length); }',
      errors: [{ messageId: 'noPerChunkMetric' }],
    },
    {
      code: 'function appendToken(t: string) { record("tok.len", t.length); }',
      errors: [{ messageId: 'noPerChunkMetric' }],
    },
    {
      code: 'function onFrame() { record("frame.ms", 16); }',
      errors: [{ messageId: 'noPerChunkMetric' }],
    },
    {
      code: 'requestAnimationFrame(() => { record("frame.raf", 1); });',
      errors: [{ messageId: 'noPerChunkMetric' }],
    },
    {
      code: 'import { record as rec } from "./metrics"; function onChunk(c: string) { rec("chunk.bytes", c.length); }',
      errors: [{ messageId: 'noPerChunkMetric' }],
    },
  ],
});
