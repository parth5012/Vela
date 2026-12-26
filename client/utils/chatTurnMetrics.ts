import { z } from 'zod';
import { counter, record } from './metrics';
import { nowMs } from './monotonicClock';
import { METRIC_NAMES, redactSecrets } from './metricsCatalog';

export type ChatEngine =
  | 'server'
  | 'cloud'
  | 'local-gguf'
  | 'local-needle'
  | 'local-gemma'
  | 'local-mock';

export type TurnOutcome = 'completed' | 'aborted' | 'error' | 'empty';

export interface ChatTurnMetrics {
  messageId: string;
  threadId: string;
  engine: ChatEngine;
  provider: string | null;
  model: string | null;
  tapAt: number;
  requestAt: number;
  firstTokenAt: number | null;
  settledAt: number;
  ttftMs: number | null;
  engineTtftMs: number | null;
  modelLoadMs: number | null;
  totalMs: number;
  generationMs: number | null;
  charsGenerated: number;
  tokensGenerated: number | null;
  promptTokens: number | null;
  tokensPerSec: number | null;
  charsPerSec: number | null;
  maxIdleGapMs: number | null;
  toolCount: number | null;
  toolDurationMs: number | null;
  retries: number;
  outcome: TurnOutcome;
  errorClass: string | null;
  isSimulated: boolean;
  createdAt?: number;
}

export const ChatTurnMetricsSchema = z.object({
  messageId: z.string().min(1),
  threadId: z.string().min(1),
  engine: z.enum(['server', 'cloud', 'local-gguf', 'local-needle', 'local-gemma', 'local-mock']),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  tapAt: z.number().min(0),
  requestAt: z.number().min(0),
  firstTokenAt: z.number().min(0).nullable(),
  settledAt: z.number().min(0),
  ttftMs: z.number().min(0).nullable(),
  engineTtftMs: z.number().min(0).nullable(),
  modelLoadMs: z.number().min(0).nullable(),
  totalMs: z.number().min(0),
  generationMs: z.number().min(0).nullable(),
  charsGenerated: z.number().int().min(0),
  tokensGenerated: z.number().int().min(0).nullable(),
  promptTokens: z.number().int().min(0).nullable(),
  tokensPerSec: z.number().min(0).nullable(),
  charsPerSec: z.number().min(0).nullable(),
  maxIdleGapMs: z.number().min(0).nullable(),
  toolCount: z.number().int().min(0).nullable(),
  toolDurationMs: z.number().min(0).nullable(),
  retries: z.number().int().min(0),
  outcome: z.enum(['completed', 'aborted', 'error', 'empty']),
  errorClass: z.string().nullable(),
  isSimulated: z.boolean(),
  createdAt: z.number().min(0).optional(),
});

export interface StartTurnParams {
  messageId: string;
  threadId: string;
  engine: ChatEngine;
  provider?: string | null;
  model?: string | null;
  tapAt?: number;
  isSimulated?: boolean;
}

export interface TurnCapture {
  setEngine(engine: ChatEngine): void;
  markRequestStart(): void;
  markModelLoaded(ms: number, opts?: { emitCatalogMetric?: boolean }): void;
  markFirstToken(): void;
  addChars(n: number): void;
  setTokens(prompt: number | null, completion: number | null): void;
  addTokens(promptDelta: number | null, completionDelta: number | null): void;
  markTool(durationMs: number): void;
  setMaxIdleGap(ms: number): void;
  incrementRetry(): void;
  setErrorClass(cls: string | null): void;
  markError(cls: string): void;
  hasError(): boolean;
  setSimulated(flag: boolean): void;
  finish(outcome: TurnOutcome): ChatTurnMetrics;
}

interface MutableTurnState {
  messageId: string;
  threadId: string;
  engine: ChatEngine;
  provider: string | null;
  model: string | null;
  tapAt: number;
  requestAt: number;
  requestStarted: boolean;
  firstTokenAt: number | null;
  modelLoadMs: number | null;
  emitModelLoadMetric: boolean;
  charsGenerated: number;
  tokensGenerated: number | null;
  promptTokens: number | null;
  maxIdleGapMs: number | null;
  toolCount: number | null;
  toolDurationMs: number | null;
  retries: number;
  errorClass: string | null;
  explicitError: boolean;
  isSimulated: boolean;
  simulatedExplicit: boolean;
}

