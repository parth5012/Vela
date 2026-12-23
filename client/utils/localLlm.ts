import { NativeModules, NativeEventEmitter } from 'react-native';
import { initLlama, LlamaContext } from 'llama.rn';
import { useConfigStore } from '../store/useConfigStore';
import type { LiquidDecisionResponse, LiquidSystemOneRequest } from '../types/liquidDecisions';
import AsyncStorage from '@react-native-async-storage/async-storage';
import NeedleModule from '../modules/needle';
import {
  NEEDLE_DEVICE_TOOLS_JSON,
  buildNeedleAutomationPrompt,
} from './needleDeviceTools';
import type { NeedleStreamEvent } from '../modules/needle';
import {
  beginGpuInitSession,
  completeGpuInitSession,
  detectCrashedGpuInit,
  isGpuCrashFlagSet,
  getGpuCrashFlagDetails,
  clearGpuCrashFlag,
  markGpuCrashFlagConsumed,
  isGpuBackend,
} from './liteRtCrashFlag';
import {
  detectGpuVendor,
  getGpuBackendPreference,
  type GpuVendor,
} from './ramDetection';
import { counter, record } from './metrics';
import { METRIC_NAMES } from './metricsCatalog';
import { nowMs } from './monotonicClock';
import type { ChatEngine, TurnCapture } from './chatTurnMetrics';

type ExtendedTurnCapture = TurnCapture & {
  setEngine?: (engine: ChatEngine) => void;
  addTokens?: (promptDelta: number | null, completionDelta: number | null) => void;
  markModelLoaded: (ms: number, opts?: { emitCatalogMetric?: boolean }) => void;
  markError?: (cls: string) => void;
};

/** Event name emitted by GemmaReactNativeModule for streamed generation. */
const GEMMA_STREAM_EVENT = 'GemmaLlmStream';

/** Upper bound on a single generation before we give up and fall back. */
const NATIVE_STREAM_TIMEOUT_MS = 120000;

interface TokenStreamState {
  finished: boolean;
  failure: Error | null;
}

/**
 * Shared queue-drain loop for the Needle / llama.cpp / MediaPipe streamers.
 * Yields queued tokens, surfaces async failures, stops on done, and enforces
 * the generation deadline. `waitOnce` resolves on the next native event (or a
 * short poll fallback) — supplied by the caller so engine wiring stays local.
 */
async function* drainTokenStream(
  queue: string[],
  state: TokenStreamState,
  onToken: ((token: string) => void) | undefined,
  deadline: number,
  timeoutMessage: string,
  waitOnce: () => Promise<void>,
  signal?: AbortSignal
): AsyncGenerator<string, void, unknown> {
  while (true) {
    if (signal?.aborted) {
      return;
    }

    while (queue.length > 0) {
      if (signal?.aborted) {
        return;
      }
      const token = queue.shift() as string;
      onToken?.(token);
      yield token;
    }

    if (signal?.aborted) {
      return;
    }
    if (state.failure) throw state.failure;
    if (state.finished) break;

    if (nowMs() > deadline) {
      throw new Error(timeoutMessage);
    }

    await waitOnce();
    if (signal?.aborted) {
      return;
    }
  }
}

type GemmaStreamEvent =
  | { type: 'token'; token?: string }
  | { type: 'done' }
  | { type: 'error'; message?: string };

export let isLocalModelLoaded = false;
let useFallback = false;
export let isLocalLlmDown = false;

/**
 * Active llama.cpp context (for GGUF models). Held at module scope so a
 * streaming generator can reference it without re-initializing, and so
 * `unloadLocalModel` can release it. Null when a `.task` model is loaded.
 */
let llamaContext: LlamaContext | null = null;

/** Name of the model currently loaded into RAM, or null when nothing is loaded. */
let loadedModelName: string | null = null;

/** Format of the loaded model (cact | gguf | task), so custom .cact models route to Needle. */
let loadedModelFormat: 'cact' | 'gguf' | 'task' | null = null;
let lastModelLoadMs: number | null = null;
let pendingTurnModelLoadMs: number | null = null;

export function getLastModelLoadMs(): number | null {
  return lastModelLoadMs;
}

type LoadedStateListener = () => void;
const loadedStateListeners = new Set<LoadedStateListener>();

function notifyLoadedStateChanged() {
  loadedStateListeners.forEach((listener) => listener());
}

/** Whether multimodal projector (mmproj) is initialized on the active llamaContext. */
let isMultimodalInitializedForLoaded = false;

/** Serializes on-device runLocalDecision swaps so concurrent calls never race llamaContext. */
let localDecisionQueue: Promise<void> = Promise.resolve();

/**
 * Name of the model currently loaded in RAM, or null. Lets the UI reflect and
 * control RAM usage (load on demand, unload to free memory).
 */
export function getLoadedModelName(): string | null {
  return loadedModelName;
}

export function getLocalModelMmprojFilename(
  spec?: Pick<LocalModelSpec, 'mmprojUrl'> | null
): string | null {
  if (!spec?.mmprojUrl) return null;
  const last = spec.mmprojUrl.split('/').pop();
  return last ? last.split('?')[0] : null;
}

export function isLocalDecisionRuntimeSupported(): boolean {
  const proto = (LlamaContext as unknown as { prototype?: Record<string, unknown> } | undefined)
    ?.prototype;
  const active = llamaContext as unknown as Record<string, unknown> | null;
  return typeof proto?.decide === 'function' || typeof active?.decide === 'function';
}

/** Subscribes to load/unload changes; returns an unsubscribe function. */
export function subscribeLocalModelLoadedState(listener: LoadedStateListener): () => void {
  loadedStateListeners.add(listener);
  return () => {
    loadedStateListeners.delete(listener);
  };
}

/**
 * Why the engine fell back to mock output, if it did. Surfaced in the UI so a
 * broken model file never masquerades as a working local LLM.
 */
export let localLlmFallbackReason: string | null = null;

export function getLocalLlmFallbackReason(): string | null {
  return useFallback ? localLlmFallbackReason : null;
}

export function isUsingMockFallback(): boolean {
  return useFallback;
}

export type LocalEngineLabel = 'Accelerated (native)' | 'Mock Fallback';

export interface LocalEngineStatus {
  native: boolean;
  label: LocalEngineLabel;
  reason: string | null;
  nativeLibrary: boolean;
}

const MOCK_ENGINE_STUB_REASON =
  'The Needle native library is not packaged in this build (mock fallback stub is active). Use a development build with the Needle engine.';

const MOCK_ENGINE_FALLBACK_REASON = 'Local inference is running on the mock fallback path.';

function hasNativeEngineLibrary(): boolean {
  try {
    return NeedleModule.hasNativeLibrary();
  } catch {
    return false;
  }
}

export function getLocalEngineStatus(): LocalEngineStatus {
  const nativeLibrary = hasNativeEngineLibrary();
  if (!nativeLibrary) {
    return {
      native: false,
      label: 'Mock Fallback',
      reason: MOCK_ENGINE_STUB_REASON,
      nativeLibrary,
    };
  }
  if (useFallback) {
    return {
      native: false,
      label: 'Mock Fallback',
      reason: localLlmFallbackReason || MOCK_ENGINE_FALLBACK_REASON,
      nativeLibrary,
    };
  }
  return { native: true, label: 'Accelerated (native)', reason: null, nativeLibrary };
}

export function setLocalLlmDown(down: boolean) {
  isLocalLlmDown = down;
}

