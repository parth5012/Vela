import {
  LiquidDecisionCostEstimate,
  LiquidDecisionModelInfo,
  LiquidDecisionResponse,
  LiquidMediaInput,
  LiquidMediaSpec,
  LiquidQuestion,
  LiquidSystemOneRequest,
} from '../../types/liquidDecisions';
import { classifyCloudError, CloudProviderError } from './errors';
import {
  LIQUID_DECISIONS_BASE_URL,
  parseLiquidDecisionsBaseUrl,
} from './liquidDecisionsUrl';

export { LIQUID_DECISIONS_BASE_URL };
export const LIQUID_DECISION_DOCS_URL = 'https://docs.liquid.ai/api/guides/decisions';
export const LIQUID_DECISION_MODELS = ['d1.2', 'd1.2-ultra'] as const;

export const MAX_QUESTIONS_PER_REQUEST = 128;
export const MAX_IMAGES_PER_REQUEST = 8;
export const MAX_IMAGE_PATCHES = 10_000;
export const MAX_IMAGE_ASPECT_RATIO = 100;
export const MAX_AUDIO_CLIPS_PER_REQUEST = 8;
export const MAX_AUDIO_SECONDS_TOTAL = 300;
export const MAX_REQUEST_BODY_BYTES = 4_500_000;
export const MAX_QUESTION_TEXT_BYTES = 250_000;

export const LARGE_INPUT_WARNING_TOKENS = 16_000;
export const LARGE_INPUT_WARNING_BODY_BYTES = 2_000_000;
export const LARGE_INPUT_WARNING_IMAGES = 4;
export const LARGE_INPUT_WARNING_AUDIO_SECONDS = 120;

const SUPPORTED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const SUPPORTED_AUDIO_MIMES = new Set(['audio/wav', 'audio/mpeg', 'audio/flac', 'audio/ogg']);

const MODEL_INPUT_PRICE_PER_MILLION: Record<string, number> = {
  'd1.2': 0.02,
  'd1.2-ultra': 0.042,
};

export class LiquidDecisionLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LiquidDecisionLimitError';
  }
}

function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).length;
  }
  // Fallback UTF-8 byte length calculation
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}

/**
 * Derive the Liquid Decisions base URL (`https://api.liquid.ai/decisions`)
 * without colliding with the OpenAI-compatible chat `/v1` base URL.
 */
export function resolveLiquidDecisionsBaseUrl(configuredBaseUrl?: string): string {
  const parsed = parseLiquidDecisionsBaseUrl(configuredBaseUrl);
  if (!parsed.ok) {
    throw new CloudProviderError('validation', parsed.error, 'liquid');
  }
  return parsed.url;
}

export function isLiquidDecisionModel(modelId: string): boolean {
  return (LIQUID_DECISION_MODELS as readonly string[]).includes(modelId.trim());
}

function normalizeMime(rawMime: string, kind: 'image' | 'audio'): string {
  let mime = rawMime.trim().toLowerCase().split(';', 1)[0];
  if (kind === 'image') {
    if (mime === 'image/jpg') mime = 'image/jpeg';
    if (!SUPPORTED_IMAGE_MIMES.has(mime)) {
      throw new LiquidDecisionLimitError(
        `Unsupported image MIME type "${rawMime}". Supported: image/jpeg, image/png, image/webp.`
      );
    }
    return mime;
  }

  if (mime === 'audio/mp3') mime = 'audio/mpeg';
  if (!SUPPORTED_AUDIO_MIMES.has(mime)) {
    throw new LiquidDecisionLimitError(
      `Unsupported audio MIME type "${rawMime}". Supported: audio/wav, audio/mpeg, audio/flac, audio/ogg.`
    );
  }
  return mime;
}

function isValidBase64Payload(payload: string): boolean {
  const compact = payload.replace(/\s+/g, '');
  if (!compact || compact.length % 4 !== 0) {
    return false;
  }
  return /^[A-Za-z0-9+/]+={0,2}$/.test(compact);
}

