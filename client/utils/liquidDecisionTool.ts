import { useConfigStore } from '../store/useConfigStore';
import { useDecisionResultsStore } from '../store/useDecisionResultsStore';
import type {
  LiquidDecisionCostEstimate,
  LiquidDecisionErrorEnvelope,
  LiquidDecisionParsedEnvelope,
  LiquidDecisionResponse,
  LiquidDecisionToolEnvelope,
  LiquidMediaInput,
  LiquidMediaSpec,
  LiquidQuestion,
  LiquidSystemOneRequest,
} from '../types/liquidDecisions';

export type {
  LiquidDecisionErrorEnvelope,
  LiquidDecisionParsedEnvelope,
  LiquidDecisionToolEnvelope,
};
import {
  ensureDecisionConsent,
  type DecisionConsentHandler,
} from './liquidDecisionConsent';
import { isDecisionLocalModel, runLocalDecision } from './localLlm';
import {
  estimateDecisionInput,
  isLiquidDecisionModel,
  runCloudLiquidDecision,
  validateAndPrepareDecisionRequest,
} from './providers/liquidDecisions';

export interface LiquidDecisionExecutionResult {
  success: boolean;
  output: string;
  blockedByConsent?: boolean;
  envelope?: LiquidDecisionParsedEnvelope;
}

export interface LiquidDecisionToolDeps {
  runCloud?: typeof runCloudLiquidDecision;
  runLocal?: typeof runLocalDecision;
  consentHandler?: DecisionConsentHandler;
  signal?: AbortSignal;
  onCancel?: () => void;
  getConfig?: () => {
    connectionMode: 'server' | 'local' | 'cloud';
    liquidApiKey: string;
    liquidDecisionModel: string;
    liquidDecisionsBaseUrl: string;
    localDecisionModelName: string;
  };
}

function parseJsonIfString(value: unknown, fieldName: string): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch (err: any) {
    throw new Error(`Invalid JSON for ${fieldName}: ${err?.message || String(err)}`);
  }
}

function coerceMediaList(
  value: unknown,
  fieldName: string
): LiquidMediaInput[] | undefined {
  const parsed = parseJsonIfString(value, fieldName);
  if (parsed === undefined || parsed === null) return undefined;
  if (!Array.isArray(parsed)) {
    throw new Error(`${fieldName} must be an array.`);
  }
  return parsed as LiquidMediaInput[];
}

function coerceMediaSpecs(
  value: unknown,
  fieldName: string
): LiquidMediaSpec[] | undefined {
  const parsed = parseJsonIfString(value, fieldName);
  if (parsed === undefined || parsed === null) return undefined;
  if (!Array.isArray(parsed)) {
    throw new Error(`${fieldName} must be an array.`);
  }
  return parsed.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`Each entry in ${fieldName} must be an object.`);
    }
    const raw = entry as Record<string, unknown>;
    const spec: LiquidMediaSpec = {};
    if (typeof raw.width === 'number' && Number.isFinite(raw.width)) {
      spec.width = raw.width;
    }
    if (typeof raw.height === 'number' && Number.isFinite(raw.height)) {
      spec.height = raw.height;
    }
    const rawDuration = raw.durationSeconds ?? raw.duration_seconds;
    if (typeof rawDuration === 'number' && Number.isFinite(rawDuration)) {
      spec.durationSeconds = rawDuration;
    }
    return spec;
  });
}

function summarizeState(state: LiquidSystemOneRequest['state']): string | undefined {
  if (state === null || state === undefined) return undefined;
  if (typeof state === 'string') {
    const normalized = state.trim().replace(/\s+/g, ' ');
    return normalized.length > 160 ? `${normalized.slice(0, 157)}...` : normalized;
  }
  if (Array.isArray(state)) {
    return `Multimodal input (${state.length} parts)`;
  }
  const json = JSON.stringify(state);
  return json.length > 160 ? `${json.slice(0, 157)}...` : json;
}