function emitCloudTurnMetrics(metrics: ChatTurnMetrics): void {
  if (metrics.engineTtftMs !== null && Number.isFinite(metrics.engineTtftMs)) {
    record(METRIC_NAMES.CLOUD_TTFT_MS, metrics.engineTtftMs);
  }
  record(METRIC_NAMES.CLOUD_TOTAL_MS, Math.max(0, metrics.settledAt - metrics.requestAt));
  if (metrics.promptTokens !== null && Number.isFinite(metrics.promptTokens)) {
    record(METRIC_NAMES.CLOUD_TOKENS_IN, metrics.promptTokens);
  }
  if (metrics.tokensGenerated !== null && Number.isFinite(metrics.tokensGenerated)) {
    record(METRIC_NAMES.CLOUD_TOKENS_OUT, metrics.tokensGenerated);
  }
  if (metrics.tokensPerSec !== null && Number.isFinite(metrics.tokensPerSec)) {
    record(METRIC_NAMES.CLOUD_TOKENS_PER_SEC, metrics.tokensPerSec);
  }
  if (metrics.toolCount !== null && Number.isFinite(metrics.toolCount)) {
    record(METRIC_NAMES.CLOUD_TOOL_COUNT, metrics.toolCount);
  }
  if (metrics.toolDurationMs !== null && Number.isFinite(metrics.toolDurationMs)) {
    record(METRIC_NAMES.CLOUD_TOOL_DURATION_MS, metrics.toolDurationMs);
  }
  if (metrics.outcome === 'aborted') {
    counter(METRIC_NAMES.CLOUD_ABORT_COUNT).inc();
  }
}

function emitLocalTurnMetrics(metrics: ChatTurnMetrics, emitModelLoadMetric: boolean): void {
  if (emitModelLoadMetric && metrics.modelLoadMs !== null && Number.isFinite(metrics.modelLoadMs)) {
    record(METRIC_NAMES.LOCAL_MODEL_LOAD_MS, metrics.modelLoadMs);
  }
  if (metrics.engineTtftMs !== null && Number.isFinite(metrics.engineTtftMs)) {
    record(METRIC_NAMES.LOCAL_TTFT_MS, metrics.engineTtftMs);
  }
  record(METRIC_NAMES.LOCAL_TOTAL_MS, Math.max(0, metrics.settledAt - metrics.requestAt));
  if (metrics.tokensGenerated !== null && Number.isFinite(metrics.tokensGenerated)) {
    record(METRIC_NAMES.LOCAL_TOKENS, metrics.tokensGenerated);
  }
  if (metrics.tokensPerSec !== null && Number.isFinite(metrics.tokensPerSec)) {
    record(METRIC_NAMES.LOCAL_TOKENS_PER_SEC, metrics.tokensPerSec);
  }
  if (metrics.charsPerSec !== null && Number.isFinite(metrics.charsPerSec)) {
    record(METRIC_NAMES.LOCAL_CHARS_PER_SEC, metrics.charsPerSec);
  }
  if (metrics.engine === 'local-mock' || metrics.isSimulated) {
    counter(METRIC_NAMES.LOCAL_FALLBACK_COUNT).inc();
  }
  if (metrics.outcome === 'error' && metrics.errorClass === 'timeout') {
    counter(METRIC_NAMES.LOCAL_TIMEOUT_COUNT).inc();
  }
}