function validateMediaItem(item: LiquidMediaInput, kind: 'image' | 'audio'): LiquidMediaInput {
  if (typeof item === 'string') {
    const trimmed = item.trim();
    if (!trimmed) {
      throw new LiquidDecisionLimitError(`Empty ${kind} input.`);
    }
    if (/^https?:\/\//i.test(trimmed)) {
      throw new LiquidDecisionLimitError(
        `Remote URLs are not supported for ${kind} inputs; encode as a base64 data URI.`
      );
    }
    if (!trimmed.startsWith('data:')) {
      throw new LiquidDecisionLimitError(
        `${kind} string input must be a "data:<mime>;base64,..." URI.`
      );
    }
    const commaIdx = trimmed.indexOf(',');
    if (commaIdx === -1) {
      throw new LiquidDecisionLimitError(`Malformed ${kind} data URI.`);
    }
    const header = trimmed.slice(5, commaIdx);
    const payload = trimmed.slice(commaIdx + 1).replace(/\s+/g, '');
    if (!header.toLowerCase().includes(';base64') || !isValidBase64Payload(payload)) {
      throw new LiquidDecisionLimitError(`Malformed base64 ${kind} data URI.`);
    }
    const mime = normalizeMime(header, kind);
    return `data:${mime};base64,${payload}`;
  }

  if (
    item &&
    typeof item === 'object' &&
    typeof item.content_type === 'string' &&
    typeof item.base64 === 'string' &&
    item.content_type &&
    item.base64
  ) {
    const compact = item.base64.replace(/\s+/g, '');
    if (!isValidBase64Payload(compact)) {
      throw new LiquidDecisionLimitError(`Malformed base64 ${kind} payload.`);
    }
    const mime = normalizeMime(item.content_type, kind);
    return { content_type: mime, base64: compact };
  }

  throw new LiquidDecisionLimitError(`Invalid ${kind} input object.`);
}

const INSTRUCTIONS_REQUIRED_TYPES = new Set([
  'text',
  'number',
  'date',
  'spans',
  'box',
  'boxes',
]);

function validateQuestion(id: string, q: LiquidQuestion): void {
  if (!id.trim()) {
    throw new LiquidDecisionLimitError('Question IDs must be non-empty strings.');
  }
  if (INSTRUCTIONS_REQUIRED_TYPES.has(q.type)) {
    const instr = typeof q.instructions === 'string' ? q.instructions.trim() : '';
    if (!instr) {
      throw new LiquidDecisionLimitError(
        `${q.type} question "${id}" requires non-empty instructions.`
      );
    }
  }
  if (q.type === 'choice') {
    const count = Object.keys(q.criteria || {}).length;
    if (count < 2 || count > 255) {
      throw new LiquidDecisionLimitError(
        `Choice question "${id}" must define between 2 and 255 options (got ${count}).`
      );
    }
  } else if (q.type === 'score') {
    const count = Array.isArray(q.criteria) ? q.criteria.length : 0;
    if (count < 2 || count > 10) {
      throw new LiquidDecisionLimitError(
        `Score question "${id}" must define between 2 and 10 levels (got ${count}).`
      );
    }
  } else if (q.type === 'number') {
    if (q.step !== undefined && !q.range) {
      throw new LiquidDecisionLimitError(
        `Number question "${id}" cannot specify step without range.`
      );
    }
    if (q.range) {
      const [low, high] = q.range;
      if (!Number.isFinite(low) || !Number.isFinite(high) || low >= high) {
        throw new LiquidDecisionLimitError(
          `Number question "${id}" range [low, high] must satisfy low < high.`
        );
      }
      if (q.step !== undefined && (!Number.isFinite(q.step) || q.step <= 0)) {
        throw new LiquidDecisionLimitError(`Number question "${id}" step must be positive.`);
      }
    }
  } else if ((q.type === 'spans' || q.type === 'boxes') && q.max !== undefined) {
    if (!Number.isInteger(q.max) || q.max < 1 || q.max > 64) {
      throw new LiquidDecisionLimitError(
        `${q.type} question "${id}" max must be an integer between 1 and 64.`
      );
    }
  }

  const qBytes = utf8ByteLength(JSON.stringify(q));
  if (qBytes > MAX_QUESTION_TEXT_BYTES) {
    throw new LiquidDecisionLimitError(
      `Question "${id}" exceeds ${MAX_QUESTION_TEXT_BYTES} byte limit (${qBytes} bytes).`
    );
  }
}

export interface ValidateDecisionOptions {
  request: LiquidSystemOneRequest;
  imageSpecs?: LiquidMediaSpec[];
  audioSpecs?: LiquidMediaSpec[];
}

/**
 * Validate hard API limits before sending a request and return serialized byte size.
 */