function resolveExecutionTarget(
  requestedMode: string | undefined,
  requestedModel: string | undefined,
  cfg: ReturnType<NonNullable<LiquidDecisionToolDeps['getConfig']>>
): { executionMode: 'cloud' | 'local'; model: string } {
  const normalizedMode = (requestedMode || 'auto').toLowerCase();
  const explicitModel = requestedModel?.trim();

  if (normalizedMode === 'local') {
    return {
      executionMode: 'local',
      model: explicitModel || cfg.localDecisionModelName || 'Liquid d1-omni 600M (GGUF)',
    };
  }

  if (normalizedMode === 'cloud') {
    return {
      executionMode: 'cloud',
      model: explicitModel || cfg.liquidDecisionModel || 'd1.2',
    };
  }

  if (explicitModel) {
    if (isDecisionLocalModel(explicitModel)) {
      return { executionMode: 'local', model: explicitModel };
    }
    if (isLiquidDecisionModel(explicitModel)) {
      return { executionMode: 'cloud', model: explicitModel };
    }
  }

  if (cfg.connectionMode === 'local' && !cfg.liquidApiKey.trim()) {
    return {
      executionMode: 'local',
      model: explicitModel || cfg.localDecisionModelName || 'Liquid d1-omni 600M (GGUF)',
    };
  }

  if (cfg.liquidApiKey.trim()) {
    return {
      executionMode: 'cloud',
      model: explicitModel || cfg.liquidDecisionModel || 'd1.2',
    };
  }

  return {
    executionMode: 'local',
    model: explicitModel || cfg.localDecisionModelName || 'Liquid d1-omni 600M (GGUF)',
  };
}

function defaultGetConfig() {
  const state = useConfigStore.getState();
  return {
    connectionMode: state.connectionMode,
    liquidApiKey: state.cloudApiKeys?.liquid || '',
    liquidDecisionModel: state.liquidDecisionModel || 'd1.2',
    liquidDecisionsBaseUrl: state.liquidDecisionsBaseUrl || '',
    localDecisionModelName: state.localDecisionModelName || 'Liquid d1-omni 600M (GGUF)',
  };
}

const MAX_TAG_STATE_CHARS = 512;

export function unescapeCallTagAttribute(rawAttr: string): string {
  if (!rawAttr) return '';
  try {
    return JSON.parse(`"${rawAttr.replace(/[\r\n]/g, '')}"`);
  } catch {
    return rawAttr
      .replace(/\\u003c/gi, '<')
      .replace(/\\u003e/gi, '>')
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\');
  }
}

export interface PreparedDecisionArgs {
  cfg: ReturnType<typeof defaultGetConfig>;
  executionMode: 'cloud' | 'local';
  payload: LiquidSystemOneRequest;
  imageSpecs?: LiquidMediaSpec[];
  audioSpecs?: LiquidMediaSpec[];
  estimate: LiquidDecisionCostEstimate;
  questionCount: number;
  questionTypes: LiquidQuestion['type'][];
}

export function prepareAndEstimateDecisionArgs(
  rawArgs: Record<string, unknown>,
  deps: Pick<LiquidDecisionToolDeps, 'getConfig'> = {},
  executionModeOverride?: 'cloud' | 'local'
): PreparedDecisionArgs {
  const parsedQuestions = parseJsonIfString(rawArgs.questions, 'questions');
  if (
    !parsedQuestions ||
    typeof parsedQuestions !== 'object' ||
    Array.isArray(parsedQuestions) ||
    Object.keys(parsedQuestions).length === 0
  ) {
    throw new Error('questions must be a non-empty object mapping question IDs to schemas.');
  }

  const questions = parsedQuestions as Record<string, LiquidQuestion>;
  let parsedState = rawArgs.state as LiquidSystemOneRequest['state'];
  if (typeof rawArgs.state === 'string') {
    const s = rawArgs.state.trim();
    if (s.startsWith('[') || s.startsWith('{')) {
      try {
        parsedState = JSON.parse(s);
      } catch {
        parsedState = rawArgs.state;
      }
    }
  }

  const images = coerceMediaList(rawArgs.images, 'images');
  const audio = coerceMediaList(rawArgs.audio, 'audio');
  const imageSpecs = coerceMediaSpecs(
    rawArgs.image_specs ?? rawArgs.imageSpecs,
    'image_specs'
  );
  const audioSpecs = coerceMediaSpecs(
    rawArgs.audio_specs ?? rawArgs.audioSpecs,
    'audio_specs'
  );

  const cfg = (deps.getConfig ?? defaultGetConfig)();
  const { executionMode, model } = resolveExecutionTarget(
    executionModeOverride ??
      (typeof rawArgs.execution_mode === 'string' ? rawArgs.execution_mode : undefined),
    typeof rawArgs.model === 'string' ? rawArgs.model : undefined,
    cfg
  );

  const request: LiquidSystemOneRequest = {
    model,
    questions,
    ...(parsedState !== undefined ? { state: parsedState } : {}),
    ...(images ? { images } : {}),
    ...(audio ? { audio } : {}),
  };

  const { payload } = validateAndPrepareDecisionRequest({
    request,
    imageSpecs,
    audioSpecs,
  });

  const estimate = estimateDecisionInput({
    request: payload,
    imageSpecs,
    audioSpecs,
  });

  const questionEntries = Object.values(payload.questions);
  const questionTypes = Array.from(new Set(questionEntries.map((q) => q.type)));

  return {
    cfg,
    executionMode,
    payload,
    imageSpecs,
    audioSpecs,
    estimate,
    questionCount: questionEntries.length,
    questionTypes,
  };
}