/**
 * Single source of truth for the per-model "is downloaded" AsyncStorage key.
 * Both the chat screen and settings screen must use this so a model downloaded
 * in one place is visible in the other.
 */
export const LOCAL_MODEL_STORAGE_PREFIX = 'local_model_downloaded_';

export function localModelStorageKey(modelName: string): string {
  return `${LOCAL_MODEL_STORAGE_PREFIX}${modelName}`;
}

/**
 * Engine family implied by a stored model path. The loader dispatches on the
 * extension (not on `LocalModelSpec.format`), so a stale path from a previous
 * model list would silently pick the wrong engine — and end up in mock mode.
 */
export function getModelFileFormat(path: string): 'gguf' | 'cact' | 'task' {
  const lower = path.toLowerCase();
  if (lower.endsWith('.gguf')) return 'gguf';
  if (lower.endsWith('.cact')) return 'cact';
  return 'task';
}

/**
 * A "downloaded" record is only usable when the persisted flag is set AND the
 * stored file matches the format the current model list declares. Model lists
 * change across releases (`.task` → GGUF); without this check the picker keeps
 * showing "Downloaded" for a file the packaged engine cannot open.
 */
export function isStoredModelUsable(
  spec: Pick<LocalModelSpec, 'format'>,
  flag: string | null,
  path: string | null
): boolean {
  if (flag !== 'true' || !path) return false;
  return getModelFileFormat(path) === spec.format;
}

export interface LocalModelSpec {
  name: string;
  size: string;
  description: string;
  downloadUrl: string;
  filename: string;
  /** 'task' = MediaPipe LiteRT `.task` bundle, 'gguf' = llama.cpp GGUF via llama.rn */
  format: 'task' | 'gguf' | 'cact';
  /**
   * Model's maximum context window in tokens (upstream config.json).
   * Metadata for the picker; runtime ctx still comes from
   * `useConfigStore.localContextSize`.
   */
  contextSize?: number;
  /** Canonical slug in `parth5012/vela-models` manifest.json */
  modelId?: string;
  /** Verified artifact byte size for pre/post-download integrity verification */
  sizeBytes?: number;
  /** Verified lowercase SHA-256 hex digest */
  sha256?: string;
  /** Upstream HuggingFace fallback URL while self-hosted migration rolls out */
  legacyFallbackUrl?: string;
  /** True when `downloadUrl` points to `parth5012/vela-models` */
  selfHosted?: boolean;
  /** License attribution requirements (e.g. `"Built with Llama"`) */
  attributionRequired?: boolean;
  attributionText?: string;
  /** 'chat' (autoregressive completion) vs 'decision' (zero-token forward pass via decide()) */
  modelRole?: 'chat' | 'decision';
  /** Companion multimodal projector GGUF for vision/audio decisions */
  mmprojUrl?: string;
  mmprojSizeBytes?: number;
  mmprojSha256?: string;
  /** Single-batch prompt evaluation floor required by d1 models (4096 or 8192) */
  recommendedBatchSize?: number;
  supportsVision?: boolean;
  supportsAudio?: boolean;
}

const VELA_MODELS_V1_REVISION = 'c70fae661104bab151c0597919a3466cda01ceb8';

/**
 * Single source of truth for the downloadable local models.
 *
 * Every shipped model is runnable by an engine that is actually packaged:
 *  - `format: 'gguf'` → llama.cpp via the `llama.rn` native module. The APK
 *    packages llama.rn's prebuilt `librnllama*.so` archives (fetched and
 *    SHA-256-verified by `scripts/fetch-llama-jni.js` in `postinstall`); no
 *    source build is required. Sourced from ungated HuggingFace GGUF repos
 *    (verified gated:false).
 *  - `format: 'cact'` → the static Needle engine (generation 3).
 *
 * Models already mirrored in `parth5012/vela-models` (v1.0.0) use pinned
 * self-hosted URLs with `legacyFallbackUrl` backup; remaining models carry
 * verified SHA-256 digests and upgrade automatically when the backend
 * `/api/models/manifest` endpoint serves their self-hosted revision.
 */