export function validateAndPrepareDecisionRequest(options: ValidateDecisionOptions): {
  payload: LiquidSystemOneRequest;
  payloadBytes: number;
} {
  const { request, imageSpecs, audioSpecs } = options;
  if (!request.model?.trim()) {
    throw new LiquidDecisionLimitError('Decision model ID is required.');
  }

  const entries = Object.entries(request.questions || {});
  if (entries.length < 1 || entries.length > MAX_QUESTIONS_PER_REQUEST) {
    throw new LiquidDecisionLimitError(
      `Requests must include 1..${MAX_QUESTIONS_PER_REQUEST} questions (got ${entries.length}).`
    );
  }

  let requiresSingleImage = false;
  for (const [qId, q] of entries) {
    validateQuestion(qId, q);
    if (q.type === 'box' || q.type === 'boxes') {
      requiresSingleImage = true;
    }
  }

  const normalizedImages = (request.images || []).map((img) => validateMediaItem(img, 'image'));
  const normalizedAudio = (request.audio || []).map((clip) => validateMediaItem(clip, 'audio'));

  let stateImageCount = 0;
  let normalizedState = request.state;
  if (Array.isArray(request.state)) {
    normalizedState = request.state.map((part) => {
      if (part && part.type === 'image_url') {
        stateImageCount += 1;
        const validated = validateMediaItem(part.image_url?.url || '', 'image') as string;
        return { ...part, image_url: { url: validated } };
      }
      return part;
    });
    if (stateImageCount > 0 && normalizedImages.length > 0) {
      throw new LiquidDecisionLimitError(
        'Cannot combine top-level "images" with image_url parts inside "state".'
      );
    }
  } else if (typeof request.state === 'string') {
    const stateBytes = utf8ByteLength(request.state);
    if (stateBytes > MAX_QUESTION_TEXT_BYTES) {
      throw new LiquidDecisionLimitError(
        `Text state (${stateBytes} bytes) exceeds ${MAX_QUESTION_TEXT_BYTES} byte limit.`
      );
    }
  }

  const totalImages = normalizedImages.length + stateImageCount;
  if (totalImages > MAX_IMAGES_PER_REQUEST) {
    throw new LiquidDecisionLimitError(
      `Too many images (${totalImages}); maximum is ${MAX_IMAGES_PER_REQUEST} per request.`
    );
  }
  if (requiresSingleImage && stateImageCount > 0) {
    throw new LiquidDecisionLimitError(
      "box/boxes questions require exactly 1 image in top-level 'images' (nested state image_url parts are not supported)."
    );
  }
  if (requiresSingleImage && normalizedImages.length !== 1) {
    throw new LiquidDecisionLimitError(
      `box/boxes questions require exactly 1 image (got ${normalizedImages.length}).`
    );
  }

  if (imageSpecs && imageSpecs.length > 0) {
    let totalPatches = 0;
    for (let i = 0; i < imageSpecs.length; i++) {
      const spec = imageSpecs[i];
      if (spec.width !== undefined && spec.height !== undefined) {
        if (spec.width <= 0 || spec.height <= 0) {
          throw new LiquidDecisionLimitError(`Image ${i} dimensions must be positive.`);
        }
        const ratio = Math.max(spec.width, spec.height) / Math.min(spec.width, spec.height);
        if (ratio > MAX_IMAGE_ASPECT_RATIO) {
          throw new LiquidDecisionLimitError(
            `Image ${i} aspect ratio ${ratio.toFixed(1)}:1 exceeds ${MAX_IMAGE_ASPECT_RATIO}:1.`
          );
        }
        totalPatches += Math.ceil(spec.width / 32) * Math.ceil(spec.height / 32);
      }
    }
    if (totalPatches > MAX_IMAGE_PATCHES) {
      throw new LiquidDecisionLimitError(
        `Total image patches (${totalPatches}) exceed ${MAX_IMAGE_PATCHES} limit.`
      );
    }
  }

  if (normalizedAudio.length > MAX_AUDIO_CLIPS_PER_REQUEST) {
    throw new LiquidDecisionLimitError(
      `Too many audio clips (${normalizedAudio.length}); maximum is ${MAX_AUDIO_CLIPS_PER_REQUEST}.`
    );
  }
  if (audioSpecs && audioSpecs.length > 0) {
    const totalSeconds = audioSpecs.reduce((acc, s) => acc + (s.durationSeconds || 0), 0);
    if (totalSeconds > MAX_AUDIO_SECONDS_TOTAL) {
      throw new LiquidDecisionLimitError(
        `Total audio duration (${totalSeconds.toFixed(1)}s) exceeds ${MAX_AUDIO_SECONDS_TOTAL}s limit.`
      );
    }
  }

  const payload: LiquidSystemOneRequest = {
    model: request.model.trim(),
    questions: request.questions,
  };
  if (normalizedState !== undefined && normalizedState !== null) {
    payload.state = normalizedState;
  }
  if (normalizedImages.length > 0) {
    payload.images = normalizedImages;
  }
  if (normalizedAudio.length > 0) {
    payload.audio = normalizedAudio;
  }

  const payloadBytes = utf8ByteLength(JSON.stringify(payload));
  if (payloadBytes > MAX_REQUEST_BODY_BYTES) {
    throw new LiquidDecisionLimitError(
      `Request body (${payloadBytes} bytes) exceeds 4.5 MB (${MAX_REQUEST_BODY_BYTES} bytes) limit.`
    );
  }

  return { payload, payloadBytes };
}

