/**
 * Model Download & Device Capability Gate (WF-05 / #420)
 *
 * Implements capability verification (RAM tier >= 6 GB floor, free disk space >= 3 GB,
 * arm64-v8a architecture), dynamic model download URL resolution from remote config,
 * Wi-Fi only network policy with cellular override, SHA-256 integrity checks,
 * and corrupt artifact recovery.
 *
 * Respects WF-01 product decisions in DECISIONS.md.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system/legacy';
import { Platform } from 'react-native';
import { detectRamBytes } from './ramDetection';

export const BYTES_PER_GB = 1024 * 1024 * 1024;
export const DEFAULT_RAM_FLOOR_BYTES = 6 * BYTES_PER_GB;
export const DEFAULT_RAM_RECOMMENDED_BYTES = 8 * BYTES_PER_GB;
export const DEFAULT_MIN_STORAGE_FREE_BYTES = 3 * BYTES_PER_GB;

const MIN_RAM_FLOOR_GB = DEFAULT_RAM_FLOOR_BYTES / BYTES_PER_GB;
const MIN_STORAGE_FLOOR_GB = DEFAULT_MIN_STORAGE_FREE_BYTES / BYTES_PER_GB;

export function sanitizeModelFilename(filename: string): string {
  if (typeof filename !== 'string') {
    throw new Error('Invalid model filename');
  }
  const trimmed = filename.trim();
  if (!trimmed || trimmed.includes('..')) {
    throw new Error('Invalid model filename: path traversal is not allowed');
  }
  const baseName = trimmed.split(/[\\/]/).pop() ?? '';
  const sanitized = baseName.replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!sanitized || sanitized === '.' || sanitized.includes('..')) {
    throw new Error('Invalid model filename');
  }
  return sanitized;
}

export type DeviceCapabilityStatus = 'OK' | 'DEGRADED' | 'UNSUPPORTED';

export interface DeviceCapabilityOptions {
  ramBytes?: number;
  freeDiskBytes?: number;
  architecture?: string;
  allowEmulator?: boolean;
  ramFloorBytes?: number;
  ramRecommendedBytes?: number;
  minDiskFreeBytes?: number;
}

export interface DeviceCapabilityResult {
  status: DeviceCapabilityStatus;
  canRunOnDevice: boolean;
  contextWindowLimit: number;
  ramBytes: number;
  freeDiskBytes: number;
  architecture: string;
  reasons: string[];
}

export interface ModelArtifactConfig {
  modelId: string;
  name: string;
  downloadUrl: string;
  filename: string;
  format: 'litertlm' | 'task' | 'gguf' | 'cact';
  sizeBytes: number;
  sha256: string;
  minRamGb: number;
  minStorageGb: number;
  version?: string;
  attributionRequired?: boolean;
  attributionText?: string | null;
  legacyFallbackUrl?: string | null;
}

export interface RemoteModelManifestEntry extends ModelArtifactConfig {
  description: string;
  quantization: string | null;
  sizeLabel: string;
  contextSize: number | null;
  recommendedRamGb: number;
  license: string;
  attributionRequired: boolean;
  attributionText: string | null;
  upstreamRepo: string;
  upstreamCommit: string;
  upstreamUrl: string;
  revision: string;
  legacyFallbackUrl: string | null;
  deprecated: boolean;
  deprecatedAt: string | null;
  replacedBy: string | null;
}

export interface RemoteModelManifest {
  version: number;
  repo: string;
  tag: string;
  generatedAt: string;
  models: RemoteModelManifestEntry[];
}

export interface RemoteModelFetchOptions {
  apiKey?: string;
  modelId?: string;
}

export interface NetworkDownloadPolicy {
  isWifi: boolean;
  wifiOnly: boolean;
  allowCellular: boolean;
}

export interface NetworkDownloadCheckResult {
  allowed: boolean;
  reason?: string;
}

/**
 * Detects the native CPU ABI / architecture.
 */
export function detectCpuArchitecture(): string {
  if (Platform.OS === 'android') {
    const Device = require('expo-device') as typeof import('expo-device');
    const supported = Device.supportedCpuArchitectures;
    if (Array.isArray(supported) && supported.length > 0) {
      return supported[0];
    }
  }
  if (typeof process !== 'undefined' && process.arch) {
    if (process.arch === 'arm64') return 'arm64-v8a';
    if (process.arch === 'x64') return 'x86_64';
    return process.arch;
  }
  // Fail closed: an undetectable ABI must not be assumed to be arm64.
  return 'unknown';
}