export const LOCAL_MODELS: LocalModelSpec[] = [
  {
    name: 'Needle-3 (20-layer)',
    modelId: 'needle3-20layer-cact',
    size: '~0.035 GB',
    sizeBytes: 35335380,
    sha256: 'c9d915eca282ed42d1a09b143b592adb4cc6744ffe2d294adf5cfc5548170c38',
    description:
      'On-device device-automation model (Needle Engine, 8192 context). Non-Needle models call it through the run_device_automation tool.',
    downloadUrl: `https://huggingface.co/parth5012/vela-models/resolve/${VELA_MODELS_V1_REVISION}/models/needle3-20layer-cact/needle3.cact`,
    legacyFallbackUrl: 'https://huggingface.co/Cactus-Compute/needle3/resolve/main/needle3.cact',
    selfHosted: true,
    filename: 'needle3.cact',
    format: 'cact',
    contextSize: 8192,
  },
  {
    name: 'SmolLM 135M',
    modelId: 'smollm-135m-instruct-q4km',
    size: '~0.11 GB',
    sizeBytes: 105453984,
    sha256: '4e5042ffdf8aa6edb75f2b13177c124a01f411bc7289f9aa14be16b47acac5bb',
    description: 'Smallest, for low-end devices, llama.cpp engine',
    downloadUrl: `https://huggingface.co/parth5012/vela-models/resolve/${VELA_MODELS_V1_REVISION}/models/smollm-135m-instruct-q4km/SmolLM-135M-Instruct.Q4_K_M.gguf`,
    legacyFallbackUrl:
      'https://huggingface.co/QuantFactory/SmolLM-135M-Instruct-GGUF/resolve/main/SmolLM-135M-Instruct.Q4_K_M.gguf',
    selfHosted: true,
    filename: 'SmolLM-135M-Instruct.Q4_K_M.gguf',
    format: 'gguf',
  },
  {
    name: 'Qwen2.5 0.5B',
    modelId: 'qwen2-5-0-5b-instruct-q4km',
    size: '~0.49 GB',
    sizeBytes: 491400032,
    sha256: '74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db',
    description: 'Fastest, lowest memory use, llama.cpp engine',
    downloadUrl:
      'https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/main/qwen2.5-0.5b-instruct-q4_k_m.gguf',
    legacyFallbackUrl:
      'https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/main/qwen2.5-0.5b-instruct-q4_k_m.gguf',
    selfHosted: false,
    filename: 'qwen2.5-0.5b-instruct-q4_k_m.gguf',
    format: 'gguf',
  },
  {
    name: 'TinyLlama 1.1B',
    modelId: 'tinyllama-1-1b-chat-q4km',
    size: '~0.67 GB',
    sizeBytes: 668788096,
    sha256: '9fecc3b3cd76bba89d504f29b616eedf7da85b96540e490ca5824d3f7d2776a0',
    description: 'Balanced quality and speed, llama.cpp engine',
    downloadUrl:
      'https://huggingface.co/TheBloke/TinyLlama-1.1B-Chat-v1.0-GGUF/resolve/main/tinyllama-1.1b-chat-v1.0.Q4_K_M.gguf',
    legacyFallbackUrl:
      'https://huggingface.co/TheBloke/TinyLlama-1.1B-Chat-v1.0-GGUF/resolve/main/tinyllama-1.1b-chat-v1.0.Q4_K_M.gguf',
    selfHosted: false,
    filename: 'tinyllama-1.1b-chat-v1.0.Q4_K_M.gguf',
    format: 'gguf',
  },
  {
    name: 'Qwen2.5 1.5B (GGUF)',
    modelId: 'qwen2-5-1-5b-instruct-q4km',
    size: '~1.06 GB',
    sizeBytes: 1117320736,
    sha256: '6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e',
    description: 'ChatML, best quality for its size, llama.cpp engine',
    downloadUrl:
      'https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/qwen2.5-1.5b-instruct-q4_k_m.gguf',
    legacyFallbackUrl:
      'https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/qwen2.5-1.5b-instruct-q4_k_m.gguf',
    selfHosted: false,
    filename: 'qwen2.5-1.5b-instruct-q4_k_m.gguf',
    format: 'gguf',
  },
  {
    name: 'Llama 3.2 1B (GGUF)',
    modelId: 'llama-3-2-1b-instruct-q4km',
    size: '~0.81 GB',
    sizeBytes: 807694464,
    sha256: '6f85a640a97cf2bf5b8e764087b1e83da0fdb51d7c9fab7d0fece9385611df83',
    description: 'Compact instruct model, llama.cpp engine',
    downloadUrl:
      'https://huggingface.co/bartowski/Llama-3.2-1B-Instruct-GGUF/resolve/main/Llama-3.2-1B-Instruct-Q4_K_M.gguf',
    legacyFallbackUrl:
      'https://huggingface.co/bartowski/Llama-3.2-1B-Instruct-GGUF/resolve/main/Llama-3.2-1B-Instruct-Q4_K_M.gguf',
    selfHosted: false,
    attributionRequired: true,
    attributionText: 'Built with Llama',
    filename: 'Llama-3.2-1B-Instruct-Q4_K_M.gguf',
    format: 'gguf',
  },
  {
    name: 'Phi-4 Mini (GGUF)',
    modelId: 'phi-4-mini-instruct-q4km',
    size: '~2.5 GB',
    sizeBytes: 2491874272,
    sha256: '88c00229914083cd112853aab84ed51b87bdf6b9ce42f532d8c85c7c63b1730a',
    description: 'Strongest quality, largest of the GGUF set',
    downloadUrl:
      'https://huggingface.co/unsloth/Phi-4-mini-instruct-GGUF/resolve/main/Phi-4-mini-instruct-Q4_K_M.gguf',
    legacyFallbackUrl:
      'https://huggingface.co/unsloth/Phi-4-mini-instruct-GGUF/resolve/main/Phi-4-mini-instruct-Q4_K_M.gguf',
    selfHosted: false,
    filename: 'Phi-4-mini-instruct-Q4_K_M.gguf',
    format: 'gguf',
  },
  {
    name: 'DeepSeek-R1 1.5B (GGUF)',
    modelId: 'deepseek-r1-distill-qwen-1-5b-q4km',
    size: '~1.06 GB',
    sizeBytes: 1117321312,
    sha256: 'f3bdf9cf31dee4b57ae4e455a1cb0d01b5c2c1b50d72d3112141c195506c2840',
    description: 'Reasoning model, thinks before answering, llama.cpp engine',
    downloadUrl:
      'https://huggingface.co/unsloth/DeepSeek-R1-Distill-Qwen-1.5B-GGUF/resolve/main/DeepSeek-R1-Distill-Qwen-1.5B-Q4_K_M.gguf',
    legacyFallbackUrl:
      'https://huggingface.co/unsloth/DeepSeek-R1-Distill-Qwen-1.5B-GGUF/resolve/main/DeepSeek-R1-Distill-Qwen-1.5B-Q4_K_M.gguf',
    selfHosted: false,
    filename: 'DeepSeek-R1-Distill-Qwen-1.5B-Q4_K_M.gguf',
    format: 'gguf',
  },
  {
    name: 'Liquid d1-omni 600M (GGUF)',
    modelId: 'liquid-d1-omni-600m-q8_0',
    size: '~0.41 GB',
    sizeBytes: 407207584,
    sha256: 'cd94463f4cac9c700ec6750df8df005bb6846de410e159d1f5e985e1171693d3',
    description:
      'Edge decision model (text, image, <=30s audio; zero output tokens). Requires llama.rn >=0.13.0-rc.13.',
    downloadUrl:
      'https://huggingface.co/LiquidAI/d1-omni-600M-GGUF/resolve/main/d1-omni-600M-Q8_0.gguf',
    selfHosted: false,
    filename: 'd1-omni-600M-Q8_0.gguf',
    format: 'gguf',
    contextSize: 16384,
    modelRole: 'decision',
    recommendedBatchSize: 4096,
    supportsVision: true,
    supportsAudio: true,
    mmprojUrl:
      'https://huggingface.co/LiquidAI/d1-omni-600M-GGUF/resolve/main/mmproj-d1-omni-600M-Q8_0.gguf',
    mmprojSizeBytes: 262791232,
    mmprojSha256: 'df887978550cdbb45f0f57d7b436a0f844689f9f561395a144ced500606c3a89',
  },
  {
    name: 'Liquid d1 2B (GGUF)',
    modelId: 'liquid-d1-2b-q4km',
    size: '~1.10 GB',
    sizeBytes: 1099629888,
    sha256: 'adca5789ad30ae6027e8e936749bb9f19673097492ab26fa1c5b69643ca50b4b',
    description:
      'On-device decision model (text & vision; zero output tokens). Requires llama.rn >=0.13.0-rc.13.',
    downloadUrl:
      'https://huggingface.co/LiquidAI/d1-2B-GGUF/resolve/main/d1-2B-Q4_K_M.gguf',
    selfHosted: false,
    filename: 'd1-2B-Q4_K_M.gguf',
    format: 'gguf',
    contextSize: 8192,
    modelRole: 'decision',
    recommendedBatchSize: 8192,
    supportsVision: true,
    supportsAudio: false,
    mmprojUrl:
      'https://huggingface.co/LiquidAI/d1-2B-GGUF/resolve/main/mmproj-d1-2B-Q8_0.gguf',
    mmprojSizeBytes: 203031584,
    mmprojSha256: '62cc6d74fd1e5b1d6b48518566bf4c0cfd2468079a0c096ea323b74eed01e0d1',
  },
  {
    name: 'Liquid d1-Omni 2B (GGUF)',
    modelId: 'liquid-d1-omni-2b-q8_0',
    size: '~1.85 GB',
    sizeBytes: 1846241184,
    sha256: 'aedf1a7c341b4281979423dbc39e9c3d3ad1da8834156c8e75af5399ca3b0861',
    description:
      'Omnimodal decision model (text, vision & audio; Q8_0). Requires llama.rn >=0.13.0-rc.13.',
    downloadUrl:
      'https://huggingface.co/LiquidAI/d1-Omni-2B-GGUF/resolve/main/d1-Omni-2B-Q8_0.gguf',
    selfHosted: false,
    filename: 'd1-Omni-2B-Q8_0.gguf',
    format: 'gguf',
    contextSize: 8192,
    modelRole: 'decision',
    recommendedBatchSize: 8192,
    supportsVision: true,
    supportsAudio: true,
    mmprojUrl:
      'https://huggingface.co/LiquidAI/d1-Omni-2B-GGUF/resolve/main/mmproj-d1-Omni-2B-Q8_0.gguf',
    mmprojSizeBytes: 326104096,
    mmprojSha256: '31778160ac0ec70f9b59f296aa1c8e70cbd1eb7e3a3ff873d695aaa4c7b8d674',
  },
];