export function estimateDecisionInput(options: ValidateDecisionOptions): LiquidDecisionCostEstimate {
  const { payload, payloadBytes } = validateAndPrepareDecisionRequest(options);
  let stateImageCount = 0;
  let stateForTextEstimate = payload.state ?? null;
  if (Array.isArray(payload.state)) {
    stateForTextEstimate = payload.state.filter((part) => {
      if (part && part.type === 'image_url') {
        stateImageCount += 1;
        return false;
      }
      return true;
    });
  }

  const textSample = JSON.stringify({
    state: stateForTextEstimate,
    questions: payload.questions,
  });
  const estimatedTextTokens = Math.ceil(utf8ByteLength(textSample) / 4);

  const totalImages = (payload.images?.length ?? 0) + stateImageCount;
  let estimatedImageTokens = 0;
  for (let i = 0; i < totalImages; i++) {
    const spec = options.imageSpecs?.[i];
    if (spec?.width && spec?.height) {
      const patches = Math.ceil(spec.width / 32) * Math.ceil(spec.height / 32);
      estimatedImageTokens += Math.ceil(patches * 1.5);
    } else {
      estimatedImageTokens += 1500;
    }
  }

  const audio = payload.audio || [];
  let estimatedAudioTokens = 0;
  let totalAudioSeconds = 0;
  for (let i = 0; i < audio.length; i++) {
    const spec = options.audioSpecs?.[i];
    if (spec?.durationSeconds !== undefined) {
      totalAudioSeconds += spec.durationSeconds;
      estimatedAudioTokens += Math.ceil(spec.durationSeconds * 10);
    } else {
      estimatedAudioTokens += 300;
    }
  }

  const estimatedTotalTokens = estimatedTextTokens + estimatedImageTokens + estimatedAudioTokens;
  const pricePerMillion =
    MODEL_INPUT_PRICE_PER_MILLION[payload.model] ?? MODEL_INPUT_PRICE_PER_MILLION['d1.2'];
  const estimatedCostUsd = (estimatedTotalTokens / 1_000_000) * pricePerMillion;

  const warnings: string[] = [];
  if (estimatedTotalTokens >= LARGE_INPUT_WARNING_TOKENS) {
    warnings.push(`Large input (~${estimatedTotalTokens.toLocaleString()} estimated tokens)`);
  }
  if (payloadBytes >= LARGE_INPUT_WARNING_BODY_BYTES) {
    warnings.push(`Large payload (${(payloadBytes / 1_000_000).toFixed(2)} MB)`);
  }
  if (totalImages >= LARGE_INPUT_WARNING_IMAGES) {
    warnings.push(`Multiple images (${totalImages})`);
  }
  if (totalAudioSeconds >= LARGE_INPUT_WARNING_AUDIO_SECONDS) {
    warnings.push(`Long audio (${Math.round(totalAudioSeconds)}s)`);
  }

  return {
    model: payload.model,
    estimatedTextTokens,
    estimatedImageTokens,
    estimatedAudioTokens,
    estimatedTotalTokens,
    estimatedCostUsd,
    payloadBytes,
    isLargeInput: warnings.length > 0,
    warnings,
  };
}

export interface RunCloudDecisionOptions {
  apiKey: string;
  request: LiquidSystemOneRequest;
  baseUrl?: string;
  imageSpecs?: LiquidMediaSpec[];
  audioSpecs?: LiquidMediaSpec[];
  timeoutMs?: number;
  signal?: AbortSignal;
}

