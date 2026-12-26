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

export type ChatTurnMetricsParseResult =
  | { success: true; data: ChatTurnMetrics }
  | { success: false; error: { issues: string[] } };

type IdentityFields = Pick<
  ChatTurnMetrics,
  'messageId' | 'threadId' | 'engine' | 'provider' | 'model'
>;
type TimingFields = Pick<
  ChatTurnMetrics,
  | 'tapAt'
  | 'requestAt'
  | 'firstTokenAt'
  | 'settledAt'
  | 'ttftMs'
  | 'engineTtftMs'
  | 'modelLoadMs'
  | 'totalMs'
  | 'generationMs'
>;
type ThroughputFields = Pick<
  ChatTurnMetrics,
  | 'charsGenerated'
  | 'tokensGenerated'
  | 'promptTokens'
  | 'tokensPerSec'
  | 'charsPerSec'
  | 'maxIdleGapMs'
  | 'toolCount'
  | 'toolDurationMs'
>;
type MetaFields = Pick<
  ChatTurnMetrics,
  'retries' | 'outcome' | 'errorClass' | 'isSimulated' | 'createdAt'
>;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isChatEngine(value: unknown): value is ChatEngine {
  switch (value) {
    case 'server':
    case 'cloud':
    case 'local-gguf':
    case 'local-needle':
    case 'local-gemma':
    case 'local-mock':
      return true;
    default:
      return false;
  }
}

