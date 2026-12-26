import { reset, snapshot } from '../utils/metrics';
import { METRIC_NAMES } from '../utils/metricsCatalog';
import {
  ChatTurnMetricsSchema,
  parseChatTurnMetrics,
  startTurn,
} from '../utils/chatTurnMetrics';

describe('chatTurnMetrics', () => {
  beforeEach(() => {
    reset();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('captures full cloud turn timing, token throughput, and tool stats', () => {
    let clock = [1000, 1050, 1450, 2450];
    jest.spyOn(globalThis.performance, 'now').mockImplementation(() => clock.shift() ?? 2450);

    const turn = startTurn({
      messageId: 'm-1',
      threadId: 't-1',
      engine: 'cloud',
      provider: 'openai',
      model: 'gpt-4o-mini',
    });

    turn.markRequestStart();
    turn.markFirstToken();
    turn.markFirstToken(); // idempotent
    turn.addChars(120);
    turn.addChars(80);
    turn.setTokens(50, 40);
    turn.markTool(110);
    turn.markTool(90);
    turn.setMaxIdleGap(150);
    turn.incrementRetry();

    const result = turn.finish('completed');
    const duplicate = turn.finish('completed');
    expect(duplicate).toBe(result);

    expect(result).toEqual({
      messageId: 'm-1',
      threadId: 't-1',
      engine: 'cloud',
      provider: 'openai',
      model: 'gpt-4o-mini',
      tapAt: 1000,
      requestAt: 1050,
      firstTokenAt: 1450,
      settledAt: 2450,
      ttftMs: 450,
      engineTtftMs: 400,
      modelLoadMs: null,
      totalMs: 1450,
      generationMs: 1000,
      charsGenerated: 200,
      tokensGenerated: 40,
      promptTokens: 50,
      tokensPerSec: 40,
      charsPerSec: 200,
      maxIdleGapMs: 150,
      toolCount: 2,
      toolDurationMs: 200,
      retries: 1,
      outcome: 'completed',
      errorClass: null,
      isSimulated: false,
      createdAt: expect.any(Number),
    });
    expect(typeof result.createdAt).toBe('number');
    expect(result.createdAt).toBeGreaterThan(0);

    expect(ChatTurnMetricsSchema.safeParse(result).success).toBe(true);

    const snap = snapshot();
    expect(snap.stats[METRIC_NAMES.CHAT_TURN_SETTLE_MS]).toMatchObject({ count: 1, max: 1450 });
    expect(snap.stats[METRIC_NAMES.CLOUD_TTFT_MS]).toMatchObject({ count: 1, max: 400 });
    expect(snap.stats[METRIC_NAMES.CLOUD_TOKENS_PER_SEC]).toMatchObject({ count: 1, max: 40 });
    expect(snap.counters[METRIC_NAMES.CHAT_RETRY_COUNT]).toBe(1);
  });

  it('captures local-mock fallback, modelLoadMs, and empty turn outcomes cleanly', () => {
    let clock = [100, 300, 500];
    jest.spyOn(globalThis.performance, 'now').mockImplementation(() => clock.shift() ?? 500);

    const turn = startTurn({
      messageId: 'm-2',
      threadId: 't-2',
      engine: 'local-mock',
    });
    turn.markRequestStart();
    turn.markModelLoaded(180);
    turn.setSimulated(true);
    const metrics = turn.finish('empty');

    expect(metrics.ttftMs).toBeNull();
    expect(metrics.generationMs).toBeNull();
    expect(metrics.charsPerSec).toBeNull();
    expect(metrics.tokensPerSec).toBeNull();
    expect(metrics.modelLoadMs).toBe(180);
    expect(metrics.isSimulated).toBe(true);

    const snap = snapshot();
    expect(snap.counters[METRIC_NAMES.LOCAL_FALLBACK_COUNT]).toBe(1);
    expect(snap.counters[METRIC_NAMES.CHAT_TURN_EMPTY_RESPONSE]).toBe(1);
    expect(snap.stats[METRIC_NAMES.LOCAL_MODEL_LOAD_MS]).toMatchObject({ count: 1, max: 180 });
  });

  it('validates persisted JSON with parseChatTurnMetrics and counts corrupt rows', () => {
    expect(parseChatTurnMetrics('not valid json')).toBeNull();
    expect(parseChatTurnMetrics({ messageId: '' })).toBeNull();
    expect(snapshot().counters[METRIC_NAMES.CHAT_METRICS_CORRUPT_COUNT]).toBe(2);
  });

  it('supports setEngine, addTokens, first-call markRequestStart, markError/hasError, and emitCatalogMetric=false', () => {
    let clock = [100, 120, 200, 300, 500];
    jest.spyOn(globalThis.performance, 'now').mockImplementation(() => clock.shift() ?? 500);

    const turn = startTurn({
      messageId: 'm-loop',
      threadId: 't-loop',
      engine: 'local-gguf',
    });

    turn.markRequestStart(); // 120 (must stick across multi-iteration loop)
    turn.markModelLoaded(250, { emitCatalogMetric: false });
    turn.markFirstToken(); // 200
    turn.markRequestStart(); // 300 - ignored on subsequent iterations
    turn.addTokens(10, 5);
    turn.addTokens(null, 15);
    turn.addTokens(4, null);
    turn.setEngine('local-needle');

    expect(turn.hasError()).toBe(false);
    turn.markError('timeout');
    expect(turn.hasError()).toBe(true);

    const metrics = turn.finish('error');
    expect(metrics.engine).toBe('local-needle');
    expect(metrics.requestAt).toBe(120);
    expect(metrics.engineTtftMs).toBe(80);
    expect(metrics.promptTokens).toBe(14);
    expect(metrics.tokensGenerated).toBe(20);
    expect(metrics.modelLoadMs).toBe(250);
    expect(metrics.errorClass).toBe('timeout');

    const snap = snapshot();
    expect(snap.stats[METRIC_NAMES.LOCAL_MODEL_LOAD_MS]).toBeUndefined();
    expect(snap.counters[METRIC_NAMES.LOCAL_TIMEOUT_COUNT]).toBe(1);
  });

  it('increments LOCAL_FALLBACK_COUNT when isSimulated is true even on non-mock local engine', () => {
    const turn = startTurn({
      messageId: 'm-sim',
      threadId: 't-sim',
      engine: 'local-gemma',
      isSimulated: true,
    });
    turn.finish('completed');
    expect(snapshot().counters[METRIC_NAMES.LOCAL_FALLBACK_COUNT]).toBe(1);
  });

  describe('ChatTurnMetricsSchema edge validation', () => {
    function makeValidMetrics() {
      return {
        messageId: 'm-1',
        threadId: 't-1',
        engine: 'cloud' as const,
        provider: 'openai',
        model: 'gpt-4o-mini',
        tapAt: 0,
        requestAt: 10,
        firstTokenAt: null,
        settledAt: 50,
        ttftMs: null,
        engineTtftMs: null,
        modelLoadMs: null,
        totalMs: 50,
        generationMs: null,
        charsGenerated: 0,
        tokensGenerated: null,
        promptTokens: null,
        tokensPerSec: null,
        charsPerSec: null,
        maxIdleGapMs: null,
        toolCount: null,
        toolDurationMs: null,
        retries: 0,
        outcome: 'completed' as const,
        errorClass: null,
        isSimulated: false,
      };
    }

    it('accepts valid objects with omitted, undefined, or zero createdAt and strips unknown keys', () => {
      const base = makeValidMetrics();
      const withoutCreatedAt = ChatTurnMetricsSchema.safeParse(base);
      expect(withoutCreatedAt.success).toBe(true);
      if (withoutCreatedAt.success) {
        expect(Object.prototype.hasOwnProperty.call(withoutCreatedAt.data, 'createdAt')).toBe(false);
        expect(withoutCreatedAt.data).not.toBe(base);
      }

      const withUndefined = ChatTurnMetricsSchema.safeParse({ ...base, createdAt: undefined });
      expect(withUndefined.success).toBe(true);
      if (withUndefined.success) {
        expect(Object.prototype.hasOwnProperty.call(withUndefined.data, 'createdAt')).toBe(true);
        expect(withUndefined.data.createdAt).toBeUndefined();
      }

      const withExtra = ChatTurnMetricsSchema.safeParse({
        ...base,
        createdAt: 0,
        provider: '',
        model: '',
        errorClass: '',
        extraSecret: 'must-not-leak',
      });
      expect(withExtra.success).toBe(true);
      if (withExtra.success) {
        expect(withExtra.data.createdAt).toBe(0);
        expect(Object.prototype.hasOwnProperty.call(withExtra.data, 'extraSecret')).toBe(false);
        expect(Object.keys(withExtra.data)).toHaveLength(27);
      }

      const nullProto = Object.assign(Object.create(null), base);
      expect(ChatTurnMetricsSchema.safeParse(nullProto).success).toBe(true);
    });

    it('accepts every valid engine and outcome literal and safe integer bounds', () => {
      const engines = ['server', 'cloud', 'local-gguf', 'local-needle', 'local-gemma', 'local-mock'] as const;
      const outcomes = ['completed', 'aborted', 'error', 'empty'] as const;
      for (const engine of engines) {
        expect(ChatTurnMetricsSchema.safeParse({ ...makeValidMetrics(), engine }).success).toBe(true);
      }
      for (const outcome of outcomes) {
        expect(ChatTurnMetricsSchema.safeParse({ ...makeValidMetrics(), outcome }).success).toBe(true);
      }
      expect(
        ChatTurnMetricsSchema.safeParse({
          ...makeValidMetrics(),
          tapAt: -0,
          charsGenerated: Number.MAX_SAFE_INTEGER,
          tokensGenerated: Number.MAX_SAFE_INTEGER,
          promptTokens: 0,
          toolCount: 0,
          retries: Number.MAX_SAFE_INTEGER,
        }).success
      ).toBe(true);
    });

    it('rejects non-plain objects and invalid field types, ranges, and null createdAt', () => {
      expect(ChatTurnMetricsSchema.safeParse(null).success).toBe(false);
      expect(ChatTurnMetricsSchema.safeParse(undefined).success).toBe(false);
      expect(ChatTurnMetricsSchema.safeParse([]).success).toBe(false);
      expect(ChatTurnMetricsSchema.safeParse('str').success).toBe(false);
      expect(ChatTurnMetricsSchema.safeParse(42).success).toBe(false);
      expect(ChatTurnMetricsSchema.safeParse(new Date()).success).toBe(false);
      expect(ChatTurnMetricsSchema.safeParse(new Map()).success).toBe(false);

      const invalidCases: Record<string, unknown>[] = [
        { messageId: '' },
        { messageId: 123 },
        { threadId: '' },
        { threadId: null },
        { engine: 'unknown' },
        { outcome: 'cancelled' },
        { provider: undefined },
        { model: 123 },
        { errorClass: undefined },
        { isSimulated: 'false' },
        { createdAt: null },
        { createdAt: -1 },
        { createdAt: Number.NaN },
        { createdAt: Number.POSITIVE_INFINITY },
        { tapAt: -0.1 },
        { requestAt: Number.NaN },
        { firstTokenAt: Number.NEGATIVE_INFINITY },
        { settledAt: Number.POSITIVE_INFINITY },
        { ttftMs: -1 },
        { engineTtftMs: '10' },
        { modelLoadMs: undefined },
        { totalMs: -5 },
        { generationMs: Number.NaN },
        { charsGenerated: 1.5 },
        { charsGenerated: -1 },
        { charsGenerated: Number.MAX_SAFE_INTEGER + 1 },
        { tokensGenerated: 0.25 },
        { promptTokens: 1e20 },
        { tokensPerSec: -0.01 },
        { charsPerSec: Number.POSITIVE_INFINITY },
        { maxIdleGapMs: -2 },
        { toolCount: 2.1 },
        { toolDurationMs: -1 },
        { retries: 1.1 },
        { retries: Number.MAX_SAFE_INTEGER + 1 },
      ];

      for (const patch of invalidCases) {
        const res = ChatTurnMetricsSchema.safeParse({ ...makeValidMetrics(), ...patch });
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(res.error.issues.length).toBeGreaterThan(0);
        }
      }
    });
  });
});