/**
 * Evaluates device hardware capabilities against WF-01 on-device AI requirements:
 * - Minimum RAM floor: 6 GB. Devices with < 6 GB -> UNSUPPORTED.
 * - Minimum storage: 3 GB free disk space. < 3 GB -> UNSUPPORTED.
 * - Architecture: arm64-v8a (or x86_64 in dev/emulator mode).
 * - Devices with RAM >= 8 GB -> OK (4096 context window).
 * - Devices with 6 GB <= RAM < 8 GB -> DEGRADED (1024 context window, pruned KV cache).
 */
export async function evaluateDeviceCapabilities(
  options: DeviceCapabilityOptions = {}
): Promise<DeviceCapabilityResult> {
  const ramFloor = options.ramFloorBytes ?? DEFAULT_RAM_FLOOR_BYTES;
  const ramRecommended = options.ramRecommendedBytes ?? DEFAULT_RAM_RECOMMENDED_BYTES;
  const minStorage = options.minDiskFreeBytes ?? DEFAULT_MIN_STORAGE_FREE_BYTES;
  const allowEmulator = options.allowEmulator ?? false;

  // Resolve RAM (fails closed to 0 if total memory is unavailable)
  let ramBytes = options.ramBytes;
  if (ramBytes === undefined) {
    ramBytes = await detectRamBytes({ allowEmulator });
  }

  // Resolve Free Disk Storage (fails closed to 0 if disk query fails)
  let freeDiskBytes = options.freeDiskBytes;
  if (freeDiskBytes === undefined) {
    try {
      const disk = await FileSystem.getFreeDiskStorageAsync();
      freeDiskBytes = typeof disk === 'number' && disk > 0 ? disk : 0;
    } catch {
      freeDiskBytes = allowEmulator ? 5 * BYTES_PER_GB : 0;
    }
  }

  // Resolve Architecture
  const architecture = options.architecture ?? detectCpuArchitecture();

  const reasons: string[] = [];
  let isArchSupported = false;

  const supportedArm64 = ['arm64-v8a', 'arm64', 'aarch64'];
  if (supportedArm64.includes(architecture)) {
    isArchSupported = true;
  } else if (allowEmulator && (architecture === 'x86_64' || architecture === 'x64')) {
    isArchSupported = true;
  }

  if (!isArchSupported) {
    reasons.push(
      `Unsupported architecture '${architecture}': requires arm64-v8a 64-bit ARM CPU`
    );
  }

  const ramGb = (ramBytes / BYTES_PER_GB).toFixed(1);
  const ramFloorGb = (ramFloor / BYTES_PER_GB).toFixed(0);
  if (ramBytes <= 0) {
    reasons.push('Unable to determine device RAM: total memory is unavailable or unreadable');
  } else if (ramBytes < ramFloor) {
    reasons.push(
      `Insufficient RAM: device has ${ramGb} GB, requires minimum ${ramFloorGb} GB floor for on-device inference`
    );
  }

  const diskGb = (freeDiskBytes / BYTES_PER_GB).toFixed(1);
  const minStorageGb = (minStorage / BYTES_PER_GB).toFixed(0);
  if (freeDiskBytes <= 0) {
    reasons.push('Unable to determine free storage: device disk storage query failed or returned 0');
  } else if (freeDiskBytes < minStorage) {
    reasons.push(
      `Insufficient storage: ${diskGb} GB free, requires minimum ${minStorageGb} GB free storage`
    );
  }

  // Determine status
  if (!isArchSupported || ramBytes < ramFloor || freeDiskBytes < minStorage || ramBytes <= 0 || freeDiskBytes <= 0) {
    return {
      status: 'UNSUPPORTED',
      canRunOnDevice: false,
      contextWindowLimit: 0,
      ramBytes,
      freeDiskBytes,
      architecture,
      reasons,
    };
  }

  if (ramBytes < ramRecommended) {
    reasons.push(
      `Device RAM (${ramGb} GB) meets minimum 6 GB floor but <8 GB; running with pruned 1024-token context`
    );
    return {
      status: 'DEGRADED',
      canRunOnDevice: true,
      contextWindowLimit: 1024,
      ramBytes,
      freeDiskBytes,
      architecture,
      reasons,
    };
  }

  return {
    status: 'OK',
    canRunOnDevice: true,
    contextWindowLimit: 4096,
    ramBytes,
    freeDiskBytes,
    architecture,
    reasons,
  };
}

/**
 * Default remote config fallback if endpoint is unavailable.
 * Never hardcoded in UI; resolved dynamically.
 */
export const DEFAULT_FALLBACK_MODEL_CONFIG: ModelArtifactConfig = {
  modelId: 'minicpm5-2b-int4',
  name: 'MiniCPM5-2B (LiteRT)',
  downloadUrl:
    'https://huggingface.co/litert-community/MiniCPM5-2B/resolve/main/MiniCPM5-2B_int4.litertlm',
  filename: 'MiniCPM5-2B_int4.litertlm',
  format: 'litertlm',
  // sha256 + size verified against the actual HF artifact
  // (sha256sum of the downloaded file == HF LFS oid == x-linked-etag).
  sizeBytes: 1553670064,
  sha256: '05b78bb57dd5ded8a76907cc953cbc57d6261ee9fa66fbfca21ae677a897da45',
  minRamGb: 6,
  minStorageGb: 3,
};