function emitTurnMetrics(metrics: ChatTurnMetrics, emitModelLoadMetric: boolean): void {
  record(METRIC_NAMES.CHAT_TURN_SETTLE_MS, metrics.totalMs);
  if (metrics.ttftMs !== null && Number.isFinite(metrics.ttftMs)) {
    record(METRIC_NAMES.CHAT_SEND_TAP_TO_FIRST_TOKEN_MS, metrics.ttftMs);
  }
  if (metrics.engineTtftMs !== null && Number.isFinite(metrics.engineTtftMs)) {
    record(METRIC_NAMES.CHAT_FIRST_CONTENT_MS, metrics.engineTtftMs);
  }
  if (metrics.charsPerSec !== null && Number.isFinite(metrics.charsPerSec)) {
    record(METRIC_NAMES.CHAT_CHARS_PER_SEC, metrics.charsPerSec);
  }
  if (metrics.retries > 0) {
    counter(METRIC_NAMES.CHAT_RETRY_COUNT).inc(metrics.retries);
  }
  if (metrics.outcome === 'empty') {
    counter(METRIC_NAMES.CHAT_TURN_EMPTY_RESPONSE).inc();
  }
  if (metrics.engine === 'cloud') {
    emitCloudTurnMetrics(metrics);
    return;
  }
  if (metrics.engine.startsWith('local-')) {
    emitLocalTurnMetrics(metrics, emitModelLoadMetric);
  }
}

function buildFinalTurnMetrics(state: MutableTurnState, outcome: TurnOutcome, settledAt: number): ChatTurnMetrics {
  const totalMs = Math.max(0, settledAt - state.tapAt);
  const ttftMs = state.firstTokenAt !== null ? Math.max(0, state.firstTokenAt - state.tapAt) : null;
  const engineTtftMs =
    state.firstTokenAt !== null ? Math.max(0, state.firstTokenAt - state.requestAt) : null;
  const generationMs =
    state.firstTokenAt !== null ? Math.max(0, settledAt - state.firstTokenAt) : null;
  const charsPerSec =
    generationMs !== null && generationMs > 0
      ? Number(((state.charsGenerated * 1000) / generationMs).toFixed(2))
      : null;
  const tokensPerSec =
    generationMs !== null && generationMs > 0 && state.tokensGenerated !== null
      ? Number(((state.tokensGenerated * 1000) / generationMs).toFixed(2))
      : null;

  return {
    messageId: state.messageId,
    threadId: state.threadId,
    engine: state.engine,
    provider: state.provider ? redactSecrets(state.provider) : null,
    model: state.model ? redactSecrets(state.model) : null,
    tapAt: state.tapAt,
    requestAt: state.requestAt,
    firstTokenAt: state.firstTokenAt,
    settledAt,
    ttftMs,
    engineTtftMs,
    modelLoadMs: state.modelLoadMs,
    totalMs,
    generationMs,
    charsGenerated: state.charsGenerated,
    tokensGenerated: state.tokensGenerated,
    promptTokens: state.promptTokens,
    tokensPerSec,
    charsPerSec,
    maxIdleGapMs: state.maxIdleGapMs,
    toolCount: state.toolCount,
    toolDurationMs: state.toolDurationMs,
    retries: state.retries,
    outcome,
    errorClass: state.errorClass ? redactSecrets(state.errorClass) : null,
    isSimulated: state.isSimulated,
    createdAt: Date.now(),
  };
}

function createInitialTurnState(params: StartTurnParams): MutableTurnState {
  const tapAt =
    typeof params.tapAt === 'number' && Number.isFinite(params.tapAt) ? params.tapAt : nowMs();
  return {
    messageId: params.messageId,
    threadId: params.threadId,
    engine: params.engine,
    provider: params.provider ?? null,
    model: params.model ?? null,
    tapAt,
    requestAt: tapAt,
    requestStarted: false,
    firstTokenAt: null,
    modelLoadMs: null,
    emitModelLoadMetric: true,
    charsGenerated: 0,
    tokensGenerated: null,
    promptTokens: null,
    maxIdleGapMs: null,
    toolCount: null,
    toolDurationMs: null,
    retries: 0,
    errorClass: null,
    explicitError: false,
    isSimulated: params.isSimulated ?? params.engine === 'local-mock',
    simulatedExplicit: params.isSimulated !== undefined,
  };
}

function normalizeTokenCount(val: number | null): number | null {
  return val !== null && Number.isFinite(val) && val >= 0 ? Math.round(val) : null;
}

