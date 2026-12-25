/**
 * Module: client/hooks/useModelDownload
 * Intent: Owns built-in local-model download/manage logic shared between app/settings/local-ai.tsx
 *   and onboarding LocalModelStep.tsx.
 * Responsibilities: downloaded-status tracking, resumable download + serialized cancel cleanup,
 *   delete/export/import, RAM load/unload, loaded-in-RAM subscription.
 * Public API: useModelDownload({ customModels, needleHasNative, isMounted }) →
 *   { downloadedModels, modelBusy, isActiveModelDownloaded, isActiveModelLoaded,
 *     handleLoadIntoRam, handleUnloadFromRam, handleDownloadModel, handleCancelDownload,
 *     handleDeleteModel, handleExportModel, handleImportModel }.
 * Invariants: Generation tokens plus serialized in-flight/cancel locks prevent overlapping
 *   transfers or delayed cancel cleanup from clobbering newer downloads; caller's isMounted
 *   guards UI-only state while progress cleanup runs unconditionally.
 * Side Effects: network downloads, AsyncStorage model markers, filesystem writes/deletes under
 *   documentDirectory/models/, Alert dialogs (unless suppressed).
 * Maintenance: Update this block when exports, invariants, side effects, or ownership change.
 */
import { useEffect, useRef, useState } from 'react';
import { Alert, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import * as DocumentPicker from 'expo-document-picker';
import { useConfigStore } from '../store/useConfigStore';
import {
  isLocalLlmDown,
  isStoredModelUsable,
  localModelStorageKey,
  getLocalModelMmprojFilename,
  LOCAL_MODELS,
  getLoadedModelName,
  subscribeLocalModelLoadedState,
  initializeLocalModel,
  unloadLocalModel,
} from '../utils/localLlm';
import {
  downloadResumableWithFallback,
  resolveModelDownloadSpec,
  sanitizeModelFilename,
  verifyDownloadedModelArtifact,
} from '../utils/modelGate';
import { hashLocalFileSha256 } from '../utils/sha256';
import type { CustomModelRecord } from '../utils/customModelStorage';

export interface UseModelDownloadArgs {
  customModels: CustomModelRecord[];
  needleHasNative: boolean;
  isMounted: { current: boolean };
}

export interface DownloadModelOptions {
  modelName?: string;
  skipCellularPrompt?: boolean;
  suppressAlerts?: boolean;
  onSuccess?: (modelName: string) => void;
  onError?: (message: string) => void;
  hashProvider?: (uri: string) => Promise<string>;
}

export interface CancelDownloadOptions {
  onlyOwned?: boolean;
}

// Module-level coordinator prevents two mounted consumers (e.g. Settings + Onboarding)
// from claiming concurrent downloads or racing metadata commits against cancel cleanup.
let nextDownloadHookInstanceId = 1;
let sharedActiveOwnerId: number | null = null;
let sharedActiveCancelPromise: Promise<void> | null = null;
let sharedActiveCommitPromise: Promise<void> | null = null;
let sharedActiveFailureCleanupPromise: Promise<void> | null = null;
let sharedActiveCancelHandler: (() => Promise<void>) | null = null;
let sharedActiveDownloadModelName: string | null = null;

const downloadedStateListeners = new Set<() => void>();
const cancelStateListeners = new Set<() => void>();

const setSharedActiveDownloadModel = (name: string | null) => {
  sharedActiveDownloadModelName = name;
  for (const listener of cancelStateListeners) {
    listener();
  }
};

const subscribeDownloadedState = (listener: () => void) => {
  downloadedStateListeners.add(listener);
  return () => {
    downloadedStateListeners.delete(listener);
  };
};

const notifyDownloadedStateChanged = () => {
  for (const listener of downloadedStateListeners) {
    listener();
  }
};

const setSharedCancelHandler = (handler: (() => Promise<void>) | null) => {
  sharedActiveCancelHandler = handler;
  for (const listener of cancelStateListeners) {
    listener();
  }
};

const buildStoredModelUri = (filename: string): string =>
  `${FileSystem.documentDirectory}models/${sanitizeModelFilename(filename)}`;

export function useModelDownload({ customModels, needleHasNative, isMounted }: UseModelDownloadArgs) {
  const localModelName = useConfigStore((s) => s.localModelName);
  const setLocalModelDownloadProgress = useConfigStore((s) => s.setLocalModelDownloadProgress);
  const wifiOnlyDownload = useConfigStore((s) => s.wifiOnlyDownload);
  const connectionMode = useConfigStore((s) => s.connectionMode);
  const setConnectionMode = useConfigStore((s) => s.setConnectionMode);
  const isLocalMode = connectionMode === 'local';

  const [downloadedModels, setDownloadedModels] = useState<Record<string, boolean>>({});
  const [loadedModelName, setLoadedModelName] = useState<string | null>(getLoadedModelName());
  const [modelBusy, setModelBusy] = useState(false);
  const [ownsActiveDownload, setOwnsActiveDownload] = useState(false);
  const [hasSharedCancelHandler, setHasSharedCancelHandler] = useState(
    () => sharedActiveCancelHandler !== null
  );
  const [activeDownloadModelName, setActiveDownloadModelName] = useState<string | null>(
    () => sharedActiveDownloadModelName
  );
  // Active built-in model DownloadResumable so Cancel can pauseAsync + clean up.
  const downloadResumableRef = useRef<any>(null);
  // CodeReview #234: suppresses the erroneous 'Download Failed' alert when the
  // user cancels — the pauseAsync rejection / aborted downloadAsync surfaces
  // through the same catch path as a real network failure.
  const isCancelledRef = useRef(false);
  const downloadGenerationRef = useRef(0);
  const activeDownloadModelRef = useRef<string | null>(null);
  const transferCommittedRef = useRef(false);
  const hasOwnedDownloadRef = useRef(false);
  const hookInstanceIdRef = useRef(0);
  if (hookInstanceIdRef.current === 0) {
    hookInstanceIdRef.current = nextDownloadHookInstanceId++;
  }

  const setOwnership = (owned: boolean) => {
    hasOwnedDownloadRef.current = owned;
    if (isMounted.current) {
      setOwnsActiveDownload(owned);
    }
  };

  // Keep the "loaded in RAM" badge in sync with the engine's actual state.
  useEffect(() => {
    const unsubscribe = subscribeLocalModelLoadedState(() => {
      if (isMounted.current) {
        setLoadedModelName(getLoadedModelName());
      }
    });
    setLoadedModelName(getLoadedModelName());
    return unsubscribe;
  }, [isMounted]);

  // Keep downloaded status and cross-screen cancel availability synchronized across mounted hooks.
  useEffect(() => {
    const updateCancelAvailability = () => {
      if (isMounted.current) {
        setHasSharedCancelHandler(sharedActiveCancelHandler !== null);
        setActiveDownloadModelName(sharedActiveDownloadModelName);
      }
    };
    cancelStateListeners.add(updateCancelAvailability);
    updateCancelAvailability();
    return () => {
      cancelStateListeners.delete(updateCancelAvailability);
    };
  }, [isMounted]);

  // Check downloaded status of models on focus/load and when localModelName or any download commits
  useEffect(() => {
    let cancelled = false;

    const checkDownloaded = async () => {
      try {
        const statuses = await Promise.all(
          LOCAL_MODELS.map(async (m) => {
            const key = localModelStorageKey(m.name);
            const [flag, path] = await Promise.all([
              AsyncStorage.getItem(key),
              AsyncStorage.getItem(`${key}_path`),
            ]);
            return isStoredModelUsable(m, flag, path);
          })
        );
        if (cancelled || !isMounted.current) return;
        setDownloadedModels(
          LOCAL_MODELS.reduce<Record<string, boolean>>((acc, model, idx) => {
            acc[model.name] = statuses[idx];
            return acc;
          }, {})
        );
      } catch (err) {
        console.warn('[local-ai] Failed to read downloaded model status:', err);
      }
    };

    checkDownloaded();
    const unsubscribe = subscribeDownloadedState(() => {
      if (!cancelled && isMounted.current) {
        void checkDownloaded();
      }
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [localModelName, isMounted]);

  const isActiveModelDownloaded = !!downloadedModels[localModelName];
  const isActiveModelLoaded = loadedModelName === localModelName;

  const handleLoadIntoRam = async () => {
    if (isLocalLlmDown) {
      Alert.alert('Local Model Down', 'The local LLM is currently down/unavailable.');
      return;
    }
    // Wayfinder #230 / #232: block-with-warning on mock Needle runtime (never silent mock).
    // CodeReview #234: gate covers every built-in Needle row (format cact:
    // Needle-3 (20-layer)) AND any custom .cact model
    // (custom .cact models run through the Needle engine, so they bypass silently otherwise).
    const isNeedleModel =
      LOCAL_MODELS.find((m) => m.name === localModelName)?.format === 'cact' ||
      customModels.find((m) => m.name === localModelName)?.format === 'cact';
    if (isNeedleModel && !needleHasNative) {
      Alert.alert(
        'Needle Engine Unavailable',
        'The Needle native library is not packaged in this build (mock fallback stub is active). On-device Needle inference is blocked. Use a dev build with the Needle native module.'
      );
      return;
    }
    if (!isActiveModelDownloaded) {
      Alert.alert('Not Downloaded', `Download ${localModelName} first before loading it into RAM.`);
      return;
    }
    if (modelBusy) return;
    setModelBusy(true);
    try {
      await initializeLocalModel(true);
    } catch (err: any) {
      Alert.alert('Load Failed', err?.message || 'The model could not be loaded.');
    } finally {
      if (isMounted.current) setModelBusy(false);
    }
  };

  const handleUnloadFromRam = async () => {
    if (modelBusy) return;
    setModelBusy(true);
    try {
      await unloadLocalModel();
    } catch (err: any) {
      Alert.alert('Unload Failed', err?.message || 'The model could not be unloaded.');
    } finally {
      if (isMounted.current) setModelBusy(false);
    }
  };

  const handleDownloadModel = async (options?: DownloadModelOptions) => {
    const targetModelName = options?.modelName ?? localModelName;

    const reportError = (title: string, message: string) => {
      options?.onError?.(message);
      if (!options?.suppressAlerts) {
        Alert.alert(title, message);
      }
    };

    if (Platform.OS === 'web') {
      reportError('Unavailable on Web', 'On-device GGUF model downloads require the native Android or iOS app.');
      return;
    }

    if (
      sharedActiveOwnerId !== null ||
      sharedActiveCancelPromise !== null ||
      sharedActiveCommitPromise !== null ||
      sharedActiveFailureCleanupPromise !== null
    ) {
      return;
    }
    const instanceId = hookInstanceIdRef.current;
    const ownerCancel = () => executeOwnedCancel();
    sharedActiveOwnerId = instanceId;
    setSharedCancelHandler(ownerCancel);
    setOwnership(true);

    const generation = ++downloadGenerationRef.current;
    isCancelledRef.current = false;
    transferCommittedRef.current = false;
    let deferredCellularPrompt = false;
    const releaseOwnershipIfIdle = () => {
      if (sharedActiveCancelPromise === null && downloadGenerationRef.current === generation) {
        if (sharedActiveOwnerId === instanceId) sharedActiveOwnerId = null;
        if (sharedActiveCancelHandler === ownerCancel) setSharedCancelHandler(null);
        setOwnership(false);
      }
    };
    try {
      if (isLocalLlmDown) {
        reportError('Local Model Down', 'The local LLM is currently down/unavailable.');
        return;
      }

      const selectedModel = LOCAL_MODELS.find((m) => m.name === targetModelName);
      if (!selectedModel) {
        reportError('Error', 'Selected model not found.');
        return;
      }

      // Check space (including any companion mmproj multimodal projector)
      try {
        const freeBytes = await FileSystem.getFreeDiskStorageAsync();
        if (downloadGenerationRef.current !== generation || isCancelledRef.current) return;
        const freeGB = freeBytes / (1024 * 1024 * 1024);
        const totalExpectedBytes =
          (selectedModel.sizeBytes ?? 0) + (selectedModel.mmprojSizeBytes ?? 0);
        const sizeMatch = selectedModel.size.match(/([\d.]+)/);
        const requiredSpace =
          totalExpectedBytes > 0
            ? (totalExpectedBytes / (1024 * 1024 * 1024)) * 1.2
            : sizeMatch
            ? parseFloat(sizeMatch[1]) * 1.2
            : 2.0;

        if (freeGB < requiredSpace) {
          reportError(
            'Low Storage Space',
            `You need at least ${requiredSpace.toFixed(1)}GB free space to download the ${targetModelName} model.`
          );
          return;
        }
      } catch (err) {
        console.warn('Failed to verify free space:', err);
      }
      if (downloadGenerationRef.current !== generation || isCancelledRef.current) return;

      const downloadModel = async () => {
        if (downloadGenerationRef.current !== generation || isCancelledRef.current || !isMounted.current) {
          return;
        }
        activeDownloadModelRef.current = targetModelName;
        setSharedActiveDownloadModel(targetModelName);
        const modelDir = `${FileSystem.documentDirectory}models/`;
        let modelUri = '';
        let mmprojUri: string | null = null;

        try {
          modelUri = buildStoredModelUri(selectedModel.filename);
          const mmprojFilename = getLocalModelMmprojFilename(selectedModel);
          mmprojUri = mmprojFilename ? buildStoredModelUri(mmprojFilename) : null;
          const dirInfo = await FileSystem.getInfoAsync(modelDir);
          if (!dirInfo.exists) {
            await FileSystem.makeDirectoryAsync(modelDir, { intermediates: true });
          }
          if (downloadGenerationRef.current !== generation || isCancelledRef.current || !isMounted.current) {
            return;
          }

          setLocalModelDownloadProgress(0);

          const { apiUrl, apiKey } = useConfigStore.getState();
          const resolvedSpec =
            apiUrl?.trim() && apiKey?.trim()
              ? await resolveModelDownloadSpec(selectedModel, { apiUrl, apiKey })
              : {
                  downloadUrl: selectedModel.downloadUrl,
                  legacyFallbackUrl: selectedModel.legacyFallbackUrl,
                  sha256: selectedModel.sha256,
                  sizeBytes: selectedModel.sizeBytes,
                };
          if (downloadGenerationRef.current !== generation || isCancelledRef.current || !isMounted.current) {
            return;
          }

          const result = await downloadResumableWithFallback({
            primaryUrl: resolvedSpec.downloadUrl,
            fallbackUrl: resolvedSpec.legacyFallbackUrl,
            modelUri,
            headers: { Accept: 'application/octet-stream' },
            onProgress: (downloadProgress) => {
              const { totalBytesWritten, totalBytesExpectedToWrite } = downloadProgress;
              if (
                downloadGenerationRef.current !== generation ||
                !isMounted.current ||
                totalBytesExpectedToWrite <= 0
              ) {
                return;
              }
              const progress = Math.min(
                100,
                Math.round((totalBytesWritten / totalBytesExpectedToWrite) * 100)
              );
              setLocalModelDownloadProgress(progress);
            },
            onResumableCreated: (resumable) => {
              downloadResumableRef.current = resumable;
            },
            isAborted: () => downloadGenerationRef.current !== generation || isCancelledRef.current,
          });
          if (downloadGenerationRef.current !== generation) {
            return;
          }
          downloadResumableRef.current = null;

          // CodeReview #234: user-cancelled — skip success handling AND the
          // 'Download Failed' alert; progress already reset by handleCancelDownload.
          if (isCancelledRef.current) {
            isCancelledRef.current = false;
            setSharedActiveDownloadModel(null);
            setLocalModelDownloadProgress(null);
            return;
          }

          if (result && result.status === 200) {
            const info = await FileSystem.getInfoAsync(modelUri);
            if (downloadGenerationRef.current !== generation || isCancelledRef.current) return;
            const bytes = info.exists && 'size' in info ? (info.size as number) : 0;
            const storageKey = localModelStorageKey(targetModelName);
            await verifyDownloadedModelArtifact({
              modelUri,
              modelId: selectedModel.modelId ?? targetModelName,
              storageKey,
              actualBytes: bytes,
              expectedBytes: resolvedSpec.sizeBytes,
              expectedSha256: resolvedSpec.sha256,
              hashProvider: options?.hashProvider ?? hashLocalFileSha256,
            });
            if (downloadGenerationRef.current !== generation || isCancelledRef.current) return;

            if (selectedModel.mmprojUrl && mmprojUri) {
              setLocalModelDownloadProgress(0);
              const mmprojResult = await downloadResumableWithFallback({
                primaryUrl: selectedModel.mmprojUrl,
                modelUri: mmprojUri,
                headers: { Accept: 'application/octet-stream' },
                onProgress: (downloadProgress) => {
                  const { totalBytesWritten, totalBytesExpectedToWrite } = downloadProgress;
                  if (
                    downloadGenerationRef.current !== generation ||
                    !isMounted.current ||
                    totalBytesExpectedToWrite <= 0
                  ) {
                    return;
                  }
                  const progress = Math.min(
                    100,
                    Math.round((totalBytesWritten / totalBytesExpectedToWrite) * 100)
                  );
                  setLocalModelDownloadProgress(progress);
                },
                onResumableCreated: (resumable) => {
                  downloadResumableRef.current = resumable;
                },
                isAborted: () => downloadGenerationRef.current !== generation || isCancelledRef.current,
              });
              if (downloadGenerationRef.current !== generation) {
                return;
              }
              downloadResumableRef.current = null;
              if (isCancelledRef.current) {
                isCancelledRef.current = false;
                setSharedActiveDownloadModel(null);
                setLocalModelDownloadProgress(null);
                return;
              }
              if (!mmprojResult || mmprojResult.status !== 200) {
                const status = mmprojResult?.status ?? 'unknown';
                throw new Error(
                  `Companion projector (mmproj) download failed with status ${status}.`
                );
              }
              const mmprojInfo = await FileSystem.getInfoAsync(mmprojUri);
              if (downloadGenerationRef.current !== generation || isCancelledRef.current) return;
              const mmprojBytes =
                mmprojInfo.exists && 'size' in mmprojInfo ? (mmprojInfo.size as number) : 0;
              await verifyDownloadedModelArtifact({
                modelUri: mmprojUri,
                modelId: `${selectedModel.modelId ?? targetModelName}_mmproj`,
                storageKey: `${storageKey}_mmproj`,
                actualBytes: mmprojBytes,
                expectedBytes: selectedModel.mmprojSizeBytes,
                expectedSha256: selectedModel.mmprojSha256,
                hashProvider: options?.hashProvider ?? hashLocalFileSha256,
              });
              if (downloadGenerationRef.current !== generation || isCancelledRef.current) return;
            }

            let committed = false;
            const commitPromise = (async () => {
              if (downloadGenerationRef.current !== generation || isCancelledRef.current) {
                return;
              }
              const writes: Promise<void>[] = [
                AsyncStorage.setItem(storageKey, 'true'),
                AsyncStorage.setItem(`${storageKey}_path`, modelUri),
              ];
              if (mmprojUri) {
                writes.push(AsyncStorage.setItem(`${storageKey}_mmproj_path`, mmprojUri));
              }
              await Promise.all(writes);
              if (downloadGenerationRef.current !== generation || isCancelledRef.current) {
                await Promise.all([
                  AsyncStorage.removeItem(storageKey),
                  AsyncStorage.removeItem(`${storageKey}_path`),
                  AsyncStorage.removeItem(`${storageKey}_mmproj_path`),
                ]);
                for (const uri of mmprojUri ? [modelUri, mmprojUri] : [modelUri]) {
                  const partial = await FileSystem.getInfoAsync(uri);
                  if (partial.exists) {
                    await FileSystem.deleteAsync(uri, { idempotent: true });
                  }
                }
                return;
              }
              committed = true;
              transferCommittedRef.current = true;
              activeDownloadModelRef.current = null;
              setSharedActiveDownloadModel(null);
              setLocalModelDownloadProgress(null);
            })();
            sharedActiveCommitPromise = commitPromise;
            try {
              await commitPromise;
            } finally {
              if (sharedActiveCommitPromise === commitPromise) {
                sharedActiveCommitPromise = null;
              }
            }
            if (!committed) return;

            notifyDownloadedStateChanged();
            if (isMounted.current) {
              setDownloadedModels((prev) => ({ ...prev, [targetModelName]: true }));
            }
            options?.onSuccess?.(targetModelName);
            if (!options?.suppressAlerts) {
              Alert.alert('Download Complete', `${targetModelName} model downloaded and ready for offline inference.`);
            }
          } else {
            const status = result?.status ?? 'unknown';
            const reason =
              status === 401 || status === 403
                ? 'the model repository requires authentication or accepting a license'
                : status === 404
                ? 'the model file no longer exists at that URL'
                : `the server responded with status ${status}`;
            throw new Error(`Download refused because ${reason}.`);
          }
        } catch (downloadError: any) {
          if (downloadGenerationRef.current !== generation) {
            return;
          }
          console.error('[handleDownloadModel] Download failed:', downloadError);
          downloadResumableRef.current = null;
          // CodeReview #234: pauseAsync/abort during cancel rejects here — not a
          // real failure, so reset progress silently without the alert.
          if (isCancelledRef.current) {
            isCancelledRef.current = false;
            setSharedActiveDownloadModel(null);
            setLocalModelDownloadProgress(null);
            return;
          }
          const failureCleanupPromise = (async () => {
            try {
              const uris = [
                ...(modelUri ? [modelUri] : []),
                ...(mmprojUri ? [mmprojUri] : []),
              ];
              for (const uri of uris) {
                const partial = await FileSystem.getInfoAsync(uri);
                if (partial.exists && downloadGenerationRef.current === generation) {
                  await FileSystem.deleteAsync(uri, { idempotent: true });
                }
              }
            } catch (cleanupError) {
              console.warn('[handleDownloadModel] Failed to clean up partial file:', cleanupError);
            }
          })();
          if (downloadGenerationRef.current === generation) {
            sharedActiveFailureCleanupPromise = failureCleanupPromise;
          }
          try {
            await failureCleanupPromise;
          } finally {
            if (sharedActiveFailureCleanupPromise === failureCleanupPromise) {
              sharedActiveFailureCleanupPromise = null;
            }
          }
          if (downloadGenerationRef.current === generation) {
            activeDownloadModelRef.current = null;
            setSharedActiveDownloadModel(null);
            setLocalModelDownloadProgress(null);
            reportError(
              'Download Failed',
              `Failed to download ${targetModelName}: ${downloadError.message || 'Network error'}. Please check your connection and try again.`
            );
          }
        }
      };

      if (wifiOnlyDownload && !options?.skipCellularPrompt) {
        deferredCellularPrompt = true;
        Alert.alert(
          'Confirm Cellular Download',
          `You are on a cellular connection. Continuing will download ${selectedModel.size} (${selectedModel.filename}). Proceed?`,
          [
            {
              text: 'Cancel',
              style: 'cancel',
              onPress: releaseOwnershipIfIdle,
            },
            {
              text: 'Download',
              onPress: () => {
                if (sharedActiveCancelPromise !== null || downloadGenerationRef.current !== generation) {
                  releaseOwnershipIfIdle();
                  return;
                }
                void downloadModel().finally(releaseOwnershipIfIdle);
              },
            },
          ],
          {
            cancelable: true,
            onDismiss: releaseOwnershipIfIdle,
          }
        );
      } else {
        await downloadModel();
      }
    } finally {
      if (!deferredCellularPrompt) {
        releaseOwnershipIfIdle();
      }
    }
  };

  const executeOwnedCancel = async () => {
    const instanceId = hookInstanceIdRef.current;
    if (sharedActiveCancelPromise) {
      await sharedActiveCancelPromise;
      return;
    }

    const cancelGen = ++downloadGenerationRef.current;
    const cancelTargetName = activeDownloadModelRef.current;
    const hadActiveTransfer = cancelTargetName !== null;
    isCancelledRef.current = true;
    const resumable = downloadResumableRef.current;
    downloadResumableRef.current = null;

    let cancelPromise!: Promise<void>;
    const runCancel = async () => {
      // Yield once so cancelPromise and sharedActiveCancelPromise are initialized before finally runs.
      await Promise.resolve();
      try {
        if (sharedActiveCommitPromise) {
          await sharedActiveCommitPromise;
        }
        // If commit already completed atomically before cancellation took effect, keep completed model/records intact.
        if (transferCommittedRef.current) {
          return;
        }
        activeDownloadModelRef.current = null;
        setSharedActiveDownloadModel(null);
        if (resumable) {
          try {
            await resumable.pauseAsync();
          } catch {
            // Ignore pause failure during cancel (mirrors cancelCustomModelDownload).
          }
        }
        if (sharedActiveFailureCleanupPromise) {
          await sharedActiveFailureCleanupPromise;
        }
        if (hadActiveTransfer && cancelTargetName) {
          try {
            const selectedModel = LOCAL_MODELS.find((m) => m.name === cancelTargetName);
            const storageKey = localModelStorageKey(cancelTargetName);
            await Promise.all([
              AsyncStorage.removeItem(storageKey),
              AsyncStorage.removeItem(`${storageKey}_path`),
              AsyncStorage.removeItem(`${storageKey}_mmproj_path`),
            ]);
            if (selectedModel) {
              const mmprojFilename = getLocalModelMmprojFilename(selectedModel);
              const uris = [buildStoredModelUri(selectedModel.filename)];
              if (mmprojFilename) {
                uris.push(buildStoredModelUri(mmprojFilename));
              }
              for (const uri of uris) {
                const partial = await FileSystem.getInfoAsync(uri);
                if (partial.exists) {
                  await FileSystem.deleteAsync(uri, { idempotent: true });
                }
              }
            }
          } catch (err) {
            console.warn('[handleCancelDownload] Failed to clean up partial file:', err);
          }
        }
      } finally {
        if (sharedActiveCancelPromise === cancelPromise) {
          sharedActiveCancelPromise = null;
        }
        if (downloadGenerationRef.current === cancelGen) {
          if (sharedActiveOwnerId === instanceId) {
            sharedActiveOwnerId = null;
          }
          setSharedCancelHandler(null);
          setOwnership(false);
          if (hadActiveTransfer && !transferCommittedRef.current) {
            setLocalModelDownloadProgress(null);
          }
        }
      }
    };

    cancelPromise = runCancel();
    sharedActiveCancelPromise = cancelPromise;
    await cancelPromise;
  };

  // Spec #174 cancel flow: pause the resumable, clean up uncommitted partial artifacts, reset progress.
  // Route unowned explicit cancels to the active transfer owner, while unmount/blur passes onlyOwned.
  const handleCancelDownload = async (options?: CancelDownloadOptions) => {
    const instanceId = hookInstanceIdRef.current;
    const isOwner = hasOwnedDownloadRef.current || sharedActiveOwnerId === instanceId;
    if (!isOwner) {
      if (!options?.onlyOwned) {
        if (sharedActiveCancelHandler) {
          await sharedActiveCancelHandler();
        } else if (sharedActiveCancelPromise) {
          await sharedActiveCancelPromise;
        }
      }
      return;
    }
    await executeOwnedCancel();
  };

  const handleDeleteModel = (modelNameOverride?: string) => {
    const targetModelName =
      typeof modelNameOverride === 'string' ? modelNameOverride : localModelName;
    Alert.alert(
      'Delete Model',
      `Are you sure you want to delete the downloaded ${targetModelName} model file?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            try {
              const selectedModel = LOCAL_MODELS.find((m) => m.name === targetModelName);
              if (selectedModel) {
                const mmprojFilename = getLocalModelMmprojFilename(selectedModel);
                const uris = [buildStoredModelUri(selectedModel.filename)];
                if (mmprojFilename) {
                  uris.push(buildStoredModelUri(mmprojFilename));
                }
                for (const uri of uris) {
                  const fileInfo = await FileSystem.getInfoAsync(uri);
                  if (fileInfo.exists) {
                    await FileSystem.deleteAsync(uri);
                  }
                }
              }
              await AsyncStorage.removeItem(localModelStorageKey(targetModelName));
              await AsyncStorage.removeItem(`${localModelStorageKey(targetModelName)}_path`);
              await AsyncStorage.removeItem(`${localModelStorageKey(targetModelName)}_mmproj_path`);
            } catch (err) {
              console.warn('[handleDeleteModel] Failed to delete model file:', err);
            }
            notifyDownloadedStateChanged();
            if (isMounted.current) {
              setDownloadedModels((prev) => ({ ...prev, [targetModelName]: false }));
            }
            Alert.alert('Model Deleted', `${targetModelName} has been removed from storage.`);
            if (isLocalMode && targetModelName === localModelName) {
              const fallback = useConfigStore.getState().cloudApiKeys?.[useConfigStore.getState().activeCloudProvider || 'gemini']
                ? 'cloud'
                : 'server';
              setConnectionMode(fallback);
            }
          },
        },
      ]
    );
  };

  const handleExportModel = async () => {
    const selectedModel = LOCAL_MODELS.find((m) => m.name === localModelName);
    if (!selectedModel) {
      Alert.alert('Error', 'Selected model not found.');
      return;
    }

    try {
      const modelUri = buildStoredModelUri(selectedModel.filename);
      const fileInfo = await FileSystem.getInfoAsync(modelUri);
      if (!fileInfo.exists) {
        Alert.alert('File Not Found', 'The model file could not be found in internal storage.');
        return;
      }

      const canShare = await Sharing.isAvailableAsync();
      if (!canShare) {
        Alert.alert('Export Not Supported', 'Sharing is not available on this device.');
        return;
      }

      await Sharing.shareAsync(modelUri, {
        dialogTitle: `Export ${selectedModel.name}`,
        mimeType: 'application/octet-stream',
      });
    } catch (err: any) {
      console.error('Export failed:', err);
      Alert.alert('Export Failed', err?.message || 'Failed to export model.');
    }
  };

  const handleImportModel = async (modelNameOverride?: string) => {
    if (isLocalLlmDown) {
      Alert.alert('Local Model Down', 'The local LLM is currently down/unavailable.');
      return;
    }

    const targetModelName =
      typeof modelNameOverride === 'string' ? modelNameOverride : localModelName;
    const selectedModel = LOCAL_MODELS.find((m) => m.name === targetModelName);
    if (!selectedModel) {
      Alert.alert('Error', 'Selected model not found.');
      return;
    }

    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: '*/*',
        copyToCacheDirectory: true,
      });

      if (result.canceled || !result.assets || result.assets.length === 0) {
        return;
      }

      const asset = result.assets[0];
      const pickedUri = asset.uri;
      const pickedName = asset.name;

      const isValidExtension = pickedName.toLowerCase().endsWith(`.${selectedModel.format}`);

      if (!isValidExtension) {
        Alert.alert(
          'Invalid File Format',
          `The selected file "${pickedName}" does not match the expected format for "${selectedModel.name}" (needs to be a .${selectedModel.format} file).`
        );
        return;
      }

      if (pickedName.toLowerCase() !== selectedModel.filename.toLowerCase()) {
        Alert.alert(
          'Filename Mismatch',
          `The file is named "${pickedName}", but the app expects "${selectedModel.filename}". The file will be imported and renamed to match the expected name to prevent configuration errors. Proceed?`,
          [
            { text: 'Cancel', style: 'cancel' },
            {
              text: 'Import',
              onPress: () => copyAndSaveImport(pickedUri, selectedModel),
            },
          ]
        );
      } else {
        await copyAndSaveImport(pickedUri, selectedModel);
      }
    } catch (err: any) {
      console.error('Import failed:', err);
      Alert.alert('Import Failed', err?.message || 'Failed to import model.');
    }
  };

  const copyAndSaveImport = async (pickedUri: string, selectedModel: typeof LOCAL_MODELS[0]) => {
    const modelDir = `${FileSystem.documentDirectory}models/`;

    try {
      const modelUri = buildStoredModelUri(selectedModel.filename);
      setModelBusy(true);

      const dirInfo = await FileSystem.getInfoAsync(modelDir);
      if (!dirInfo.exists) {
        await FileSystem.makeDirectoryAsync(modelDir, { intermediates: true });
      }

      await FileSystem.copyAsync({
        from: pickedUri,
        to: modelUri,
      });

      const fileInfo = await FileSystem.getInfoAsync(modelUri);
      if (!fileInfo.exists) {
        throw new Error('Copied file could not be verified on disk.');
      }

      await AsyncStorage.setItem(localModelStorageKey(selectedModel.name), 'true');
      await AsyncStorage.setItem(`${localModelStorageKey(selectedModel.name)}_path`, modelUri);

      notifyDownloadedStateChanged();
      if (isMounted.current) {
        setDownloadedModels((prev) => ({ ...prev, [selectedModel.name]: true }));
      }

      Alert.alert('Import Complete', `"${selectedModel.name}" has been successfully imported and is ready to use!`);
    } catch (err: any) {
      console.error('Copy failed:', err);
      Alert.alert('Import Failed', `Failed to copy model file: ${err.message}`);
    } finally {
      if (isMounted.current) {
        setModelBusy(false);
      }
    }
  };

  return {
    downloadedModels,
    modelBusy,
    ownsActiveDownload,
    canCancelActiveDownload: ownsActiveDownload || hasSharedCancelHandler,
    activeDownloadModelName,
    isActiveModelDownloaded,
    isActiveModelLoaded,
    handleLoadIntoRam,
    handleUnloadFromRam,
    handleDownloadModel,
    handleCancelDownload,
    handleDeleteModel,
    handleExportModel,
    handleImportModel,
  };
}

export default useModelDownload;