export function isDecisionLocalModel(modelName: string): boolean {
  const spec = LOCAL_MODELS.find((m) => m.name === modelName);
  return spec?.modelRole === 'decision';
}

export function getChatLocalModels(): LocalModelSpec[] {
  return LOCAL_MODELS.filter((m) => m.modelRole !== 'decision');
}

export function getDecisionLocalModels(): LocalModelSpec[] {
  return LOCAL_MODELS.filter((m) => m.modelRole === 'decision');
}

// Determine if native bridge is available.
const GemmaNative = NativeModules?.GemmaReactNativeModule;

function mockResponseTemplate(prompt: string): string {
  const localModelName = useConfigStore.getState().localModelName || 'local model';
  if (localLlmFallbackReason) {
    return `[Mock mode — the local model is NOT running] ${localLlmFallbackReason}`;
  }
  const lowercasePrompt = prompt.toLowerCase();
  if (lowercasePrompt.includes('weather')) {
    return `The weather is currently sunny and 72 degrees. Behind the scenes, the local assistant (${localModelName}) is working offline.`;
  }
  if (lowercasePrompt.includes('drizzle') || lowercasePrompt.includes('sqlite')) {
    return `Local database initialized with Drizzle SQLite. Synced messages queue structure is active with ${localModelName}.`;
  }
  return `This is a simulated local LLM response. The ${localModelName} model is running in fallback mock mode. MediaPipe LLM Inference API is functioning offline.`;
}

interface LiteRtBackendResolution {
  targetBackend: string;
  forceCpuFromCrash: boolean;
}

/**
 * Resolves LiteRT GPU/CPU backend according to the crash flag lifecycle:
 * 1. Stale GPU marker -> crash flag persisted (consumed: false).
 * 2. Active crash flag (consumed: false) -> one-shot CPU downgrade for this launch only (no store write).
 * 3. Consumed crash flag (consumed: true) -> clear flag and retry GPU.
 * 4. Explicit user GPU preference ('opencl' | 'vulkan') -> clears flag and wins over crash flag.
 */
async function resolveLiteRtBackend(
  vendor: GpuVendor,
  userOverride: 'auto' | 'opencl' | 'vulkan' | 'cpu' | undefined,
  localModelName: string
): Promise<LiteRtBackendResolution> {
  await detectCrashedGpuInit();
  let crashDetails = await getGpuCrashFlagDetails();
  let forceCpuFromCrash = false;

  if (isGpuBackend(userOverride)) {
    if (crashDetails) {
      await clearGpuCrashFlag();
      crashDetails = null;
    }
  } else if (crashDetails) {
    if (crashDetails.consumed) {
      await clearGpuCrashFlag();
      crashDetails = null;
    } else {
      forceCpuFromCrash = true;
    }
  }

  const targetBackend = forceCpuFromCrash
    ? 'cpu'
    : getGpuBackendPreference(vendor, userOverride, localModelName);

  return { targetBackend, forceCpuFromCrash };
}

/**
 * Initializes the local inference engine for the configured model.
 *  - `.task` models use MediaPipe `tasks-genai` (GemmaReactNativeModule).
 *  - `.gguf` models use llama.cpp via `llama.rn` (requires New Architecture).
 * Gracefully falls back to mock initialization in test/preview/non-native environments.
 */