function applyTokenDelta(
  state: MutableTurnState,
  promptDelta: number | null,
  completionDelta: number | null
): void {
  const p = normalizeTokenCount(promptDelta);
  const c = normalizeTokenCount(completionDelta);
  if (p !== null) state.promptTokens = (state.promptTokens ?? 0) + p;
  if (c !== null) state.tokensGenerated = (state.tokensGenerated ?? 0) + c;
}

function applyToolDuration(state: MutableTurnState, durationMs: number): void {
  state.toolCount = (state.toolCount ?? 0) + 1;
  if (Number.isFinite(durationMs) && durationMs >= 0) {
    state.toolDurationMs = (state.toolDurationMs ?? 0) + durationMs;
  }
}

export function startTurn(params: StartTurnParams): TurnCapture {
  const state = createInitialTurnState(params);
  let finished: ChatTurnMetrics | null = null;

  return {
    setEngine(engine: ChatEngine): void {
      if (finished !== null) return;
      state.engine = engine;
      if (!state.simulatedExplicit) state.isSimulated = engine === 'local-mock';
    },
    markRequestStart(): void {
      if (finished !== null || state.requestStarted) return;
      state.requestStarted = true;
      state.requestAt = nowMs();
    },
    markModelLoaded(ms: number, opts?: { emitCatalogMetric?: boolean }): void {
      if (finished !== null || !Number.isFinite(ms) || ms < 0) return;
      state.modelLoadMs = ms;
      state.emitModelLoadMetric = opts?.emitCatalogMetric ?? true;
    },
    markFirstToken(): void {
      if (finished === null && state.firstTokenAt === null) state.firstTokenAt = nowMs();
    },
    addChars(n: number): void {
      if (finished === null && Number.isFinite(n) && n > 0) state.charsGenerated += Math.round(n);
    },
    setTokens(prompt: number | null, completion: number | null): void {
      if (finished !== null) return;
      state.promptTokens = normalizeTokenCount(prompt);
      state.tokensGenerated = normalizeTokenCount(completion);
    },
    addTokens(promptDelta: number | null, completionDelta: number | null): void {
      if (finished === null) applyTokenDelta(state, promptDelta, completionDelta);
    },
    markTool(durationMs: number): void {
      if (finished === null) applyToolDuration(state, durationMs);
    },
    setMaxIdleGap(ms: number): void {
      if (finished !== null || !Number.isFinite(ms) || ms < 0) return;
      state.maxIdleGapMs = state.maxIdleGapMs === null ? ms : Math.max(state.maxIdleGapMs, ms);
    },
    incrementRetry(): void {
      if (finished === null) state.retries += 1;
    },
    setErrorClass(cls: string | null): void {
      if (finished !== null) return;
      state.errorClass = cls !== null ? redactSecrets(cls) : null;
      if (cls === null) state.explicitError = false;
    },
    markError(cls: string): void {
      if (finished !== null) return;
      state.errorClass = redactSecrets(cls);
      state.explicitError = true;
    },
    hasError(): boolean {
      return state.explicitError;
    },
    setSimulated(flag: boolean): void {
      if (finished !== null) return;
      state.isSimulated = Boolean(flag);
      state.simulatedExplicit = true;
    },
    finish(outcome: TurnOutcome): ChatTurnMetrics {
      if (finished !== null) return finished;
      const metrics = buildFinalTurnMetrics(state, outcome, nowMs());
      finished = metrics;
      emitTurnMetrics(metrics, state.emitModelLoadMetric);
      return metrics;
    },
  };
}

export function parseChatTurnMetrics(raw: unknown): ChatTurnMetrics | null {
  let candidate: unknown = raw;
  if (typeof raw === 'string') {
    try {
      candidate = JSON.parse(raw);
    } catch {
      counter(METRIC_NAMES.CHAT_METRICS_CORRUPT_COUNT).inc();
      return null;
    }
  }
  const parsed = ChatTurnMetricsSchema.safeParse(candidate);
  if (!parsed.success) {
    counter(METRIC_NAMES.CHAT_METRICS_CORRUPT_COUNT).inc();
    return null;
  }
  return parsed.data;
}
