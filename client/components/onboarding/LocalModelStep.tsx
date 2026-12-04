import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useConfigStore, selectIsRecommendationApplied } from '../../store/useConfigStore';
import { LOCAL_MODELS } from '../../utils/localLlm';
import {
  getModelStatusForRam,
  getOptimalSettingsForRam,
  type GpuVendor,
} from '../../utils/ramDetection';
import { useModelDownload } from '../../hooks/useModelDownload';
import { DeviceCapabilityCard } from '../ui/DeviceCapabilityCard';
import { RecommendationBanner } from '../ui/RecommendationBanner';
import NeedleModule from '../../modules/needle';
import { DEFAULT_ELEVATION } from '../../utils/elevation';
import { FONT_SIZES } from '../../utils/theme';

export interface LocalModelStepContinueOptions {
  supersededRecommendation?: boolean;
}

export interface LocalModelStepProps {
  isReplay: boolean;
  detectedRamBytes: number | null;
  gpuVendor: GpuVendor | null;
  freeStorageBytes: number | null;
  onContinue: (selectedModelName?: string, options?: LocalModelStepContinueOptions) => void;
  onBack?: () => void;
}

const STARTER_MODEL_NAMES = [
  'SmolLM 135M',
  'Qwen2.5 0.5B',
  'TinyLlama 1.1B',
  'Qwen2.5 1.5B (GGUF)',
  'DeepSeek-R1 1.5B (GGUF)',
];

/**
 * Compulsory Stage 3 onboarding step: download at least one local model on native,
 * or confirm web runtime where expo-file-system downloads are unavailable.
 */