/**
 * Fetches dynamic model download configuration from remote config service.
 */
export async function fetchRemoteModelConfig(
  remoteUrl: string = 'https://api.vela.app/api/config/on-device-model',
  fetchFn: typeof fetch = fetch,
  options?: RemoteModelFetchOptions
): Promise<ModelArtifactConfig> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options?.apiKey) {
    headers['Authorization'] = `Bearer ${options.apiKey.trim()}`;
  }
  const targetUrl = options?.modelId
    ? `${remoteUrl}${remoteUrl.includes('?') ? '&' : '?'}model_id=${encodeURIComponent(options.modelId)}`
    : remoteUrl;
  try {
    const response = await fetchFn(targetUrl, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });

    if (response.ok) {
      const data = await response.json();
      const isValidHex64 = typeof data?.sha256 === 'string' && /^[a-fA-F0-9]{64}$/.test(data.sha256);
      const isValidHttps =
        typeof data?.downloadUrl === 'string' &&
        data.downloadUrl.startsWith('https://') &&
        !data.downloadUrl.includes('/resolve/main/') &&
        !data.downloadUrl.includes('..');
      const isValidSize = typeof data?.sizeBytes === 'number' && data.sizeBytes > 0;
      const isValidFormat = ['litertlm', 'task', 'gguf', 'cact'].includes(data?.format);
      const isValidModelId = typeof data?.modelId === 'string' && data.modelId.trim().length > 0;
      const candidateFilename =
        typeof data?.filename === 'string' && data.filename.trim().length > 0
          ? data.filename
          : `${data?.modelId}.${data?.format}`;
      const isValidFilename =
        typeof candidateFilename === 'string' &&
        candidateFilename.trim().length > 0 &&
        !candidateFilename.includes('/') &&
        !candidateFilename.includes('\\') &&
        !candidateFilename.includes('..');
      const isValidRamFloor =
        data?.minRamGb === undefined ||
        data?.minRamGb === null ||
        (typeof data.minRamGb === 'number' && data.minRamGb >= MIN_RAM_FLOOR_GB);
      const isValidStorageFloor =
        data?.minStorageGb === undefined ||
        data?.minStorageGb === null ||
        (typeof data.minStorageGb === 'number' && data.minStorageGb >= MIN_STORAGE_FLOOR_GB);

      if (
        isValidModelId &&
        isValidHttps &&
        isValidSize &&
        isValidHex64 &&
        isValidFormat &&
        isValidFilename &&
        isValidRamFloor &&
        isValidStorageFloor
      ) {
        return {
          modelId: data.modelId,
          name: data.name || data.modelId,
          downloadUrl: data.downloadUrl,
          filename: sanitizeModelFilename(candidateFilename),
          format: data.format,
          sizeBytes: data.sizeBytes,
          sha256: data.sha256,
          minRamGb: typeof data.minRamGb === 'number' && data.minRamGb > 0 ? data.minRamGb : MIN_RAM_FLOOR_GB,
          minStorageGb:
            typeof data.minStorageGb === 'number' && data.minStorageGb > 0
              ? data.minStorageGb
              : MIN_STORAGE_FLOOR_GB,
          ...(typeof data.version === 'string' ? { version: data.version } : {}),
          ...(typeof data.attributionRequired === 'boolean'
            ? { attributionRequired: data.attributionRequired }
            : {}),
          ...(data.attributionText !== undefined ? { attributionText: data.attributionText } : {}),
          ...(data.legacyFallbackUrl !== undefined ? { legacyFallbackUrl: data.legacyFallbackUrl } : {}),
        };
      } else {
        console.warn('[ModelGate] Remote config validation failed, using fallback config:', data);
      }
    }
  } catch (err) {
    console.warn('[ModelGate] Remote config fetch failed, using fallback config:', err);
  } finally {
    clearTimeout(timeout);
  }

  return DEFAULT_FALLBACK_MODEL_CONFIG;
}

/**
 * Fetches the full remote model manifest from the backend `/api/models/manifest` endpoint.
 * Returns null fail-closed if the endpoint is unreachable or fails schema checks.
 */