export async function initializeLocalModel(
  throwOnFallback: boolean = false,
  /**
   * Load a specific model instead of the configured one. Used by the device
   * automation bridge (`utils/needleAutomation`) to swap the planner out for
   * the Needle engine and restore it afterwards without mutating user config.
   */
  modelNameOverride?: string
): Promise<void> {
  if (isLocalLlmDown) {
    throw new Error('Local LLM is down/unavailable.');
  }

  const localModelName = modelNameOverride || useConfigStore.getState().localModelName;
  const key = localModelStorageKey(localModelName) + '_path';
  const modelPath = await AsyncStorage.getItem(key);
  if (!modelPath) {
    throw new Error(
      `No downloaded model found for "${localModelName}". Download it in Settings first.`
    );
  }

  const isGguf = modelPath.toLowerCase().endsWith('.gguf');
  const isCact = modelPath.toLowerCase().endsWith('.cact');

  // If a different model (or a different engine) is already loaded, tear the
  // old engine down first so the two runtimes never overlap.
  if (isLocalModelLoaded && loadedModelName !== localModelName) {
    await unloadLocalModel();
  }
  if (isLocalModelLoaded) {
    lastModelLoadMs = null;
    pendingTurnModelLoadMs = null;
    return;
  }

  useFallback = false;
  localLlmFallbackReason = null;
  const loadStart = nowMs();
  let initSucceeded = false;

  try {
    if (isCact) {
    try {
      // A HAVE_NEEDLE_ENGINE=0 build ships a stub: init() returns true and
      // complete() returns canned device calls. Those calls would be executed as
      // real taps, so refuse to "load" the engine instead of mocking silently.
      if (!NeedleModule.hasNativeLibrary()) {
        throw new Error(
          'Needle engine is not packaged in this build (mock fallback only); on-device automation is disabled.'
        );
      }
      const cleanPath = modelPath.startsWith('file://') ? modelPath.slice(7) : modelPath;
      const ctxSize = useConfigStore.getState().localContextSize || 256;
      const success = await NeedleModule.init(cleanPath, ctxSize, '', '', NEEDLE_DEVICE_TOOLS_JSON);
      if (!success) {
        throw new Error('NeedleModule initialization returned false');
      }
      loadedModelName = localModelName;
      loadedModelFormat = 'cact';
      notifyLoadedStateChanged();
    } catch (error: any) {
      try {
    await NeedleModule.unload();
  } catch (error) {
    console.warn('NeedleModule unload failed:', error);
  }

  loadedModelName = null;
      loadedModelFormat = null;
      notifyLoadedStateChanged();
      const reason = error?.message || String(error);
      console.warn('NeedleModule initialization failed, using mock fallback:', reason);
      useFallback = true;
      localLlmFallbackReason = reason;
      await new Promise((resolve) => setTimeout(resolve, 50));
      if (throwOnFallback) {
        throw new Error('NeedleModule initialization failed: ' + reason);
      }
    }
  } else if (isGguf) {
    // ---- llama.cpp engine (GGUF) ----
    if (typeof initLlama === 'function') {
      try {
        const cleanPath = modelPath.startsWith('file://') ? modelPath.slice(7) : modelPath;
        const spec = LOCAL_MODELS.find((m) => m.name === localModelName);
        const baseCtx = useConfigStore.getState().localContextSize || spec?.contextSize || 2048;
        const nCtx =
          spec?.modelRole === 'decision'
            ? Math.max(baseCtx, spec.contextSize || 0, spec.recommendedBatchSize || 4096)
            : baseCtx;
        const initOpts: Record<string, any> = {
          model: cleanPath,
          n_ctx: nCtx,
          n_threads: 4,
          use_mmap: true,
          use_mlock: false,
        };
        if (spec?.recommendedBatchSize) {
          initOpts.n_batch = spec.recommendedBatchSize;
          initOpts.n_ubatch = spec.recommendedBatchSize;
        }
        llamaContext = await initLlama(
          initOpts as any,
          (progress) => {
            if (progress < 1) {
              console.log(`[localLlm] Loading ${localModelName}: ${Math.round(progress * 100)}%`);
            }
          }
        );
        isMultimodalInitializedForLoaded = false;
        if (spec?.mmprojUrl) {
          const mmprojPath = await AsyncStorage.getItem(
            `${localModelStorageKey(localModelName)}_mmproj_path`
          );
          if (mmprojPath && typeof (llamaContext as any)?.initMultimodal === 'function') {
            const cleanMmprojPath = mmprojPath.startsWith('file://')
              ? mmprojPath.slice(7)
              : mmprojPath;
            await (llamaContext as any).initMultimodal({
              path: cleanMmprojPath,
              use_gpu: true,
            });
            isMultimodalInitializedForLoaded = true;
          }
        }
        loadedModelName = localModelName;
        loadedModelFormat = 'gguf';
        notifyLoadedStateChanged();
      } catch (error: any) {
        if (llamaContext && typeof llamaContext.release === 'function') {
          try {
            await llamaContext.release();
          } catch {
            // best-effort cleanup after partial initialization failure
          }
        }
        llamaContext = null;
        isMultimodalInitializedForLoaded = false;
        loadedModelName = null;
        loadedModelFormat = null;
        notifyLoadedStateChanged();
        const reason = error?.message || String(error);
        console.warn('llama.rn initialization failed, using mock fallback:', reason);
        useFallback = true;
        localLlmFallbackReason = reason;
        await new Promise((resolve) => setTimeout(resolve, 50));
        if (throwOnFallback) {
          throw new Error('llama.rn initialization failed: ' + reason);
        }
      }
    } else {
      useFallback = true;
      localLlmFallbackReason =
        'llama.rn unavailable in this build. Use a development build with the New Architecture.';
      await new Promise((resolve) => setTimeout(resolve, 50));
      if (throwOnFallback) {
        throw new Error(localLlmFallbackReason);
      }
    }
  } else if (GemmaNative && typeof GemmaNative.initializeLocalModel === 'function') {
    // ---- MediaPipe engine (.task) ----
    // MediaPipe floor constraint: tasks-genai >= 0.10.24 must be preserved (see CONTEXT.md).
    const vendor = await detectGpuVendor();
    const userOverride = useConfigStore.getState().gpuBackendPreference;
    const { targetBackend, forceCpuFromCrash } = await resolveLiteRtBackend(
      vendor,
      userOverride,
      localModelName
    );

    if (forceCpuFromCrash) {
      localLlmFallbackReason =
        'LiteRT GPU crash detected on previous run; booted in CPU-safe mode. The local model is NOT running on GPU.';
    }

    try {
      // MediaPipe only accepts LiteRT `.task` bundles. A GGUF file here means
      // the model list is stale — fail loudly instead of pretending to work.
      if (!modelPath.endsWith('.task')) {
        throw new Error(
          `Model "${localModelName}" is not a LiteRT .task bundle (got ${modelPath
            .split('/')
            .pop()}). MediaPipe cannot run GGUF files. Delete and re-download it in Settings.`
        );
      }

      if (isGpuBackend(targetBackend)) {
        await beginGpuInitSession(targetBackend, localModelName);
      }

      try {
        const cleanPath = modelPath.startsWith('file://') ? modelPath.slice(7) : modelPath;
        await GemmaNative.initializeLocalModel(cleanPath);
      } finally {
        if (isGpuBackend(targetBackend)) {
          await completeGpuInitSession();
        }
      }

      if (forceCpuFromCrash) {
        await markGpuCrashFlagConsumed();
      }

      loadedModelName = localModelName;
      loadedModelFormat = 'task';
      notifyLoadedStateChanged();
    } catch (error: any) {
      if (isGpuBackend(targetBackend)) {
        await completeGpuInitSession();
      }
      const reason = error?.message || String(error);
      console.warn('Native local LLM initialization failed, using mock fallback:', reason);
      loadedModelName = null;
      loadedModelFormat = null;
      notifyLoadedStateChanged();
      useFallback = true;
      localLlmFallbackReason = forceCpuFromCrash
        ? `LiteRT GPU crash detected on previous run; booted in CPU-safe mode. Native init failed: ${reason}`
        : reason;
      await new Promise((resolve) => setTimeout(resolve, 50));
      if (throwOnFallback) {
        throw new Error(reason);
      }
    }
  } else {
    await detectCrashedGpuInit();
    const crashDetails = await getGpuCrashFlagDetails();
    const hasCrashFlag = Boolean(crashDetails && !crashDetails.consumed);

    useFallback = true;
    localLlmFallbackReason = hasCrashFlag
      ? 'LiteRT GPU crash detected on previous run; booted in CPU-safe mode (mock fallback). The local model is NOT running on GPU.'
      : 'Native local-inference module unavailable in this build (Expo Go or web). Use a development build.';
    await new Promise((resolve) => setTimeout(resolve, 50));
    if (throwOnFallback) {
      throw new Error(localLlmFallbackReason);
    }
  }
  initSucceeded = true;
  } finally {
    if (initSucceeded && !useFallback) {
      const loadMs = Math.max(0, nowMs() - loadStart);
      lastModelLoadMs = loadMs;
      pendingTurnModelLoadMs = loadMs;
      record(METRIC_NAMES.LOCAL_MODEL_LOAD_MS, loadMs);
    } else {
      lastModelLoadMs = null;
      pendingTurnModelLoadMs = null;
    }
  }

  isLocalModelLoaded = true;
}

/**
 * Unloads local LLM model memory.
 */
export async function unloadLocalModel(): Promise<void> {
  if (!isLocalModelLoaded) {
    return;
  }

  if (llamaContext) {
    try {
      await llamaContext.release();
    } catch (error) {
      console.warn('llama.rn release failed:', error);
    }
    llamaContext = null;
  } else if (!useFallback && GemmaNative && typeof GemmaNative.unloadLocalModel === 'function') {
    try {
      await GemmaNative.unloadLocalModel();
    } catch (error) {
      console.warn('Native Gemma unload failed:', error);
    }
  }

  try {
    await NeedleModule.unload();
  } catch (error) {
    console.warn('NeedleModule unload failed:', error);
  }

  loadedModelName = null;
  loadedModelFormat = null;
  lastModelLoadMs = null;
  pendingTurnModelLoadMs = null;
  isLocalModelLoaded = false;
  isMultimodalInitializedForLoaded = false;
  useFallback = false;
  localLlmFallbackReason = null;
  notifyLoadedStateChanged();
}

/**
 * Streams response from local LLM model.
 * Falls back to mock local generator if native engine is not available.
 * Supports both AsyncGenerator and callback-based token emission interface.
 */
export interface LocalStreamOptions {
  turn?: TurnCapture;
}