function sanitizeCallTagArgs(args: Record<string, unknown>): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (key === 'decision_consent' || key === 'conversation_id' || key === '_consentEstimate') {
      continue;
    }
    if (key === 'images') {
      sanitized[key] = Array.isArray(value)
        ? `[${value.length} image(s) redacted]`
        : '[images redacted]';
      continue;
    }
    if (key === 'audio') {
      sanitized[key] = Array.isArray(value)
        ? `[${value.length} audio clip(s) redacted]`
        : '[audio redacted]';
      continue;
    }
    if (key === 'state') {
      if (typeof value === 'string') {
        sanitized[key] =
          value.length > MAX_TAG_STATE_CHARS
            ? `${value.slice(0, MAX_TAG_STATE_CHARS)}...[truncated]`
            : value;
      } else if (Array.isArray(value)) {
        sanitized[key] = value.map((part) => {
          if (part && typeof part === 'object' && !Array.isArray(part)) {
            const p = part as Record<string, unknown>;
            if (p.type === 'image_url' && p.image_url && typeof p.image_url === 'object') {
              const imgObj = p.image_url as Record<string, unknown>;
              const url = typeof imgObj.url === 'string' ? imgObj.url : '';
              return {
                ...p,
                image_url: {
                  url:
                    url.startsWith('data:') || url.length > 256
                      ? '[image_url redacted]'
                      : url,
                },
              };
            }
            if (p.type === 'input_audio') {
              return { ...p, input_audio: '[audio redacted]' };
            }
            if (p.type === 'text' && typeof p.text === 'string' && p.text.length > MAX_TAG_STATE_CHARS) {
              return { ...p, text: `${p.text.slice(0, MAX_TAG_STATE_CHARS)}...[truncated]` };
            }
          }
          return part;
        });
      } else {
        sanitized[key] = value;
      }
      continue;
    }
    sanitized[key] = value;
  }
  return sanitized;
}

export function formatLiquidDecisionCallTag(
  args: Record<string, unknown>,
  outputJson: string
): string {
  let inputJson = '{}';
  try {
    inputJson = JSON.stringify(sanitizeCallTagArgs(args));
  } catch {
    inputJson = '{}';
  }
  const escapedInput = inputJson
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e');
  const safeOutputJson = outputJson.replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
  return `<call:liquid_decision input="${escapedInput}">${safeOutputJson}</call:liquid_decision>`;
}

export function parseLiquidDecisionEnvelope(
  raw: string
): LiquidDecisionParsedEnvelope | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const tryParse = (candidate: string): LiquidDecisionParsedEnvelope | null => {
    try {
      const parsed = JSON.parse(candidate);
      if (!parsed || typeof parsed !== 'object' || typeof parsed.ok !== 'boolean') {
        return null;
      }
      if (parsed.ok === true) {
        if (
          !parsed.response ||
          typeof parsed.response !== 'object' ||
          !parsed.response.answers ||
          typeof parsed.response.answers !== 'object' ||
          !parsed.estimate ||
          typeof parsed.estimate !== 'object'
        ) {
          return null;
        }
        return parsed as LiquidDecisionToolEnvelope;
      }
      if (typeof parsed.error !== 'string') {
        return null;
      }
      return parsed as LiquidDecisionErrorEnvelope;
    } catch {
      // ignore non-JSON prose
    }
    return null;
  };

  const direct = tryParse(trimmed);
  if (direct) return direct;

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return tryParse(trimmed.slice(firstBrace, lastBrace + 1));
  }
  return null;
}

function extractSourceText(state: LiquidSystemOneRequest['state']): string | undefined {
  if (typeof state === 'string') return state;
  if (Array.isArray(state)) {
    const texts = state
      .filter((p): p is { type: 'text'; text: string } => p?.type === 'text' && typeof p.text === 'string')
      .map((p) => p.text);
    return texts.length > 0 ? texts.join('\n') : undefined;
  }
  return undefined;
}