export async function fetchRemoteModelManifest(
  remoteUrl: string,
  fetchFn: typeof fetch = fetch,
  options?: Pick<RemoteModelFetchOptions, 'apiKey'>
): Promise<RemoteModelManifest | null> {
  if (!remoteUrl || !/^https?:\/\//i.test(remoteUrl)) {
    return null;
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options?.apiKey) {
    headers['Authorization'] = `Bearer ${options.apiKey.trim()}`;
  }
  try {
    const response = await fetchFn(remoteUrl, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    if (!response.ok) {
      return null;
    }
    const data = await response.json();
    if (
      data?.version !== 1 ||
      typeof data?.repo !== 'string' ||
      typeof data?.tag !== 'string' ||
      !Array.isArray(data?.models) ||
      data.models.length === 0
    ) {
      return null;
    }
    const validModels = data.models.filter((item: any) => {
      const hasSha = typeof item?.sha256 === 'string' && /^[a-fA-F0-9]{64}$/.test(item.sha256);
      const hasUrl =
        typeof item?.downloadUrl === 'string' &&
        item.downloadUrl.startsWith('https://') &&
        !item.downloadUrl.includes('/resolve/main/') &&
        !item.downloadUrl.includes('..');
      const hasSize = typeof item?.sizeBytes === 'number' && Number.isFinite(item.sizeBytes) && item.sizeBytes > 0;
      const hasFormat = ['litertlm', 'task', 'gguf', 'cact'].includes(item?.format);
      const hasFilename =
        typeof item?.filename === 'string' &&
        item.filename.trim().length > 0 &&
        !item.filename.includes('/') &&
        !item.filename.includes('\\') &&
        !item.filename.includes('..');
      const hasIdentity =
        typeof item?.modelId === 'string' &&
        item.modelId.trim().length > 0 &&
        typeof item?.name === 'string' &&
        item.name.trim().length > 0;
      const hasFloors =
        typeof item?.minRamGb === 'number' &&
        Number.isFinite(item.minRamGb) &&
        item.minRamGb > 0 &&
        typeof item?.minStorageGb === 'number' &&
        Number.isFinite(item.minStorageGb) &&
        item.minStorageGb > 0;
      return hasSha && hasUrl && hasSize && hasFormat && hasFilename && hasIdentity && hasFloors;
    });
    if (validModels.length !== data.models.length) {
      return null;
    }
    return {
      version: 1,
      repo: data.repo,
      tag: data.tag,
      generatedAt: typeof data.generatedAt === 'string' ? data.generatedAt : '',
      models: validModels,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Checks whether network conditions allow initiating a multi-gigabyte model download.
 * Enforces Wi-Fi only default; requires explicit cellular toggle to proceed over mobile data.
 */
export function checkNetworkDownloadAllowed(
  policy: NetworkDownloadPolicy
): NetworkDownloadCheckResult {
  if (policy.isWifi) {
    return { allowed: true };
  }

  if (policy.wifiOnly && !policy.allowCellular) {
    return {
      allowed: false,
      reason: 'Cellular download blocked by Wi-Fi only policy. Enable cellular downloads in settings to proceed.',
    };
  }

  return { allowed: true };
}

/**
 * Verifies SHA-256 integrity of a downloaded model artifact.
 *
 * `hashProvider` is required and must compute the digest over the raw file
 * bytes (e.g. a native streaming hasher). No fs/Base64 fallback exists:
 * hashing Base64 text can never equal the file's sha256, and presence/size
 * checks are not integrity checks. If the provider is missing or throws,
 * verification fails closed (returns `false`).
 *
 * Called by `verifyDownloadedModelArtifact` on every model download.
 */
export async function verifyArtifactIntegrity(
  fileUri: string,
  expectedSha256: string,
  hashProvider: (uri: string) => Promise<string>
): Promise<boolean> {
  if (typeof hashProvider !== 'function') {
    console.warn(
      '[ModelGate] No hashProvider supplied; failing closed instead of trusting an unverified artifact.'
    );
    return false;
  }

  try {
    const calculated = await hashProvider(fileUri);
    if (typeof calculated !== 'string' || calculated.length === 0) {
      console.warn('[ModelGate] hashProvider returned no digest; failing closed.');
      return false;
    }
    return calculated.toLowerCase() === expectedSha256.toLowerCase();
  } catch (err) {
    console.warn('[ModelGate] Integrity verification failed; failing closed:', err);
    return false;
  }
}

/**
 * Recovers from corrupt artifacts by purging corrupted local files and reset storage keys.
 */
export async function recoverCorruptArtifact(
  fileUri: string,
  modelId: string,
  storage?: {
    deleteAsync: (uri: string, opts?: { idempotent?: boolean }) => Promise<void>;
    removeItem: (key: string) => Promise<void>;
  }
): Promise<{ recovered: boolean }> {
  const deleter = storage?.deleteAsync ?? FileSystem.deleteAsync;
  const remover = storage?.removeItem ?? AsyncStorage.removeItem;

  console.warn(`[ModelGate] Purging corrupt artifact for model ${modelId} at ${fileUri}`);

  let deleteSucceeded = false;
  try {
    await deleter(fileUri, { idempotent: true });
    deleteSucceeded = true;
  } catch (e) {
    console.warn('[ModelGate] Failed to delete corrupt file:', e);
  }

  const [resumeResult, statusResult] = await Promise.allSettled([
    remover(`download_resume_${modelId}`),
    remover(`model_status_${modelId}`),
  ]);

  if (resumeResult.status === 'rejected') {
    console.warn('[ModelGate] Failed to clear storage resume key:', resumeResult.reason);
  }
  if (statusResult.status === 'rejected') {
    console.warn('[ModelGate] Failed to clear storage status key:', statusResult.reason);
  }

  const storageCleared = resumeResult.status === 'fulfilled' && statusResult.status === 'fulfilled';
  return { recovered: deleteSucceeded && storageCleared };
}

export interface ModelDownloadGateOptions {
  capabilityOptions?: DeviceCapabilityOptions;
  networkOptions?: {
    isWifi?: boolean;
    wifiOnly?: boolean;
    allowCellular?: boolean;
  };
  remoteConfigUrl?: string;
  fetchFn?: typeof fetch;
}

export interface ModelDownloadGateOutcome {
  ready: boolean;
  capability: DeviceCapabilityResult;
  modelConfig: ModelArtifactConfig;
  error?: string;
}

/**
 * Orchestrates pre-download gate checks: device capabilities, network policy, and remote model config.
 */
export class ModelDownloadGate {
  private options: ModelDownloadGateOptions;

  constructor(options: ModelDownloadGateOptions = {}) {
    this.options = options;
  }

  async prepareDownload(): Promise<ModelDownloadGateOutcome> {
    const modelConfig = await fetchRemoteModelConfig(
      this.options.remoteConfigUrl,
      this.options.fetchFn
    );

    const callerCapabilityOptions = this.options.capabilityOptions ?? {};
    // Effective floors are the highest of the model config, the documented
    // defaults, and caller overrides: remote payloads and callers can raise
    // requirements but never weaken the hard 6 GB / 3 GB floors.
    const capabilityOptions: DeviceCapabilityOptions = {
      ...callerCapabilityOptions,
      ramFloorBytes: Math.max(
        modelConfig.minRamGb * BYTES_PER_GB,
        DEFAULT_RAM_FLOOR_BYTES,
        callerCapabilityOptions.ramFloorBytes ?? 0
      ),
      minDiskFreeBytes: Math.max(
        modelConfig.minStorageGb * BYTES_PER_GB,
        DEFAULT_MIN_STORAGE_FREE_BYTES,
        callerCapabilityOptions.minDiskFreeBytes ?? 0
      ),
    };
    const capability = await evaluateDeviceCapabilities(capabilityOptions);

    if (capability.status === 'UNSUPPORTED') {
      return {
        ready: false,
        capability,
        modelConfig,
        error: capability.reasons.join('; '),
      };
    }

    const networkPolicy: NetworkDownloadPolicy = {
      isWifi: this.options.networkOptions?.isWifi ?? false,
      wifiOnly: this.options.networkOptions?.wifiOnly ?? true,
      allowCellular: this.options.networkOptions?.allowCellular ?? false,
    };

    const networkCheck = checkNetworkDownloadAllowed(networkPolicy);
    if (!networkCheck.allowed) {
      return {
        ready: false,
        capability,
        modelConfig,
        error: networkCheck.reason,
      };
    }

    return {
      ready: true,
      capability,
      modelConfig,
    };
  }
}

export interface DownloadProgress {
  totalBytesWritten: number;
  totalBytesExpectedToWrite: number;
  progressPercent: number;
}

export type DownloadProgressCallback = (progress: DownloadProgress) => void;

export interface ResumableDownloaderOptions {
  modelConfig: ModelArtifactConfig;
  destinationUri?: string;
  onProgress?: DownloadProgressCallback;
  storage?: {
    getItem: (key: string) => Promise<string | null>;
    setItem: (key: string, value: string) => Promise<void>;
    removeItem: (key: string) => Promise<void>;
  };
  createDownloadResumableFn?: (
    url: string,
    fileUri: string,
    options?: any,
    callback?: (progress: { totalBytesWritten: number; totalBytesExpectedToWrite: number }) => void,
    resumeData?: string
  ) => {
    downloadAsync: () => Promise<{ uri: string; status: number } | undefined>;
    pauseAsync: () => Promise<{ resumeData: string }>;
    resumeAsync: () => Promise<{ uri: string; status: number } | undefined>;
  };
  /** Best-effort deleter used by cancel() to remove a partially downloaded artifact. */
  deleteFileFn?: (uri: string) => Promise<void>;
}

/**
 * Manages streaming resumable downloads for large on-device model artifacts with pause/resume support.
 */
export class ResumableModelDownloader {
  private config: ModelArtifactConfig;
  private destinationUri: string;
  private onProgress?: DownloadProgressCallback;
  private storage: {
    getItem: (key: string) => Promise<string | null>;
    setItem: (key: string, value: string) => Promise<void>;
    removeItem: (key: string) => Promise<void>;
  };
  private createDownloadResumableFn: any;
  private deleteFileFn: (uri: string) => Promise<void>;
  private downloadInstance: any = null;
  private initPromise: Promise<void> | null = null;
  private isDownloading: boolean = false;
  /** Set synchronously by cancel() so a pending start() observes it before transferring. */
  private cancelRequested: boolean = false;
  /** True while a transfer has bytes on disk that a cancel() must clean up. */
  private hasPartialArtifact: boolean = false;
  /** True from the moment cancel() is called until its cleanup fully settles. */
  private cancelInProgress: boolean = false;
  private lastProgress: DownloadProgress = {
    totalBytesWritten: 0,
    totalBytesExpectedToWrite: 0,
    progressPercent: 0,
  };

  constructor(options: ResumableDownloaderOptions) {
    this.config = options.modelConfig;
    const safeFilename = sanitizeModelFilename(this.config.filename);
    this.destinationUri =
      options.destinationUri ??
      `${FileSystem.documentDirectory ?? '/data/models/'}${safeFilename}`;
    this.onProgress = options.onProgress;
    this.storage = options.storage ?? AsyncStorage;
    this.createDownloadResumableFn =
      options.createDownloadResumableFn ?? FileSystem.createDownloadResumable;
    this.deleteFileFn =
      options.deleteFileFn ??
      (async (uri: string) => {
        await FileSystem.deleteAsync(uri, { idempotent: true });
      });
  }

  get resumeKey(): string {
    return `download_resume_${this.config.modelId}`;
  }

  getProgress(): DownloadProgress {
    return this.lastProgress;
  }

  async start(): Promise<string | null> {
    if (this.isDownloading || this.cancelInProgress) {
      // Re-entrancy guard: a second start()/resume() during an in-flight
      // download would overwrite downloadInstance and run two concurrent
      // downloads to the same destination (file corruption risk). A cancel
      // that is still cleaning up also holds the gate, so its cleanup can
      // never delete a freshly started transfer.
      return null;
    }
    this.isDownloading = true;
    this.cancelRequested = false;
    this.initPromise = this.initializeDownload();
    try {
      await this.initPromise;
    } catch (err) {
      // Release the in-flight flag on init failure so a retry is not blocked.
      this.isDownloading = false;
      throw err;
    } finally {
      this.initPromise = null;
    }

    if (this.cancelRequested || !this.isDownloading) {
      // cancel() landed while initialization was pending; never begin the
      // transfer for a request the user already abandoned.
      this.isDownloading = false;
      return null;
    }

    try {
      this.hasPartialArtifact = true;
      const result = await this.downloadInstance.downloadAsync();
      // cancel()/pause() landing mid-flight revokes the run. Check
      // cancelRequested too: a transport completion that lands while cancel()
      // is awaiting pauseAsync() would otherwise be reported as success even
      // though isDownloading was already flipped to false.
      const wasRevoked = this.cancelRequested || !this.isDownloading;
      this.isDownloading = false;
      if (wasRevoked || !result || !result.uri) {
        // Paused or cancelled by caller; retain resume token in storage
        return null;
      }
      this.hasPartialArtifact = false;
      await this.storage.removeItem(this.resumeKey);
      return result.uri;
    } catch (err) {
      this.isDownloading = false;
      throw err;
    }
  }

  private async initializeDownload(): Promise<void> {
    const savedResumeData = await this.storage.getItem(this.resumeKey);

    const progressHandler = ({
      totalBytesWritten,
      totalBytesExpectedToWrite,
    }: {
      totalBytesWritten: number;
      totalBytesExpectedToWrite: number;
    }) => {
      const expected = totalBytesExpectedToWrite > 0 ? totalBytesExpectedToWrite : this.config.sizeBytes;
      const percent = expected > 0 ? Math.min(100, Math.round((totalBytesWritten / expected) * 100)) : 0;
      this.lastProgress = {
        totalBytesWritten,
        totalBytesExpectedToWrite: expected,
        progressPercent: percent,
      };
      this.onProgress?.(this.lastProgress);
    };

    this.downloadInstance = this.createDownloadResumableFn(
      this.config.downloadUrl,
      this.destinationUri,
      {},
      progressHandler,
      savedResumeData ?? undefined
    );
  }

  async pause(): Promise<string | null> {
    if (this.initPromise) {
      // Deterministically wait for download initialization instead of a fixed
      // sleep, so a pause issued during start() is never silently dropped.
      await this.initPromise.catch(() => undefined);
    }

    if (!this.downloadInstance || !this.isDownloading) {
      return null;
    }

    try {
      const snapshot = await this.downloadInstance.pauseAsync();
      if (snapshot?.resumeData) {
        await this.storage.setItem(this.resumeKey, snapshot.resumeData);
        return snapshot.resumeData;
      }
    } catch (err) {
      console.warn('[ResumableModelDownloader] Pause failed:', err);
    } finally {
      this.isDownloading = false;
    }
    return null;
  }

  async resume(): Promise<string | null> {
    if (this.isDownloading || this.cancelInProgress) {
      // Re-entrancy guard: a download (or its initialization, or a cancel
      // still cleaning up) is already in flight; a concurrent resumeAsync()
      // on the same instance is unsafe and could race the cancel's cleanup.
      return null;
    }
    if (!this.downloadInstance) {
      return this.start();
    }

    // A prior cancel() must not block this fresh resume(); clear it before
    // the run so revocation only reflects cancellations issued mid-flight.
    this.cancelRequested = false;
    this.isDownloading = true;
    try {
      this.hasPartialArtifact = true;
      const result = await this.downloadInstance.resumeAsync();
      const wasRevoked = this.cancelRequested || !this.isDownloading;
      this.isDownloading = false;
      if (wasRevoked || !result || !result.uri) {
        // Paused or cancelled by caller; retain resume token in storage
        return null;
      }
      this.hasPartialArtifact = false;
      await this.storage.removeItem(this.resumeKey);
      return result.uri;
    } catch (err) {
      this.isDownloading = false;
      throw err;
    }
  }

  async cancel(): Promise<void> {
    // Mark the gate synchronously so a concurrent start()/resume() is refused
    // for the whole of this cancellation, including cleanup. Releasing the
    // guard before cleanup finished is what allowed a fresh download to be
    // deleted by an older cancel()'s cleanup pass.
    this.cancelInProgress = true;
    this.cancelRequested = true;
    try {
      if (this.initPromise) {
        await this.initPromise.catch(() => undefined);
      }
      if (this.downloadInstance && this.isDownloading) {
        try {
          await this.downloadInstance.pauseAsync();
        } catch {
          // Ignore error on abort
        }
      }
      this.isDownloading = false;
      await this.storage.removeItem(this.resumeKey);
      // Clean up the partial artifact for the transfer this cancel revoked.
      // A fresh download can only start after cancelInProgress drops in the
      // finally below, i.e. after this delete settles — so it can never be
      // the target of this cleanup pass.
      if (this.hasPartialArtifact) {
        this.hasPartialArtifact = false;
        try {
          await this.deleteFileFn(this.destinationUri);
        } catch (err) {
          // Best-effort cleanup: a failed delete must not make cancel() throw.
          console.warn('[ResumableModelDownloader] Failed to delete partial artifact:', err);
        }
      }
    } finally {
      this.cancelInProgress = false;
    }
  }
}

export interface LocalSpecCandidate {
  name: string;
  modelId?: string;
  downloadUrl: string;
  legacyFallbackUrl?: string;
  sha256?: string;
  sizeBytes?: number;
  attributionRequired?: boolean;
  attributionText?: string;
}

export interface ResolvedModelDownloadSpec {
  downloadUrl: string;
  legacyFallbackUrl?: string;
  sha256?: string;
  sizeBytes?: number;
  attributionRequired?: boolean;
  attributionText?: string | null;
}

/**
 * Resolves the authoritative download URL, fallback URL, size, and SHA-256 for
 * a local model by consulting `/api/models/manifest` when backend credentials
 * are configured, falling back cleanly to the bundled `LOCAL_MODELS` spec.
 */
export async function resolveModelDownloadSpec(
  localSpec: LocalSpecCandidate,
  options?: {
    apiUrl?: string;
    apiKey?: string;
    fetchFn?: typeof fetch;
  }
): Promise<ResolvedModelDownloadSpec> {
  const baseUrl = options?.apiUrl?.trim().replace(/\/+$/, '');
  const apiKey = options?.apiKey?.trim();
  if (baseUrl && apiKey) {
    const manifest = await fetchRemoteModelManifest(
      `${baseUrl}/api/models/manifest`,
      options?.fetchFn ?? fetch,
      { apiKey }
    );
    const remoteEntry = manifest?.models.find(
      (entry) =>
        (localSpec.modelId && entry.modelId === localSpec.modelId) ||
        entry.name === localSpec.name
    );
    if (remoteEntry) {
      return {
        downloadUrl: remoteEntry.downloadUrl,
        legacyFallbackUrl: remoteEntry.legacyFallbackUrl ?? localSpec.legacyFallbackUrl,
        sha256: remoteEntry.sha256,
        sizeBytes: remoteEntry.sizeBytes,
        attributionRequired: remoteEntry.attributionRequired,
        attributionText: remoteEntry.attributionText,
      };
    }
  }

  return {
    downloadUrl: localSpec.downloadUrl,
    legacyFallbackUrl: localSpec.legacyFallbackUrl,
    sha256: localSpec.sha256,
    sizeBytes: localSpec.sizeBytes,
    attributionRequired: localSpec.attributionRequired,
    attributionText: localSpec.attributionText,
  };
}

export interface VerifyDownloadedArtifactArgs {
  modelUri: string;
  modelId: string;
  storageKey: string;
  actualBytes: number;
  expectedBytes?: number;
  expectedSha256?: string;
  hashProvider?: (uri: string) => Promise<string>;
}

/**
 * Enforces minimum model byte threshold, exact manifest byte size (when known),
 * and fail-closed SHA-256 verification, purging corrupt artifacts on mismatch.
 */
export async function verifyDownloadedModelArtifact({
  modelUri,
  modelId,
  storageKey,
  actualBytes,
  expectedBytes,
  expectedSha256,
  hashProvider,
}: VerifyDownloadedArtifactArgs): Promise<void> {
  const MIN_MODEL_BYTES = 10 * 1024 * 1024;
  if (actualBytes < MIN_MODEL_BYTES) {
    await FileSystem.deleteAsync(modelUri, { idempotent: true });
    throw new Error(
      `The server returned ${actualBytes} bytes instead of a model file. The repository may require authentication.`
    );
  }

  if (typeof expectedBytes === 'number' && expectedBytes > 0 && actualBytes !== expectedBytes) {
    await recoverCorruptArtifact(modelUri, modelId);
    await Promise.allSettled([
      AsyncStorage.removeItem(storageKey),
      AsyncStorage.removeItem(`${storageKey}_path`),
    ]);
    throw new Error(
      `Model size verification failed (expected ${expectedBytes} bytes, got ${actualBytes} bytes); corrupt file removed.`
    );
  }

  if (expectedSha256) {
    const valid = hashProvider
      ? await verifyArtifactIntegrity(modelUri, expectedSha256, hashProvider)
      : false;
    if (!valid) {
      await recoverCorruptArtifact(modelUri, modelId);
      await Promise.allSettled([
        AsyncStorage.removeItem(storageKey),
        AsyncStorage.removeItem(`${storageKey}_path`),
      ]);
      throw new Error(
        'Model SHA-256 checksum verification failed; corrupt file removed. Please retry download.'
      );
    }
  }
}

export interface DownloadWithFallbackArgs {
  primaryUrl: string;
  fallbackUrl?: string;
  modelUri: string;
  headers?: Record<string, string>;
  onProgress: (progress: FileSystem.DownloadProgressData) => void;
  onResumableCreated: (resumable: FileSystem.DownloadResumable | null) => void;
  isAborted: () => boolean;
}

/**
 * Downloads via `primaryUrl` and automatically falls back once to `fallbackUrl`
 * if the primary self-hosted download fails or returns a non-200 HTTP status.
 */
export async function downloadResumableWithFallback({
  primaryUrl,
  fallbackUrl,
  modelUri,
  headers = { Accept: 'application/octet-stream' },
  onProgress,
  onResumableCreated,
  isAborted,
}: DownloadWithFallbackArgs): Promise<FileSystem.FileSystemDownloadResult | undefined> {
  const runAttempt = async (url: string) => {
    const resumable = FileSystem.createDownloadResumable(url, modelUri, { headers }, onProgress);
    onResumableCreated(resumable);
    try {
      return await resumable.downloadAsync();
    } finally {
      onResumableCreated(null);
    }
  };

  let primaryError: unknown = null;
  try {
    const result = await runAttempt(primaryUrl);
    if (result && result.status === 200) {
      return result;
    }
    if (!fallbackUrl || fallbackUrl === primaryUrl || isAborted()) {
      return result;
    }
    console.warn(
      `[ModelGate] Primary download failed with status ${result?.status ?? 'unknown'}, retrying legacy fallback URL`
    );
  } catch (err) {
    if (!fallbackUrl || fallbackUrl === primaryUrl || isAborted()) {
      throw err;
    }
    primaryError = err;
    console.warn('[ModelGate] Primary download threw, retrying legacy fallback URL:', err);
  }

  if (isAborted()) {
    if (primaryError) throw primaryError;
    return undefined;
  }
  return await runAttempt(fallbackUrl);
}