function classifySanitizedError(
  err: unknown,
  cleanKey: string,
  fallbackMessage?: string
): CloudProviderError {
  const base = classifyCloudError(
    fallbackMessage ? { message: fallbackMessage, status: (err as any)?.status } : err,
    'liquid'
  );
  const redacted = cleanKey ? base.message.split(cleanKey).join('[REDACTED]') : base.message;
  return new CloudProviderError(base.kind, redacted, 'liquid');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isFiniteNumberRecord(value: unknown): value is Record<string, number> {
  if (!isPlainObject(value)) return false;
  return Object.values(value).every((v) => typeof v === 'number' && Number.isFinite(v));
}

function isValidBoundingBoxShape(value: unknown): boolean {
  if (!isPlainObject(value)) return false;
  return (
    typeof value.top === 'number' &&
    Number.isFinite(value.top) &&
    typeof value.bottom === 'number' &&
    Number.isFinite(value.bottom) &&
    typeof value.left === 'number' &&
    Number.isFinite(value.left) &&
    typeof value.right === 'number' &&
    Number.isFinite(value.right)
  );
}

function isValidSpanTuple(value: unknown): value is [number, number] {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === 'number' &&
    Number.isFinite(value[0]) &&
    typeof value[1] === 'number' &&
    Number.isFinite(value[1])
  );
}

function isFiniteNumberArray(value: unknown): boolean {
  return Array.isArray(value) && value.every((n) => typeof n === 'number' && Number.isFinite(n));
}