function extractSourceImages(request: LiquidSystemOneRequest): string[] | undefined {
  const uris: string[] = [];
  if (Array.isArray(request.images)) {
    for (const item of request.images) {
      if (typeof item === 'string') {
        uris.push(item);
      } else if (item && typeof item === 'object' && item.base64 && item.content_type) {
        uris.push(`data:${item.content_type};base64,${item.base64}`);
      }
    }
  }
  if (Array.isArray(request.state)) {
    for (const part of request.state) {
      if (part?.type === 'image_url' && typeof part.image_url?.url === 'string') {
        uris.push(part.image_url.url);
      }
    }
  }
  return uris.length > 0 ? uris : undefined;
}

export async function executeLiquidDecisionTool(
  rawArgs: Record<string, unknown>,
  deps: LiquidDecisionToolDeps = {}
): Promise<LiquidDecisionExecutionResult> {
  let execId: string | null = null;
  const execController = new AbortController();
  const onParentAbort = () => execController.abort();
  if (deps.signal) {
    if (deps.signal.aborted) {
      execController.abort();
    } else {
      deps.signal.addEventListener('abort', onParentAbort, { once: true });
    }
  }
  try {
    const {
      cfg,
      executionMode,
      payload,
      imageSpecs,
      audioSpecs,
      estimate,
      questionCount,
      questionTypes,
    } = prepareAndEstimateDecisionArgs(rawArgs, deps);

    execId = useDecisionResultsStore.getState().startExecution({
      mode: executionMode,
      model: payload.model,
      questionCount: questionEntries.length,
      questionTypes,
      estimate,
      onCancel: () => {
        execController.abort();
        deps.onCancel?.();
      },
    });

    const consent = await ensureDecisionConsent(
      {
        executionMode,
        model: payload.model,
        estimate,
        questionCount,
        questionTypes,
      },
      deps.consentHandler,
      execController.signal
    );

    if (!consent.approved || execController.signal.aborted) {
      const reason = consent.reason || 'Decision execution cancelled by user.';
      useDecisionResultsStore.getState().failExecution(execId, 'cancelled', reason);
      const envelope: LiquidDecisionErrorEnvelope = {
        ok: false,
        blockedByConsent: true,
        error: reason,
        errorType: 'consent_denied',
      };
      return {
        success: false,
        blockedByConsent: true,
        output: JSON.stringify(envelope),
        envelope,
      };
    }

    const response =
      executionMode === 'local'
        ? await (deps.runLocal ?? runLocalDecision)(payload, payload.model, {
            signal: execController.signal,
          })
        : await (deps.runCloud ?? runCloudLiquidDecision)({
            apiKey: cfg.liquidApiKey,
            baseUrl: cfg.liquidDecisionsBaseUrl || undefined,
            request: payload,
            imageSpecs,
            audioSpecs,
            signal: execController.signal,
          });

    if (execController.signal.aborted) {
      const reason = 'Decision execution cancelled.';
      useDecisionResultsStore.getState().failExecution(execId, 'cancelled', reason);
      const envelope: LiquidDecisionErrorEnvelope = {
        ok: false,
        blockedByConsent: true,
        error: reason,
        errorType: 'AbortError',
      };
      return {
        success: false,
        blockedByConsent: true,
        output: JSON.stringify(envelope),
        envelope,
      };
    }

    const envelope: LiquidDecisionToolEnvelope = {
      ok: true,
      executionId: execId,
      mode: executionMode,
      model: response.model || payload.model,
      estimate,
      questions: payload.questions,
      stateSummary: summarizeState(payload.state),
      response,
      executedAt: new Date().toISOString(),
    };

    useDecisionResultsStore.getState().completeExecution(execId, envelope, {
      sourceText: extractSourceText(payload.state),
      sourceImages: extractSourceImages(payload),
    });

    return {
      success: true,
      output: JSON.stringify(envelope),
      envelope,
    };
  } catch (err: any) {
    const errMessage = err?.message || String(err);
    const wasAborted = Boolean(execController.signal.aborted || err?.name === 'AbortError');
    if (execId) {
      useDecisionResultsStore
        .getState()
        .failExecution(execId, wasAborted ? 'cancelled' : 'error', errMessage);
    }
    const envelope: LiquidDecisionErrorEnvelope = {
      ok: false,
      ...(wasAborted ? { blockedByConsent: true } : {}),
      error: errMessage,
      errorType: err?.name || 'LiquidDecisionError',
    };
    return {
      success: false,
      ...(wasAborted ? { blockedByConsent: true } : {}),
      output: JSON.stringify(envelope),
      envelope,
    };
  } finally {
    deps.signal?.removeEventListener('abort', onParentAbort);
  }
}