export async function* streamLocalLlmResponse(
  prompt: string,
  onToken?: (token: string) => void,
  signal?: AbortSignal,
  options?: LocalStreamOptions | TurnCapture
): AsyncGenerator<string, void, unknown> {
  if (signal?.aborted) {
    return;
  }

  const turn: TurnCapture | undefined =
    options && 'markFirstToken' in options ? options : options?.turn;
  const extTurn = turn as ExtendedTurnCapture | undefined;

  if (isLocalLlmDown) {
    extTurn?.markError?.('local_unavailable');
    turn?.setErrorClass('local_unavailable');
    throw new Error('Local LLM is down/unavailable.');
  }

  if (!isLocalModelLoaded) {
    extTurn?.markError?.('local_not_loaded');
    turn?.setErrorClass('local_not_loaded');
    throw new Error('Local model not loaded. Call initializeLocalModel() first.');
  }

  const activeModelForGuard = loadedModelName || useConfigStore.getState().localModelName || '';
  if (activeModelForGuard && isDecisionLocalModel(activeModelForGuard)) {
    extTurn?.markError?.('unsupported_decision_model');
    turn?.setErrorClass('unsupported_decision_model');
    throw new Error(
      `Model "${activeModelForGuard}" is a zero-token Liquid decision model and cannot stream chat completions. Use runLocalDecision() instead.`
    );
  }

  const streamStart = nowMs();
  const hadFallbackAtEntry = useFallback;
  turn?.markRequestStart();
  if (pendingTurnModelLoadMs !== null) {
    extTurn?.markModelLoaded(pendingTurnModelLoadMs, { emitCatalogMetric: false });
    pendingTurnModelLoadMs = null;
  }
  if (hadFallbackAtEntry) {
    turn?.setSimulated(true);
    extTurn?.setEngine?.('local-mock');
  }
  let firstTokenAt: number | null = null;
  let tokenCount = 0;
  let charCount = 0;
  let promptTokens: number | null = null;
  let completionTokens: number | null = null;
  let timedOut = false;
  let fellBackAtRuntime = false;

  const trackToken = (token: string) => {
    if (firstTokenAt === null) {
      firstTokenAt = nowMs();
      turn?.markFirstToken();
    }
    tokenCount += 1;
    charCount += token.length;
    turn?.addChars(token.length);
    onToken?.(token);
  };

  const isCactModel = loadedModelFormat === 'cact' || (loadedModelName ? (
    LOCAL_MODELS.find(m => m.name === loadedModelName)?.format === 'cact' ||
    loadedModelName.toLowerCase().endsWith('.cact') ||
    loadedModelName.includes('Needle')
  ) : false);

  try {
    if (!useFallback && isCactModel) {
      let sub: any = null;
      let onAbort: (() => void) | null = null;
      let timerId: NodeJS.Timeout | null = null;
      try {
        if (signal?.aborted) {
          return;
        }

        const queue: string[] = [];
        const state: TokenStreamState = { finished: false, failure: null };
        let hasReceivedStreamTokens = false;
        let wake: (() => void) | null = null;

        const notify = () => {
          if (timerId) {
            clearTimeout(timerId);
            timerId = null;
          }
          if (wake) {
            const w = wake;
            wake = null;
            w();
          }
        };

        onAbort = () => {
          sub?.remove?.();
          sub = null;
          notify();
        };

        if (signal) {
          signal.addEventListener('abort', onAbort, { once: true });
        }

        let lastToken = '';
        let lastPayload = '';
        const sameText = (a: string, b: string) => b.trim() !== '' && a.trim() === b.trim();

        sub = NeedleModule.addListener((event: NeedleStreamEvent) => {
          if (signal?.aborted) {
            sub?.remove?.();
            sub = null;
            notify();
            return;
          }
          if (event.type === 'token' && event.token) {
            hasReceivedStreamTokens = true;
            if (!sameText(event.token, lastPayload)) {
              lastToken = event.token;
              queue.push(event.token);
            }
            notify();
          } else if (event.type === 'tool_call' && event.data) {
            hasReceivedStreamTokens = true;
            if (!sameText(event.data, lastToken) && !sameText(event.data, lastPayload)) {
              lastPayload = event.data;
              queue.push(event.data);
            }
            notify();
          } else if (event.type === 'refusal') {
            hasReceivedStreamTokens = true;
            const payload = event.data || event.reasoning;
            if (payload && !sameText(payload, lastToken) && !sameText(payload, lastPayload)) {
              lastPayload = payload;
              queue.push(payload);
            }
            notify();
          } else if (event.type === 'done') {
            state.finished = true;
            notify();
          }
        });

        NeedleModule.complete(
          buildNeedleAutomationPrompt(prompt),
          NEEDLE_DEVICE_TOOLS_JSON,
          useConfigStore.getState().localMaxTokens || 128
        ).then((res) => {
          if (signal?.aborted) return;
          if (!hasReceivedStreamTokens && queue.length === 0 && res.text) {
            queue.push(res.text);
          }
          state.finished = true;
          notify();
        }).catch((err) => {
          if (signal?.aborted) return;
          state.failure = err;
          notify();
        });

        const deadline = nowMs() + NATIVE_STREAM_TIMEOUT_MS;
        const waitOnce = () =>
          new Promise<void>((resolve) => {
            if (signal?.aborted) {
              resolve();
              return;
            }
            wake = resolve;
            timerId = setTimeout(notify, 250);
          });

        yield* drainTokenStream(
          queue,
          state,
          trackToken,
          deadline,
          `Needle streaming timed out after ${NATIVE_STREAM_TIMEOUT_MS / 1000}s`,
          waitOnce,
          signal
        );

        return;
      } catch (error: any) {
        if (signal?.aborted) {
          return;
        }
        const reason = error?.message || String(error);
        if (/timed out/i.test(reason)) {
          timedOut = true;
          extTurn?.markError?.('timeout');
          turn?.setErrorClass('timeout');
        }
        console.warn('Needle streaming failed, using mock fallback:', reason);
        useFallback = true;
        fellBackAtRuntime = true;
        turn?.setSimulated(true);
        extTurn?.setEngine?.('local-mock');
        localLlmFallbackReason = reason;
      } finally {
        if (onAbort && signal) {
          signal.removeEventListener('abort', onAbort);
        }
        if (timerId) {
          clearTimeout(timerId);
          timerId = null;
        }
        sub?.remove?.();
        sub = null;
      }
    }

    if (!useFallback && llamaContext) {
      let onAbort: (() => void) | null = null;
      let timerId: NodeJS.Timeout | null = null;
      try {
        if (signal?.aborted) {
          try {
            llamaContext.stopCompletion?.();
          } catch {
            /* best-effort teardown */
          }
          return;
        }

        const queue: string[] = [];
        const state: TokenStreamState = { finished: false, failure: null };
        let wake: (() => void) | null = null;

        const notify = () => {
          if (timerId) {
            clearTimeout(timerId);
            timerId = null;
          }
          const w = wake;
          wake = null;
          w?.();
        };

        onAbort = () => {
          try {
            llamaContext?.stopCompletion?.();
          } catch {
            /* best-effort teardown */
          }
          notify();
        };

        if (signal) {
          signal.addEventListener('abort', onAbort, { once: true });
        }

        if (signal?.aborted) {
          try {
            llamaContext.stopCompletion?.();
          } catch {
            /* best-effort teardown */
          }
          return;
        }

        const completionPromise = llamaContext.completion(
          {
            prompt,
            n_predict: useConfigStore.getState().localMaxTokens || 512,
            temperature: 0.7,
            top_k: 40,
            top_p: 0.95,
            stop: ['<|im_end|>', '<|endoftext|>', '<|eot_id|>', '<|end_of_text|>', '</s>'],
          },
          (data) => {
            if (signal?.aborted) {
              try {
                llamaContext?.stopCompletion?.();
              } catch {
                /* best-effort teardown */
              }
              notify();
              return;
            }
            if (data?.token) {
              queue.push(data.token);
            }
            notify();
          }
        );

        completionPromise.then(
          (res: any) => {
            const rawPrompt = res?.tokens_evaluated ?? res?.timings?.prompt_n;
            const rawPred = res?.tokens_predicted ?? res?.timings?.predicted_n;
            if (typeof rawPrompt === 'number' && Number.isFinite(rawPrompt) && rawPrompt >= 0) {
              promptTokens = Math.round(rawPrompt);
            }
            if (typeof rawPred === 'number' && Number.isFinite(rawPred) && rawPred >= 0) {
              completionTokens = Math.round(rawPred);
            }
            state.finished = true;
            notify();
          },
          (error) => {
            if (signal?.aborted) return;
            state.failure = error instanceof Error ? error : new Error(String(error));
            state.finished = true;
            notify();
          }
        );

        const deadline = nowMs() + NATIVE_STREAM_TIMEOUT_MS;
        const waitOnce = () =>
          new Promise<void>((resolve) => {
            if (signal?.aborted) {
              resolve();
              return;
            }
            wake = resolve;
            timerId = setTimeout(notify, 250);
          });

        yield* drainTokenStream(
          queue,
          state,
          trackToken,
          deadline,
          `Native streaming timed out after ${NATIVE_STREAM_TIMEOUT_MS / 1000}s`,
          waitOnce,
          signal
        );

        return;
      } catch (error: any) {
        if (signal?.aborted) {
          return;
        }
        const reason = error?.message || String(error);
        if (/timed out/i.test(reason)) {
          timedOut = true;
          extTurn?.markError?.('timeout');
          turn?.setErrorClass('timeout');
        }
        console.warn('llama.rn streaming failed, using mock fallback:', reason);
        useFallback = true;
        fellBackAtRuntime = true;
        turn?.setSimulated(true);
        extTurn?.setEngine?.('local-mock');
        localLlmFallbackReason = reason;
      } finally {
        if (onAbort && signal) {
          signal.removeEventListener('abort', onAbort);
        }
        if (timerId) {
          clearTimeout(timerId);
          timerId = null;
        }
      }
    }

    if (!useFallback && GemmaNative && typeof GemmaNative.streamLlmResponse === 'function') {
      let subscription: { remove: () => void } | null = null;
      let onAbort: (() => void) | null = null;
      let timerId: NodeJS.Timeout | null = null;
      try {
        if (signal?.aborted) {
          return;
        }
        const emitter = new NativeEventEmitter(GemmaNative);

        const queue: string[] = [];
        const state: TokenStreamState = { finished: false, failure: null };
        let wake: (() => void) | null = null;

        const notify = () => {
          if (timerId) {
            clearTimeout(timerId);
            timerId = null;
          }
          const w = wake;
          wake = null;
          w?.();
        };

        onAbort = () => {
          subscription?.remove();
          subscription = null;
          notify();
        };

        if (signal) {
          signal.addEventListener('abort', onAbort, { once: true });
        }

        subscription = emitter.addListener(GEMMA_STREAM_EVENT, (event: GemmaStreamEvent) => {
          if (signal?.aborted) {
            subscription?.remove();
            subscription = null;
            notify();
            return;
          }
          if (event?.type === 'token') {
            if (event.token) {
              queue.push(event.token);
            }
          } else if (event?.type === 'done') {
            state.finished = true;
          } else if (event?.type === 'error') {
            state.failure = new Error(event.message || 'Native generation error');
            state.finished = true;
          }
          notify();
        });

        await GemmaNative.streamLlmResponse(prompt);

        const deadline = nowMs() + NATIVE_STREAM_TIMEOUT_MS;
        const waitOnce = () =>
          new Promise<void>((resolve) => {
            if (signal?.aborted) {
              resolve();
              return;
            }
            wake = resolve;
            timerId = setTimeout(notify, 250);
          });

        yield* drainTokenStream(
          queue,
          state,
          trackToken,
          deadline,
          `Native streaming timed out after ${NATIVE_STREAM_TIMEOUT_MS / 1000}s`,
          waitOnce,
          signal
        );

        return;
      } catch (error: any) {
        if (signal?.aborted) {
          return;
        }
        const reason = error?.message || String(error);
        if (/timed out/i.test(reason)) {
          timedOut = true;
          extTurn?.markError?.('timeout');
          turn?.setErrorClass('timeout');
        }
        console.warn('Native local LLM streaming failed, using mock fallback:', reason);
        useFallback = true;
        fellBackAtRuntime = true;
        turn?.setSimulated(true);
        extTurn?.setEngine?.('local-mock');
        localLlmFallbackReason = reason;
      } finally {
        if (onAbort && signal) {
          signal.removeEventListener('abort', onAbort);
        }
        if (timerId) {
          clearTimeout(timerId);
          timerId = null;
        }
        subscription?.remove();
        subscription = null;
      }
    }

    const responseText = mockResponseTemplate(prompt);
    const words = responseText.split(' ');

    for (let i = 0; i < words.length; i++) {
      if (signal?.aborted) return;
      const token = words[i] + (i === words.length - 1 ? '' : ' ');
      const delay = process.env.NODE_ENV === 'test' ? 10 : 80;
      await new Promise<void>((resolve) => {
        let onAbort: (() => void) | null = null;
        const timeoutId = setTimeout(() => {
          if (onAbort && signal) {
            signal.removeEventListener('abort', onAbort);
          }
          resolve();
        }, delay);
        if (signal) {
          onAbort = () => {
            clearTimeout(timeoutId);
            resolve();
          };
          signal.addEventListener('abort', onAbort, { once: true });
        }
      });

      if (signal?.aborted) return;

      trackToken(token);
      yield token;
    }
  } catch (err: unknown) {
    if (!signal?.aborted) {
      const reason = err instanceof Error ? err.message : String(err);
      const cls = /timed out/i.test(reason) ? 'timeout' : err instanceof Error ? err.name : 'local_error';
      extTurn?.markError?.(cls);
      turn?.setErrorClass(cls);
    }
    throw err;
  } finally {
    const resolvedTokens = completionTokens ?? (tokenCount > 0 ? tokenCount : null);
    if (extTurn?.addTokens) {
      extTurn.addTokens(promptTokens, resolvedTokens);
    } else {
      turn?.setTokens(promptTokens, resolvedTokens);
    }
    if (timedOut) {
      extTurn?.markError?.('timeout');
      turn?.setErrorClass('timeout');
    }
    if (!turn) {
      const totalMs = Math.max(0, nowMs() - streamStart);
      record(METRIC_NAMES.LOCAL_TOTAL_MS, totalMs);
      if (firstTokenAt !== null) {
        record(METRIC_NAMES.LOCAL_TTFT_MS, Math.max(0, firstTokenAt - streamStart));
        const genMs = Math.max(0, nowMs() - firstTokenAt);
        if (genMs > 0) {
          record(
            METRIC_NAMES.LOCAL_CHARS_PER_SEC,
            Number(((charCount * 1000) / genMs).toFixed(2))
          );
          if (resolvedTokens !== null) {
            record(
              METRIC_NAMES.LOCAL_TOKENS_PER_SEC,
              Number(((resolvedTokens * 1000) / genMs).toFixed(2))
            );
          }
        }
      }
      if (resolvedTokens !== null) {
        record(METRIC_NAMES.LOCAL_TOKENS, resolvedTokens);
      }
      if (timedOut) {
        counter(METRIC_NAMES.LOCAL_TIMEOUT_COUNT).inc();
      }
      if (hadFallbackAtEntry || fellBackAtRuntime) {
        counter(METRIC_NAMES.LOCAL_FALLBACK_COUNT).inc();
      }
    } else if ((hadFallbackAtEntry || fellBackAtRuntime) && !extTurn?.setEngine) {
      counter(METRIC_NAMES.LOCAL_FALLBACK_COUNT).inc();
    }
  }
}