export function LocalModelStep({
  isReplay,
  detectedRamBytes,
  gpuVendor,
  freeStorageBytes,
  onContinue,
  onBack,
}: LocalModelStepProps) {
  const isMounted = useRef(true);
  const localModelName = useConfigStore((s) => s.localModelName);
  const setLocalModelName = useConfigStore((s) => s.setLocalModelName);
  const applyModelSettings = useConfigStore((s) => s.applyModelSettings);
  const localModelDownloadProgress = useConfigStore((s) => s.localModelDownloadProgress);
  const wifiOnlyDownload = useConfigStore((s) => s.wifiOnlyDownload);
  const gpuBackendPreference = useConfigStore((s) => s.gpuBackendPreference);
  const acceptRecommendedConfig = useConfigStore((s) => s.acceptRecommendedConfig);
  const isRecommendationApplied = useConfigStore(selectIsRecommendationApplied);

  const [draftModelName, setDraftModelName] = useState(localModelName);
  const [draftModelTouched, setDraftModelTouched] = useState(false);
  const [draftRecApplied, setDraftRecApplied] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [webRuntimeConfirmed, setWebRuntimeConfirmed] = useState(false);
  const [pendingCellularConfirm, setPendingCellularConfirm] = useState(false);

  const activeSelection = isReplay ? draftModelName : localModelName;

  const needleHasNative =
    typeof NeedleModule?.hasNativeLibrary === 'function' ? NeedleModule.hasNativeLibrary() : false;

  const { downloadedModels, ownsActiveDownload, handleDownloadModel, handleCancelDownload } = useModelDownload({
    customModels: [],
    needleHasNative,
    isMounted,
  });

  const cancelDownloadRef = useRef(handleCancelDownload);
  const isDownloading = localModelDownloadProgress !== null;

  useEffect(() => {
    cancelDownloadRef.current = handleCancelDownload;
  });

  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
      void cancelDownloadRef.current({ onlyOwned: true });
    };
  }, []);

  const starterModels = useMemo(() => {
    const base = LOCAL_MODELS.filter((m) => STARTER_MODEL_NAMES.includes(m.name));
    const current = LOCAL_MODELS.find((m) => m.name === activeSelection);
    if (current && !base.some((m) => m.name === current.name)) {
      return [current, ...base];
    }
    return base;
  }, [activeSelection]);

  const downloadedModelNames = LOCAL_MODELS.filter((m) => downloadedModels[m.name]).map((m) => m.name);
  const hasAnyDownloadedModel = downloadedModelNames.length > 0;
  const isWeb = Platform.OS === 'web';

  const selectedSpec = LOCAL_MODELS.find((m) => m.name === activeSelection) ?? null;
  const isCustomActiveModel = selectedSpec === null;
  const isSelectedDownloaded = selectedSpec ? !!downloadedModels[selectedSpec.name] : false;
  const selectionReady = isCustomActiveModel || isSelectedDownloaded;
  const canContinue = isReplay || selectionReady || (isWeb && webRuntimeConfirmed);

  const handleSelectModel = (name: string) => {
    setDownloadError(null);
    setPendingCellularConfirm(false);
    setDraftModelTouched(true);
    setDraftRecApplied(false);
    if (isReplay) {
      setDraftModelName(name);
    } else {
      setLocalModelName(name);
    }
  };

  const handleApplyRecommendation = () => {
    if (isDownloading) return;
    if (typeof detectedRamBytes !== 'number' || !Number.isFinite(detectedRamBytes) || detectedRamBytes <= 0) {
      return;
    }
    setPendingCellularConfirm(false);
    setDraftModelTouched(false);
    if (isReplay) {
      const rec = getOptimalSettingsForRam(detectedRamBytes);
      setDraftModelName(rec.modelName);
      setDraftRecApplied(true);
    } else {
      acceptRecommendedConfig();
    }
  };

  const handleTriggerDownload = async () => {
    if (!selectedSpec) {
      setDownloadError(`Custom model "${activeSelection}" cannot be re-downloaded here.`);
      return;
    }
    if (wifiOnlyDownload && !pendingCellularConfirm) {
      setDownloadError(null);
      setPendingCellularConfirm(true);
      return;
    }
    setPendingCellularConfirm(false);
    setDownloadError(null);
    await handleDownloadModel({
      modelName: activeSelection,
      skipCellularPrompt: true,
      suppressAlerts: true,
      onSuccess: () => {
        if (isMounted.current) {
          setDownloadError(null);
        }
      },
      onError: (msg) => {
        if (isMounted.current) {
          setDownloadError(msg);
        }
      },
    });
  };

  const handleBackPress = () => {
    void cancelDownloadRef.current({ onlyOwned: true });
    onBack?.();
  };

  const handleContinuePress = () => {
    let chosenModel = activeSelection;
    const hasCustomModelSelection = Boolean(isReplay && !draftRecApplied && (draftModelTouched || draftModelName !== localModelName));
    if (isReplay) {
      if (draftRecApplied && typeof detectedRamBytes === 'number' && Number.isFinite(detectedRamBytes) && detectedRamBytes > 0) {
        acceptRecommendedConfig();
        chosenModel = getOptimalSettingsForRam(detectedRamBytes).modelName;
      } else if (hasCustomModelSelection) {
        applyModelSettings(draftModelName);
      }
    }
    const hasExplicitChoice = !isReplay || draftRecApplied || hasCustomModelSelection;
    onContinue(hasExplicitChoice ? chosenModel : undefined, {
      supersededRecommendation: hasCustomModelSelection,
    });
  };

  return (
    <View style={styles.container}>
      {onBack ? (
        <Pressable
          onPress={handleBackPress}
          accessibilityRole="button"
          accessibilityLabel="Back to connection setup"
          style={styles.backButton}
        >
          <Text style={styles.backButtonText}>‹ Back</Text>
        </Pressable>
      ) : null}

      <DeviceCapabilityCard
        compact
        surface="light"
        ramBytes={detectedRamBytes}
        gpuVendor={gpuVendor}
        gpuBackendPreference={gpuBackendPreference}
        modelName={activeSelection}
        freeStorageBytes={freeStorageBytes}
      />

      <RecommendationBanner
        surface="light"
        ramBytes={detectedRamBytes}
        disabled={isDownloading}
        isApplied={
          isReplay
            ? draftRecApplied || (draftModelName === localModelName && isRecommendationApplied)
            : isRecommendationApplied
        }
        onAccept={handleApplyRecommendation}
      />

      {hasAnyDownloadedModel ? (
        <View style={styles.readyBanner}>
          <Text style={styles.readyTitle}>Ready on device</Text>
          <Text style={styles.readySubtitle}>
            {`Downloaded: ${downloadedModelNames.join(', ')}`}
          </Text>
        </View>
      ) : null}

      {isCustomActiveModel ? (
        <View style={styles.webNoticeCard}>
          <Text style={styles.webNoticeText}>
            {`Custom model active: ${activeSelection}. Select a built-in model below or continue.`}
          </Text>
        </View>
      ) : null}

      <Text style={styles.sectionLabel}>CHOOSE A LOCAL MODEL</Text>
      <View style={styles.modelList}>
        {starterModels.map((model) => {
          const isSelected = activeSelection === model.name;
          const isDownloaded = !!downloadedModels[model.name];
          const ramStatus =
            typeof detectedRamBytes === 'number' && detectedRamBytes > 0
              ? getModelStatusForRam(model.name, detectedRamBytes)
              : 'recommended';
          return (
            <Pressable
              key={model.name}
              accessibilityRole="button"
              accessibilityLabel={`Select ${model.name}`}
              accessibilityState={{ selected: isSelected, disabled: isDownloading }}
              disabled={isDownloading}
              onPress={() => handleSelectModel(model.name)}
              style={[
                styles.modelRow,
                isSelected && styles.modelRowSelected,
                isDownloading && styles.modelRowDisabled,
              ]}
            >
              <View style={styles.modelRowInfo}>
                <Text style={[styles.modelRowTitle, isSelected && styles.modelRowTitleSelected]}>
                  {model.name}
                </Text>
                <Text style={styles.modelRowMeta}>
                  {`${model.size} · ${isDownloaded ? 'Downloaded' : ramStatus === 'unsupported' ? 'High RAM required' : 'Available'}`}
                </Text>
              </View>
              {isDownloaded ? (
                <Text style={styles.downloadedBadge}>✓ Ready</Text>
              ) : isSelected ? (
                <Text style={styles.selectedTag}>Selected</Text>
              ) : null}
            </Pressable>
          );
        })}
      </View>

      {isDownloading && ownsActiveDownload && selectedSpec ? (
        <View style={styles.progressCard}>
          <View style={styles.progressHeader}>
            <Text style={styles.progressLabel}>
              {`Downloading ${selectedSpec.name} ${localModelDownloadProgress}%`}
            </Text>
            <ActivityIndicator size="small" color="#801D78" />
          </View>
          <View style={styles.progressTrack}>
            <View
              style={[
                styles.progressFill,
                { width: `${Math.max(4, localModelDownloadProgress ?? 0)}%` },
              ]}
            />
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Cancel download ${selectedSpec.name}`}
            onPress={() => void handleCancelDownload()}
            style={styles.cancelBtn}
          >
            <Text style={styles.cancelBtnText}>Cancel download</Text>
          </Pressable>
        </View>
      ) : isDownloading && !ownsActiveDownload ? (
        <View style={styles.webNoticeCard}>
          <Text style={styles.webNoticeText}>
            {`A model download started elsewhere (${localModelDownloadProgress}%) is in progress. You can manage it in Local AI Settings.`}
          </Text>
        </View>
      ) : null}

      {downloadError ? <Text style={styles.errorText}>{downloadError}</Text> : null}

      {isWeb && !selectionReady ? (
        <View style={styles.webNoticeCard}>
          <Text style={styles.webNoticeText}>
            On-device GGUF model downloads require the native Android or iOS app. Confirm local model setup to continue in web preview.
          </Text>
          {!webRuntimeConfirmed ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Confirm web runtime"
              onPress={() => setWebRuntimeConfirmed(true)}
              style={({ pressed }) => [styles.secondaryBtn, pressed && styles.secondaryBtnPressed]}
            >
              <Text style={styles.secondaryBtnText}>Confirm Web Runtime</Text>
            </Pressable>
          ) : (
            <Text style={styles.confirmedWebText}>✓ Web preview confirmed</Text>
          )}
        </View>
      ) : null}

      {!isWeb && !isDownloading && selectedSpec && pendingCellularConfirm ? (
        <View style={styles.webNoticeCard}>
          <Text style={styles.webNoticeText}>
            {`Confirm download over a metered network: Wi-Fi Only Downloads is enabled, and downloading ${selectedSpec.name} (${selectedSpec.size}) may use cellular data.`}
          </Text>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Cancel cellular model download"
              onPress={() => setPendingCellularConfirm(false)}
              style={[styles.secondaryBtn, { flex: 1 }]}
            >
              <Text style={styles.secondaryBtnText}>Cancel</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Confirm cellular model download"
              onPress={() => void handleTriggerDownload()}
              style={[styles.downloadBtn, { flex: 1 }]}
            >
              <Text style={styles.downloadBtnText}>Download Anyway</Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      {!isWeb && !isDownloading && selectedSpec && !pendingCellularConfirm ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Download ${selectedSpec.name}`}
          onPress={() => void handleTriggerDownload()}
          disabled={isSelectedDownloaded}
          style={({ pressed }) => [
            styles.downloadBtn,
            isSelectedDownloaded && styles.downloadBtnDone,
            pressed && !isSelectedDownloaded && styles.downloadBtnPressed,
          ]}
        >
          <Text style={styles.downloadBtnText}>
            {isSelectedDownloaded
              ? `✓ ${selectedSpec.name} Downloaded`
              : `Download ${selectedSpec.name} (${selectedSpec.size})`}
          </Text>
        </Pressable>
      ) : null}

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Continue to feature tour"
        disabled={!canContinue || isDownloading}
        onPress={handleContinuePress}
        style={({ pressed }) => [
          styles.continueBtn,
          (!canContinue || isDownloading) && styles.continueBtnDisabled,
          pressed && canContinue && !isDownloading && styles.continueBtnPressed,
        ]}
      >
        <Text style={styles.continueBtnText}>
          {canContinue ? 'Continue' : 'Download a model to continue'}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    padding: 20,
    borderWidth: 1,
    borderColor: '#E8E0F2',
    ...DEFAULT_ELEVATION.e1,
    gap: 12,
  },
  backButton: {
    alignSelf: 'flex-start',
    marginBottom: 4,
  },
  backButtonText: {
    color: '#801D78',
    fontSize: FONT_SIZES.medium.text,
    fontWeight: '600',
  },
  readyBanner: {
    backgroundColor: '#ECFDF5',
    borderWidth: 1,
    borderColor: '#A7F3D0',
    borderRadius: 12,
    padding: 12,
    gap: 2,
  },
  readyTitle: {
    color: '#065F46',
    fontSize: FONT_SIZES.medium.text,
    fontWeight: '700',
  },
  readySubtitle: {
    color: '#047857',
    fontSize: FONT_SIZES.small.sub,
    fontWeight: '600',
  },
  sectionLabel: {
    fontSize: FONT_SIZES.small.text,
    fontWeight: '700',
    color: '#79747E',
    letterSpacing: 0.5,
    marginTop: 4,
  },
  modelList: {
    gap: 8,
  },
  modelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E8E0F2',
    backgroundColor: '#F9F6FC',
    paddingHorizontal: 14,
    paddingVertical: 10,
    minHeight: 48,
  },
  modelRowSelected: {
    borderColor: '#801D78',
    backgroundColor: '#F7F0FA',
  },
  modelRowDisabled: {
    opacity: 0.65,
  },
  modelRowInfo: {
    flex: 1,
    gap: 2,
  },
  modelRowTitle: {
    color: '#1D1B20',
    fontSize: FONT_SIZES.medium.text,
    fontWeight: '600',
  },
  modelRowTitleSelected: {
    color: '#5B1155',
    fontWeight: '700',
  },
  modelRowMeta: {
    color: '#4B4654',
    fontSize: FONT_SIZES.small.sub,
  },
  downloadedBadge: {
    color: '#047857',
    fontSize: FONT_SIZES.small.sub,
    fontWeight: '700',
  },
  selectedTag: {
    color: '#801D78',
    fontSize: FONT_SIZES.small.sub,
    fontWeight: '700',
  },
  progressCard: {
    backgroundColor: '#F7F0FA',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E8E0F2',
    padding: 12,
    gap: 8,
  },
  progressHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  progressLabel: {
    color: '#5B1155',
    fontSize: FONT_SIZES.small.sub,
    fontWeight: '700',
  },
  progressTrack: {
    height: 8,
    borderRadius: 4,
    backgroundColor: '#E8E0F2',
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 4,
    backgroundColor: '#801D78',
  },
  cancelBtn: {
    alignSelf: 'flex-end',
    paddingVertical: 4,
    paddingHorizontal: 8,
  },
  cancelBtnText: {
    color: '#4B4654',
    fontSize: FONT_SIZES.small.sub,
    fontWeight: '600',
  },
  errorText: {
    color: '#dc2626',
    fontSize: 13,
    textAlign: 'center',
  },
  webNoticeCard: {
    backgroundColor: '#F3F0F7',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E8E0F2',
    padding: 12,
    gap: 10,
  },
  webNoticeText: {
    color: '#4B4654',
    fontSize: FONT_SIZES.small.sub,
    lineHeight: FONT_SIZES.medium.subLineHeight,
  },
  confirmedWebText: {
    color: '#047857',
    fontSize: FONT_SIZES.small.sub,
    fontWeight: '700',
  },
  secondaryBtn: {
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#801D78',
    paddingVertical: 10,
    alignItems: 'center',
    minHeight: 44,
    justifyContent: 'center',
    backgroundColor: '#FFFFFF',
  },
  secondaryBtnPressed: {
    backgroundColor: '#F7F0FA',
  },
  secondaryBtnText: {
    color: '#801D78',
    fontSize: FONT_SIZES.medium.sub,
    fontWeight: '700',
  },
  downloadBtn: {
    borderRadius: 22,
    borderWidth: 1.5,
    borderColor: '#801D78',
    backgroundColor: '#F7F0FA',
    paddingVertical: 13,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 48,
  },
  downloadBtnPressed: {
    backgroundColor: '#EADCF2',
  },
  downloadBtnDone: {
    borderColor: '#10b981',
    backgroundColor: '#ECFDF5',
  },
  downloadBtnText: {
    color: '#5B1155',
    fontSize: 15,
    fontWeight: '700',
  },
  continueBtn: {
    backgroundColor: '#801D78',
    borderRadius: 22,
    paddingVertical: 14,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 48,
    ...DEFAULT_ELEVATION.e1,
  },
  continueBtnPressed: {
    backgroundColor: '#582bb8',
  },
  continueBtnDisabled: {
    backgroundColor: '#B59DEB',
    opacity: 0.75,
  },
  continueBtnText: {
    color: '#ffffff',
    fontSize: 15,
    fontWeight: '700',
  },
});
