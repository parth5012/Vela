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
});