function validateDecisionAnswers(rawAnswers: unknown): LiquidDecisionResponse['answers'] {
  if (!isPlainObject(rawAnswers)) {
    throw new CloudProviderError(
      'unknown',
      'Malformed response from Liquid Decisions API: missing answers.',
      'liquid'
    );
  }
  for (const [qId, entry] of Object.entries(rawAnswers)) {
    if (!isPlainObject(entry) || typeof entry.type !== 'string' || !entry.type.trim()) {
      throw new CloudProviderError(
        'unknown',
        `Malformed response from Liquid Decisions API: invalid answer for "${qId}".`,
        'liquid'
      );
    }
    switch (entry.type) {
      case 'noul':
        if (typeof entry.noul !== 'number' || !Number.isFinite(entry.noul)) {
          throw new CloudProviderError('unknown', `Malformed noul answer for "${qId}".`, 'liquid');
        }
        break;
      case 'choice':
        if (!isFiniteNumberRecord(entry.probabilities)) {
          throw new CloudProviderError(
            'unknown',
            `Malformed choice probabilities for "${qId}".`,
            'liquid'
          );
        }
        if (entry.choice !== undefined && typeof entry.choice !== 'string') {
          throw new CloudProviderError('unknown', `Malformed choice value for "${qId}".`, 'liquid');
        }
        if (
          entry.choices !== undefined &&
          (!Array.isArray(entry.choices) || !entry.choices.every((c) => typeof c === 'string'))
        ) {
          throw new CloudProviderError(
            'unknown',
            `Malformed choice selections for "${qId}".`,
            'liquid'
          );
        }
        if (entry.confidence !== undefined && (typeof entry.confidence !== 'number' || !Number.isFinite(entry.confidence))) {
          throw new CloudProviderError('unknown', `Malformed choice confidence for "${qId}".`, 'liquid');
        }
        break;
      case 'score':
        if (
          typeof entry.score !== 'number' ||
          !Number.isFinite(entry.score) ||
          typeof entry.confidence !== 'number' ||
          !Number.isFinite(entry.confidence) ||
          !isFiniteNumberRecord(entry.probabilities)
        ) {
          throw new CloudProviderError('unknown', `Malformed score answer for "${qId}".`, 'liquid');
        }
        break;
      case 'text':
        if (
          !('text' in entry) ||
          (entry.text !== null && typeof entry.text !== 'string') ||
          !('span' in entry) ||
          (entry.span !== null && !isValidSpanTuple(entry.span)) ||
          typeof entry.found !== 'number' ||
          !Number.isFinite(entry.found)
        ) {
          throw new CloudProviderError('unknown', `Malformed text answer for "${qId}".`, 'liquid');
        }
        break;
      case 'number':
        if (
          !('number' in entry) ||
          (entry.number !== null && (typeof entry.number !== 'number' || !Number.isFinite(entry.number))) ||
          (entry.found !== undefined && (typeof entry.found !== 'number' || !Number.isFinite(entry.found))) ||
          (entry.span !== undefined && entry.span !== null && !isValidSpanTuple(entry.span))
        ) {
          throw new CloudProviderError('unknown', `Malformed number answer for "${qId}".`, 'liquid');
        }
        break;
      case 'date':
        if (
          !('date' in entry) ||
          (entry.date !== null && typeof entry.date !== 'string') ||
          !('text' in entry) ||
          (entry.text !== null && typeof entry.text !== 'string') ||
          !('span' in entry) ||
          (entry.span !== null && !isValidSpanTuple(entry.span)) ||
          typeof entry.found !== 'number' ||
          !Number.isFinite(entry.found)
        ) {
          throw new CloudProviderError('unknown', `Malformed date answer for "${qId}".`, 'liquid');
        }
        break;
      case 'spans':
        if (
          !Array.isArray(entry.spans) ||
          typeof entry.count !== 'number' ||
          !Number.isFinite(entry.count) ||
          typeof entry.at_least !== 'boolean' ||
          !isFiniteNumberArray(entry.presence)
        ) {
          throw new CloudProviderError('unknown', `Malformed spans answer for "${qId}".`, 'liquid');
        }
        for (const sp of entry.spans) {
          if (
            !isPlainObject(sp) ||
            typeof sp.text !== 'string' ||
            typeof sp.found !== 'number' ||
            !Number.isFinite(sp.found) ||
            !('span' in sp) ||
            (sp.span !== null && !isValidSpanTuple(sp.span))
          ) {
            throw new CloudProviderError('unknown', `Malformed span item for "${qId}".`, 'liquid');
          }
        }
        break;
      case 'box':
        if (
          !('box' in entry) ||
          (entry.box !== null && !isValidBoundingBoxShape(entry.box)) ||
          typeof entry.found !== 'number' ||
          !Number.isFinite(entry.found) ||
          typeof entry.confidence !== 'number' ||
          !Number.isFinite(entry.confidence)
        ) {
          throw new CloudProviderError(
            'unknown',
            `Malformed bounding box for "${qId}".`,
            'liquid'
          );
        }
        break;
      case 'boxes':
        if (
          !Array.isArray(entry.boxes) ||
          typeof entry.count !== 'number' ||
          !Number.isFinite(entry.count) ||
          typeof entry.at_least !== 'boolean' ||
          !isFiniteNumberArray(entry.presence)
        ) {
          throw new CloudProviderError('unknown', `Malformed boxes answer for "${qId}".`, 'liquid');
        }
        for (const item of entry.boxes) {
          if (
            !isPlainObject(item) ||
            !isValidBoundingBoxShape(item.box) ||
            typeof item.found !== 'number' ||
            !Number.isFinite(item.found) ||
            typeof item.confidence !== 'number' ||
            !Number.isFinite(item.confidence)
          ) {
            throw new CloudProviderError('unknown', `Malformed box item for "${qId}".`, 'liquid');
          }
        }
        break;
      default:
        throw new CloudProviderError(
          'unknown',
          `Unsupported answer type "${entry.type}" for "${qId}".`,
          'liquid'
        );
    }
  }
  return rawAnswers as LiquidDecisionResponse['answers'];
}