function isTurnOutcome(value: unknown): value is TurnOutcome {
  switch (value) {
    case 'completed':
    case 'aborted':
    case 'error':
    case 'empty':
      return true;
    default:
      return false;
  }
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1;
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isNullableNonNegativeNumber(value: unknown): value is number | null {
  return value === null || isNonNegativeNumber(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isNullableNonNegativeInt(value: unknown): value is number | null {
  return value === null || isNonNegativeInt(value);
}

function isBoolean(value: unknown): value is boolean {
  return typeof value === 'boolean';
}

function readOwnProperty(raw: Record<string, unknown>, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(raw, key) ? raw[key] : undefined;
}

const MAX_VALIDATION_ISSUES = 32;

function recordIssue(issues: string[], field: string): void {
  if (issues.length < MAX_VALIDATION_ISSUES) {
    issues.push(field);
  }
}

function checkField<T>(
  raw: Record<string, unknown>,
  key: string,
  guard: (value: unknown) => value is T,
  issues: string[]
): T | undefined {
  const value = readOwnProperty(raw, key);
  if (guard(value)) return value;
  recordIssue(issues, key);
  return undefined;
}

function parseIdentityFields(raw: Record<string, unknown>, issues: string[]): IdentityFields | null {
  const messageId = checkField(raw, 'messageId', isNonEmptyString, issues);
  const threadId = checkField(raw, 'threadId', isNonEmptyString, issues);
  const engine = checkField(raw, 'engine', isChatEngine, issues);
  const provider = checkField(raw, 'provider', isNullableString, issues);
  const model = checkField(raw, 'model', isNullableString, issues);
  if (
    messageId === undefined ||
    threadId === undefined ||
    engine === undefined ||
    provider === undefined ||
    model === undefined
  ) {
    return null;
  }
  return { messageId, threadId, engine, provider, model };
}

function parseTimingFields(raw: Record<string, unknown>, issues: string[]): TimingFields | null {
  const tapAt = checkField(raw, 'tapAt', isNonNegativeNumber, issues);
  const requestAt = checkField(raw, 'requestAt', isNonNegativeNumber, issues);
  const firstTokenAt = checkField(raw, 'firstTokenAt', isNullableNonNegativeNumber, issues);
  const settledAt = checkField(raw, 'settledAt', isNonNegativeNumber, issues);
  const ttftMs = checkField(raw, 'ttftMs', isNullableNonNegativeNumber, issues);
  const engineTtftMs = checkField(raw, 'engineTtftMs', isNullableNonNegativeNumber, issues);
  const modelLoadMs = checkField(raw, 'modelLoadMs', isNullableNonNegativeNumber, issues);
  const totalMs = checkField(raw, 'totalMs', isNonNegativeNumber, issues);
  const generationMs = checkField(raw, 'generationMs', isNullableNonNegativeNumber, issues);
  if (
    tapAt === undefined ||
    requestAt === undefined ||
    firstTokenAt === undefined ||
    settledAt === undefined ||
    ttftMs === undefined ||
    engineTtftMs === undefined ||
    modelLoadMs === undefined ||
    totalMs === undefined ||
    generationMs === undefined
  ) {
    return null;
  }
  return {
    tapAt,
    requestAt,
    firstTokenAt,
    settledAt,
    ttftMs,
    engineTtftMs,
    modelLoadMs,
    totalMs,
    generationMs,
  };
}

function parseThroughputFields(
  raw: Record<string, unknown>,
  issues: string[]
): ThroughputFields | null {
  const charsGenerated = checkField(raw, 'charsGenerated', isNonNegativeInt, issues);
  const tokensGenerated = checkField(raw, 'tokensGenerated', isNullableNonNegativeInt, issues);
  const promptTokens = checkField(raw, 'promptTokens', isNullableNonNegativeInt, issues);
  const tokensPerSec = checkField(raw, 'tokensPerSec', isNullableNonNegativeNumber, issues);
  const charsPerSec = checkField(raw, 'charsPerSec', isNullableNonNegativeNumber, issues);
  const maxIdleGapMs = checkField(raw, 'maxIdleGapMs', isNullableNonNegativeNumber, issues);
  const toolCount = checkField(raw, 'toolCount', isNullableNonNegativeInt, issues);
  const toolDurationMs = checkField(raw, 'toolDurationMs', isNullableNonNegativeNumber, issues);
  if (
    charsGenerated === undefined ||
    tokensGenerated === undefined ||
    promptTokens === undefined ||
    tokensPerSec === undefined ||
    charsPerSec === undefined ||
    maxIdleGapMs === undefined ||
    toolCount === undefined ||
    toolDurationMs === undefined
  ) {
    return null;
  }
  return {
    charsGenerated,
    tokensGenerated,
    promptTokens,
    tokensPerSec,
    charsPerSec,
    maxIdleGapMs,
    toolCount,
    toolDurationMs,
  };
}

function parseMetaFields(raw: Record<string, unknown>, issues: string[]): MetaFields | null {
  const retries = checkField(raw, 'retries', isNonNegativeInt, issues);
  const outcome = checkField(raw, 'outcome', isTurnOutcome, issues);
  const errorClass = checkField(raw, 'errorClass', isNullableString, issues);
  const isSimulated = checkField(raw, 'isSimulated', isBoolean, issues);
  const rawCreatedAt = readOwnProperty(raw, 'createdAt');
  const createdAtInvalid = rawCreatedAt !== undefined && !isNonNegativeNumber(rawCreatedAt);
  if (createdAtInvalid) recordIssue(issues, 'createdAt');
  if (
    retries === undefined ||
    outcome === undefined ||
    errorClass === undefined ||
    isSimulated === undefined ||
    createdAtInvalid
  ) {
    return null;
  }
  if (typeof rawCreatedAt === 'number') {
    return { retries, outcome, errorClass, isSimulated, createdAt: rawCreatedAt };
  }
  return { retries, outcome, errorClass, isSimulated };
}

function parseChatTurnMetricsObject(raw: unknown): ChatTurnMetricsParseResult {
  if (!isPlainObject(raw)) {
    return { success: false, error: { issues: ['expected plain object'] } };
  }
  const issues: string[] = [];
  const identity = parseIdentityFields(raw, issues);
  const timing = parseTimingFields(raw, issues);
  const throughput = parseThroughputFields(raw, issues);
  const meta = parseMetaFields(raw, issues);
  if (identity === null || timing === null || throughput === null || meta === null) {
    return { success: false, error: { issues } };
  }
  return {
    success: true,
    data: { ...identity, ...timing, ...throughput, ...meta },
  };
}

export const ChatTurnMetricsSchema = {
  safeParse(raw: unknown): ChatTurnMetricsParseResult {
    return parseChatTurnMetricsObject(raw);
  },
};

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