const LOCAL_SUPPORTED_QUESTION_TYPES = new Set(['choice', 'score', 'noul']);

function normalizeLocalMediaItem(item: string | { content_type: string; base64: string }): string {
  if (typeof item === 'string') {
    return item;
  }
  return `data:${item.content_type};base64,${item.base64}`;
}

export function prepareLocalDecisionRequest(
  request: LiquidSystemOneRequest,
  modelSpec?: { name?: string; supportsVision?: boolean; supportsAudio?: boolean }
): {
  body: Record<string, unknown>;
  hasImages: boolean;
  hasAudio: boolean;
} {
  for (const [qid, q] of Object.entries(request.questions ?? {})) {
    if (!LOCAL_SUPPORTED_QUESTION_TYPES.has(q.type)) {
      throw new Error(
        `Question "${qid}" uses type "${q.type}", which is not supported on-device (llama.rn supports choice, score, and noul; use Cloud d1.2).`
      );
    }
    if (q.type === 'choice' && (q as { multiple?: boolean }).multiple === true) {
      throw new Error(
        `Question "${qid}" sets multiple=true, which is not supported on-device (llama.rn returns a single choice; use Cloud d1.2).`
      );
    }
  }

  const normalizedImages = Array.isArray(request.images)
    ? request.images.map(normalizeLocalMediaItem)
    : [];
  const normalizedAudio = Array.isArray(request.audio)
    ? request.audio.map(normalizeLocalMediaItem)
    : [];

  const stateParts = Array.isArray(request.state) ? request.state : [];
  const stateHasImages = stateParts.some(
    (p) => p && typeof p === 'object' && (p as { type?: string }).type === 'image_url'
  );
  const stateAudioCount = stateParts.filter(
    (p) => p && typeof p === 'object' && (p as { type?: string }).type === 'input_audio'
  ).length;

  const hasImages = normalizedImages.length > 0 || stateHasImages;
  const hasAudio = normalizedAudio.length > 0 || stateAudioCount > 0;
  const totalAudioCount = normalizedAudio.length + stateAudioCount;

  if (hasImages && hasAudio) {
    throw new Error(
      'On-device Liquid d1-omni accepts either images or one audio clip per request, not both.'
    );
  }
  if (totalAudioCount > 1) {
    throw new Error(
      'On-device Liquid d1-omni accepts at most 1 audio clip per request.'
    );
  }
  if (hasImages && modelSpec && modelSpec.supportsVision === false) {
    throw new Error(
      `Model "${modelSpec.name || request.model}" does not support image inputs; use Liquid d1-omni 600M or Cloud d1.2.`
    );
  }
  if (hasAudio && modelSpec && modelSpec.supportsAudio === false) {
    throw new Error(
      `Model "${modelSpec.name || request.model}" does not support audio inputs; use Liquid d1-omni 600M or Cloud d1.2.`
    );
  }

  const body: Record<string, unknown> = {
    model: request.model,
    state: request.state === undefined ? null : request.state,
    questions: request.questions,
  };
  if (normalizedImages.length > 0) {
    body.images = normalizedImages;
  }
  if (normalizedAudio.length > 0) {
    // llama.rn parse_state() reads "files" and "images" (never "audio").
    body.files = normalizedAudio;
  }

  return { body, hasImages, hasAudio };
}