export async function runCloudLiquidDecision(
  options: RunCloudDecisionOptions
): Promise<LiquidDecisionResponse> {
  const cleanKey = (options.apiKey || '').trim().replace(/^bearer\s+/i, '').trim();
  if (!cleanKey) {
    throw new CloudProviderError('auth', 'Liquid AI API key is required.', 'liquid');
  }

  if (options.signal?.aborted) {
    throw new CloudProviderError('network', 'Decision request cancelled.', 'liquid');
  }

  const { payload } = validateAndPrepareDecisionRequest({
    request: options.request,
    imageSpecs: options.imageSpecs,
    audioSpecs: options.audioSpecs,
  });

  const decisionsBaseUrl = resolveLiquidDecisionsBaseUrl(options.baseUrl);
  const endpoint = `${decisionsBaseUrl}/v1/systemone`;

  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? 30_000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onExternalAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onExternalAbort, { once: true });

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cleanKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    if (!res.ok) {
      let detail = `Liquid Decisions API returned HTTP ${res.status}`;
      try {
        const errJson: any = await res.json();
        const errObj = errJson?.error;
        if (errObj?.message) {
          detail = errObj.param ? `${errObj.message} (param: ${errObj.param})` : errObj.message;
        } else if (errJson?.detail) {
          detail = String(errJson.detail);
        }
      } catch {
        // ignore unparseable error body
      }
      throw classifySanitizedError({ status: res.status }, cleanKey, detail);
    }

    const json: any = await res.json();
    const answers = validateDecisionAnswers(json?.answers);

    return {
      model: String(json.model || payload.model),
      answers,
      usage: {
        input_tokens: Number(json.usage?.input_tokens ?? 0),
        output_tokens: Number(json.usage?.output_tokens ?? 0),
        cost: json.usage?.cost ?? null,
      },
    };
  } catch (err: unknown) {
    if (err instanceof CloudProviderError || err instanceof LiquidDecisionLimitError) {
      throw err;
    }
    if ((err as { name?: string })?.name === 'AbortError') {
      throw new CloudProviderError(
        'network',
        options.signal?.aborted ? 'Decision request cancelled.' : 'Liquid Decisions API timed out.',
        'liquid'
      );
    }
    throw classifySanitizedError(err, cleanKey);
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onExternalAbort);
  }
}

export async function fetchLiquidDecisionModels(
  apiKey: string,
  baseUrl?: string
): Promise<LiquidDecisionModelInfo[]> {
  const cleanKey = (apiKey || '').trim().replace(/^bearer\s+/i, '').trim();
  const fallback: LiquidDecisionModelInfo[] = LIQUID_DECISION_MODELS.map((name) => ({
    name,
    description:
      name === 'd1.2-ultra'
        ? 'Highest-accuracy Liquid decision model ($0.042 / 1M input tokens)'
        : 'Fast Liquid decision model ($0.02 / 1M input tokens)',
    input_modalities: ['text', 'image', 'audio'],
  }));

  if (!cleanKey) return fallback;

  const endpoint = `${resolveLiquidDecisionsBaseUrl(baseUrl)}/v1/models`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);

  try {
    const res = await fetch(endpoint, {
      headers: { Authorization: `Bearer ${cleanKey}` },
      signal: controller.signal,
    });
    if (!res.ok) return fallback;
    const json: any = await res.json();
    const list = Array.isArray(json?.models) ? json.models : [];
    const parsed = list
      .filter((m: any) => m && typeof m.name === 'string' && m.name.trim())
      .map((m: any) => ({
        name: String(m.name),
        description: typeof m.description === 'string' ? m.description : '',
        release_date: typeof m.release_date === 'string' ? m.release_date : undefined,
        input_modalities: Array.isArray(m.input_modalities) ? m.input_modalities : [],
      }));
    return parsed.length > 0 ? parsed : fallback;
  } catch {
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}

export async function testLiquidDecisionConnection(
  apiKey: string,
  model = 'd1.2',
  baseUrl?: string
): Promise<{ ok: boolean; message: string }> {
  const cleanKey = (apiKey || '').trim().replace(/^bearer\s+/i, '').trim();
  if (!cleanKey) {
    return { ok: false, message: 'API key is required.' };
  }

  let endpoint: string;
  try {
    endpoint = `${resolveLiquidDecisionsBaseUrl(baseUrl)}/v1/models`;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Decisions Base URL is not a valid URL.';
    return { ok: false, message };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);

  try {
    const res = await fetch(endpoint, {
      headers: { Authorization: `Bearer ${cleanKey}` },
      signal: controller.signal,
    });
    if (!res.ok) {
      const classified = classifySanitizedError({ status: res.status }, cleanKey, `Liquid Decisions API returned HTTP ${res.status}`);
      return { ok: false, message: classified.message };
    }
    const json: any = await res.json();
    const models = Array.isArray(json?.models)
      ? json.models.map((m: any) => m?.name).filter(Boolean)
      : [];
    if (models.length > 0 && model && !models.includes(model)) {
      return {
        ok: true,
        message: `Decisions API connected (models: ${models.join(', ')}).`,
      };
    }
    return { ok: true, message: `Decisions API connected (${model || 'd1.2'}).` };
  } catch (err: unknown) {
    const classified = classifySanitizedError(err, cleanKey);
    return { ok: false, message: classified.message };
  } finally {
    clearTimeout(timer);
  }
}