/**
 * Evaluates a zero-token Liquid decision request on-device via `LlamaContext.decide()`.
 * Requires `llama.rn >= 0.13.0-rc.13`; throws an explicit runtime error on older bridges.
 */
export async function runLocalDecision(
  request: LiquidSystemOneRequest,
  modelNameOverride?: string,
  options?: { signal?: AbortSignal }
): Promise<LiquidDecisionResponse> {
  const targetModel =
    modelNameOverride ||
    useConfigStore.getState().localDecisionModelName ||
    'Liquid d1-omni 600M (GGUF)';

  if (!isDecisionLocalModel(targetModel)) {
    throw new Error(`Model "${targetModel}" is not registered as an on-device decision model.`);
  }

  const targetSpec = LOCAL_MODELS.find((m) => m.name === targetModel);

  const createAbortError = () => {
    const err = new Error('Decision request cancelled.');
    err.name = 'AbortError';
    return err;
  };

  if (options?.signal?.aborted) {
    throw createAbortError();
  }

  const prepared = prepareLocalDecisionRequest(request, targetSpec);

  const runTask = async (): Promise<LiquidDecisionResponse> => {
    if (options?.signal?.aborted) {
      throw createAbortError();
    }

    const wasLoaded = isLocalModelLoaded;
    const previousModelName = loadedModelName;
    const didSwap = !wasLoaded || previousModelName !== targetModel;

    try {
      if (didSwap) {
        await initializeLocalModel(true, targetModel);
      }

      if (options?.signal?.aborted) {
        throw createAbortError();
      }

      const targetSpec = LOCAL_MODELS.find((m) => m.name === targetModel);
      if (
        (prepared.hasImages || prepared.hasAudio) &&
        targetSpec?.mmprojUrl &&
        !isMultimodalInitializedForLoaded
      ) {
        throw new Error(
          `Multimodal projector (mmproj) is not downloaded/initialized for "${targetModel}". Download it in Local AI Settings.`
        );
      }

      type DecisionLlamaContext = LlamaContext & {
        decide?: (req: Record<string, unknown>) => Promise<LiquidDecisionResponse>;
        stopCompletion?: () => Promise<void>;
      };
      const ctx = llamaContext as DecisionLlamaContext | null;
      if (!ctx || typeof ctx.decide !== 'function') {
        throw new Error(
          `On-device d1 execution for "${targetModel}" requires llama.rn >= 0.13.0-rc.13 with LlamaContext.decide(). Use Cloud d1.2 or upgrade llama.rn.`
        );
      }

      let onAbort: (() => void) | null = null;
      if (options?.signal) {
        onAbort = () => {
          if (typeof ctx.stopCompletion === 'function') {
            void ctx.stopCompletion().catch(() => {});
          }
        };
        options.signal.addEventListener('abort', onAbort, { once: true });
      }
      const decideStartedAt = nowMs();
      try {
        const result = await ctx.decide(prepared.body);
        if (options?.signal?.aborted) {
          throw createAbortError();
        }
        return result;
      } finally {
        record(METRIC_NAMES.LOCAL_TOTAL_MS, Math.max(0, nowMs() - decideStartedAt));
        if (onAbort && options?.signal) {
          options.signal.removeEventListener('abort', onAbort);
        }
      }
    } finally {
      if (
        didSwap &&
        wasLoaded &&
        previousModelName &&
        previousModelName !== targetModel &&
        loadedModelName !== previousModelName
      ) {
        try {
          await initializeLocalModel(true, previousModelName);
        } catch (restoreErr) {
          console.warn('[runLocalDecision] Failed to restore previous local model:', restoreErr);
        }
      }
    }
  };

  const chained = localDecisionQueue.then(runTask, runTask);
  localDecisionQueue = chained.then(
    () => undefined,
    () => undefined
  );
  return chained;
}
