import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Animated,
  Modal,
  View,
  Text,
  ScrollView,
  StyleSheet,
  Pressable,
  Platform,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { ThemeColors, getStatusTones, isDarkTheme } from '../../utils/theme';
import PressableScale from './PressableScale';
import { DURATIONS, EASING } from '../../utils/motion';
import { useAurora } from '../../hooks/useAurora';
import { useReducedMotion } from '../../hooks/useReducedMotion';
import { triggerHaptic } from '../../utils/haptics';
import { useTurnMetrics } from '../../hooks/useTurnMetrics';
import { useConfigStore } from '../../store/useConfigStore';
import type { ChatTurnMetrics } from '../../utils/chatTurnMetrics';
import { redactSecrets } from '../../utils/metricsCatalog';
import { formatDurationMs, formatRate } from '../../utils/metricsFormat';
import { StatRow } from './settingsKit';

interface MessageOptionsModalProps {
  visible: boolean;
  onClose: () => void;
  onDownloadMd: () => void;
  onRegenerate: () => void;
  onToggleRaw: () => void;
  onBranch: () => void;
  onCopyText: () => void;
  onCopyCode: () => void;
  onShare: () => void;
  onShowInfo: () => void;
  onView?: (content: string) => void;
  messageId?: string;
  messageContent?: string;
  themeColors: ThemeColors;
  isRaw: boolean;
  isUser?: boolean;
}

interface ModalOptionItem {
  id: string;
  icon: string;
  label: string;
  onPress: () => void;
  visible?: boolean;
  accessibilityLabel?: string;
}

function formatMessageStatsSummary(turnMetrics: ChatTurnMetrics): string {
  const rateStr =
    turnMetrics.tokensPerSec !== null
      ? formatRate(turnMetrics.tokensPerSec, 'tok/s')
      : formatRate(turnMetrics.charsPerSec, 'chars/s');
  return redactSecrets(
    [
      `Engine: ${turnMetrics.engine}${turnMetrics.isSimulated ? ' (Simulated)' : ''}`,
      `Model: ${turnMetrics.model ?? 'Not recorded'}`,
      `Response time: ${formatDurationMs(turnMetrics.totalMs)}`,
      `Time to first text: ${formatDurationMs(turnMetrics.ttftMs)}`,
      `Streaming rate: ${rateStr}`,
      `Output: ${turnMetrics.tokensGenerated !== null ? `${turnMetrics.tokensGenerated} tokens` : `${turnMetrics.charsGenerated} chars`}`,
      `Tool calls: ${turnMetrics.toolCount ?? 0}`,
      `Retries: ${turnMetrics.retries}`,
    ].join('\n')
  );
}

function OptionButtonsList({
  options,
  copiedId,
  successColor,
  themeColors,
  onSelect,
}: {
  options: ModalOptionItem[];
  copiedId: string | null;
  successColor: string;
  themeColors: ThemeColors;
  onSelect: (opt: ModalOptionItem) => void;
}) {
  const { sizes } = useAurora();
  return (
    <>
      {options
        .filter((opt) => opt.visible !== false)
        .map((opt) => (
          <PressableScale
            key={opt.id}
            scaleTo={0.97}
            style={({ pressed }) => [
              styles.optionButton,
              { backgroundColor: themeColors.card, borderColor: themeColors.border },
              pressed && styles.optionButtonPressed,
            ]}
            onPress={() => onSelect(opt)}
            accessibilityRole="button"
            accessibilityLabel={opt.accessibilityLabel || opt.label}
          >
            <Text style={[styles.optionIcon, { fontSize: sizes.title }]}>{copiedId === opt.id ? '✓' : opt.icon}</Text>
            <Text
              style={[
                styles.optionButtonText,
                { fontSize: sizes.text, color: copiedId === opt.id ? successColor : themeColors.text },
              ]}
            >
              {copiedId === opt.id ? 'Copied!' : opt.label}
            </Text>
          </PressableScale>
        ))}
    </>
  );
}

function MessageStatsSection({
  turnMetrics,
  themeColors,
  copiedId,
  successColor,
  onCopyStats,
}: {
  turnMetrics: ChatTurnMetrics;
  themeColors: ThemeColors;
  copiedId: string | null;
  successColor: string;
  onCopyStats: () => void;
}) {
  const { sizes } = useAurora();
  const rateText =
    turnMetrics.tokensPerSec !== null
      ? formatRate(turnMetrics.tokensPerSec, 'tok/s')
      : formatRate(turnMetrics.charsPerSec, 'chars/s');
  const outputText =
    turnMetrics.tokensGenerated !== null
      ? `${turnMetrics.tokensGenerated} tok / ${turnMetrics.charsGenerated} ch`
      : `${turnMetrics.charsGenerated} chars`;
  const engineText = turnMetrics.isSimulated ? `${turnMetrics.engine} (Simulated)` : turnMetrics.engine;

  return (
    <View
      style={[
        styles.statsSection,
        { backgroundColor: themeColors.card, borderColor: themeColors.border },
      ]}
    >
      <Text style={[styles.statsHeading, { color: themeColors.text, fontSize: sizes.sub }]}>
        Message stats
      </Text>
      <StatRow label="Response time" value={formatDurationMs(turnMetrics.totalMs)} />
      <StatRow label="Time to first text" value={formatDurationMs(turnMetrics.ttftMs)} />
      <StatRow label="Streaming rate" value={rateText} />
      <StatRow label="Engine" value={engineText} />
      <StatRow label="Model" value={turnMetrics.model ?? 'Not recorded'} />
      <StatRow label="Tokens / chars" value={outputText} />
      <StatRow label="Tool calls" value={String(turnMetrics.toolCount ?? 0)} />
      <StatRow label="Retries" value={String(turnMetrics.retries)} isLast />
      <PressableScale
        scaleTo={0.97}
        style={[
          styles.copyStatsButton,
          { borderColor: themeColors.border, backgroundColor: themeColors.background },
        ]}
        onPress={onCopyStats}
        accessibilityRole="button"
        accessibilityLabel="Copy message stats"
      >
        <Text
          style={[
            styles.copyStatsText,
            { fontSize: sizes.sub, color: copiedId === 'copy-stats' ? successColor : themeColors.text },
          ]}
        >
          {copiedId === 'copy-stats' ? 'Copied!' : 'Copy message stats'}
        </Text>
      </PressableScale>
    </View>
  );
}

function buildModalOptionItems({
  isRaw,
  isUser,
  messageContent,
  onDownloadMd,
  onRegenerate,
  onToggleRaw,
  onBranch,
  onView,
  onCopyText,
  onCopyCode,
  onShare,
  onShowInfo,
}: Pick<
  MessageOptionsModalProps,
  | 'isRaw'
  | 'isUser'
  | 'messageContent'
  | 'onDownloadMd'
  | 'onRegenerate'
  | 'onToggleRaw'
  | 'onBranch'
  | 'onView'
  | 'onCopyText'
  | 'onCopyCode'
  | 'onShare'
  | 'onShowInfo'
>): ModalOptionItem[] {
  return [
    { id: 'download', icon: '↓', label: 'Download as MD', onPress: onDownloadMd },
    { id: 'regenerate', icon: '↻', label: 'Regenerate Response', onPress: onRegenerate, visible: !isUser },
    {
      id: 'raw',
      icon: '≡',
      label: isRaw ? 'Show Rendered Markdown' : 'Show Raw Markdown',
      onPress: onToggleRaw,
      visible: !isUser,
    },
    { id: 'branch', icon: '⑂', label: 'Branch Conversation', onPress: onBranch },
    {
      id: 'view',
      icon: '□',
      label: 'View Full',
      onPress: () => onView?.(messageContent ?? ''),
      visible: Boolean(onView && messageContent),
      accessibilityLabel: 'View full message',
    },
    { id: 'copy-text', icon: '⧉', label: 'Copy Message', onPress: onCopyText },
    { id: 'copy-code', icon: '</>', label: 'Copy Code Blocks Only', onPress: onCopyCode },
    { id: 'share', icon: '↗', label: 'Share', onPress: onShare, visible: !isUser },
    { id: 'info', icon: 'i', label: 'Response Info', onPress: onShowInfo, visible: !isUser },
  ];
}

function useModalSheetAnimation(
  visible: boolean,
  reducedMotion: boolean,
  onClose: () => void,
  onResetCopied: () => void
) {
  const overlayOpacity = useRef(new Animated.Value(0)).current;
  const sheetTranslateY = useRef(new Animated.Value(360)).current;

  const handleDismiss = useCallback(() => {
    if (reducedMotion) {
      onClose();
      return;
    }
    Animated.parallel([
      Animated.timing(overlayOpacity, {
        toValue: 0,
        duration: DURATIONS.reveal,
        easing: EASING.out,
        useNativeDriver: true,
      }),
      Animated.timing(sheetTranslateY, {
        toValue: 360,
        duration: DURATIONS.reveal,
        easing: EASING.out,
        useNativeDriver: true,
      }),
    ]).start(({ finished }) => {
      if (finished) onClose();
    });
  }, [reducedMotion, overlayOpacity, sheetTranslateY, onClose]);

  useEffect(() => {
    if (!visible) return;
    onResetCopied();
    if (reducedMotion) {
      overlayOpacity.setValue(1);
      sheetTranslateY.setValue(0);
      return;
    }
    overlayOpacity.setValue(0);
    sheetTranslateY.setValue(360);
    const anim = Animated.parallel([
      Animated.timing(overlayOpacity, {
        toValue: 1,
        duration: DURATIONS.reveal,
        easing: EASING.out,
        useNativeDriver: true,
      }),
      Animated.timing(sheetTranslateY, {
        toValue: 0,
        duration: DURATIONS.reveal,
        easing: EASING.out,
        useNativeDriver: true,
      }),
    ]);
    anim.start();
    return () => anim.stop();
  }, [visible, reducedMotion, overlayOpacity, sheetTranslateY, onResetCopied]);

  return { overlayOpacity, sheetTranslateY, handleDismiss };
}

function ModalOptionBody({
  options,
  copiedId,
  successColor,
  themeColors,
  isUser,
  turnMetrics,
  onSelect,
  onCopyStats,
}: {
  options: ModalOptionItem[];
  copiedId: string | null;
  successColor: string;
  themeColors: ThemeColors;
  isUser?: boolean;
  turnMetrics: ChatTurnMetrics | null;
  onSelect: (opt: ModalOptionItem) => void;
  onCopyStats: () => void;
}) {
  return (
    <ScrollView style={styles.sheetScroll} showsVerticalScrollIndicator={false}>
      <OptionButtonsList
        options={options}
        copiedId={copiedId}
        successColor={successColor}
        themeColors={themeColors}
        onSelect={onSelect}
      />
      {!isUser && turnMetrics ? (
        <MessageStatsSection
          turnMetrics={turnMetrics}
          themeColors={themeColors}
          copiedId={copiedId}
          successColor={successColor}
          onCopyStats={onCopyStats}
        />
      ) : null}
    </ScrollView>
  );
}

function useMessageOptionsActions(
  visible: boolean,
  turnMetrics: ChatTurnMetrics | null,
  handleDismissRaw: () => void,
  setCopiedId: React.Dispatch<React.SetStateAction<string | null>>
) {
  const dismissTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearDismissTimer = useCallback(() => {
    if (dismissTimerRef.current !== null) {
      clearTimeout(dismissTimerRef.current);
      dismissTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!visible) {
      clearDismissTimer();
    }
    return clearDismissTimer;
  }, [visible, clearDismissTimer]);

  const handleDismiss = useCallback(() => {
    clearDismissTimer();
    handleDismissRaw();
  }, [clearDismissTimer, handleDismissRaw]);

  const scheduleDismiss = useCallback(() => {
    clearDismissTimer();
    dismissTimerRef.current = setTimeout(() => {
      dismissTimerRef.current = null;
      handleDismiss();
    }, 400);
  }, [clearDismissTimer, handleDismiss]);

  const handleSelectOption = useCallback(
    (opt: ModalOptionItem) => {
      if (opt.id.startsWith('copy')) {
        triggerHaptic('success');
        setCopiedId(opt.id);
        opt.onPress();
        scheduleDismiss();
        return;
      }
      opt.onPress();
      handleDismiss();
    },
    [handleDismiss, scheduleDismiss, setCopiedId]
  );

  const handleCopyMessageStats = useCallback(() => {
    if (!turnMetrics) return;
    triggerHaptic('success');
    setCopiedId('copy-stats');
    void Clipboard.setStringAsync(formatMessageStatsSummary(turnMetrics)).catch(() => {});
    scheduleDismiss();
  }, [turnMetrics, scheduleDismiss, setCopiedId]);

  return { handleDismiss, handleSelectOption, handleCopyMessageStats };
}

export default function MessageOptionsModal(props: MessageOptionsModalProps) {
  const { visible, onClose, messageId, themeColors, isUser } = props;
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const reducedMotion = useReducedMotion();
  const { sizes, theme } = useAurora();
  const tones = getStatusTones(isDarkTheme(theme));
  const perfUiEnabled = useConfigStore((s) => s.perfUiEnabled);
  const turnMetrics = useTurnMetrics(!isUser && perfUiEnabled ? messageId : undefined);
  const resetCopied = useCallback(() => setCopiedId(null), []);
  const { overlayOpacity, sheetTranslateY, handleDismiss: handleDismissRaw } = useModalSheetAnimation(
    visible,
    reducedMotion,
    onClose,
    resetCopied
  );
  const { handleDismiss, handleSelectOption, handleCopyMessageStats } = useMessageOptionsActions(
    visible,
    turnMetrics,
    handleDismissRaw,
    setCopiedId
  );

  return (
    <Modal visible={visible} animationType="none" transparent={true} onRequestClose={handleDismiss}>
      <View style={styles.overlay}>
        <Animated.View
          style={[
            StyleSheet.absoluteFill,
            styles.backdrop,
            { backgroundColor: themeColors.background, opacity: overlayOpacity.interpolate({ inputRange: [0, 1], outputRange: [0, 0.72] }) },
          ]}
          pointerEvents="none"
        />
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={handleDismiss}
          accessibilityRole="button"
          accessibilityLabel="Close message options"
        />
        <Animated.View
          style={[
            styles.modalContent,
            { backgroundColor: themeColors.background, borderColor: themeColors.border },
            { transform: reducedMotion ? [] : [{ translateY: sheetTranslateY }] },
          ]}
        >
          <View style={[styles.dragHandle, { backgroundColor: themeColors.textDark }]} />
          <Text style={[styles.title, { color: themeColors.textMuted, fontSize: sizes.title }]}>
            Message Options
          </Text>
          <ModalOptionBody
            options={buildModalOptionItems(props)}
            copiedId={copiedId}
            successColor={tones.success.fg}
            themeColors={themeColors}
            isUser={isUser}
            turnMetrics={turnMetrics}
            onSelect={handleSelectOption}
            onCopyStats={handleCopyMessageStats}
          />
          <PressableScale
            scaleTo={0.96}
            accessibilityRole="button"
            accessibilityLabel="Cancel"
            style={({ pressed }) => [styles.cancelButton, pressed && { backgroundColor: themeColors.card }]}
            onPress={handleDismiss}
          >
            <Text style={[styles.cancelButtonText, { color: themeColors.textMuted, fontSize: sizes.text }]}>
              Cancel
            </Text>
          </PressableScale>
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  backdrop: {
    opacity: 0.72,
  },
  modalContent: {
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderWidth: 1,
    paddingHorizontal: 20,
    paddingBottom: Platform.OS === 'ios' ? 40 : 24,
    width: '100%',
  },
  dragHandle: {
    width: 40,
    height: 4,
    borderRadius: 2,
    alignSelf: 'center',
    marginTop: 10,
    marginBottom: 20,
  },
  title: {
    fontWeight: '700',
    marginBottom: 20,
    textAlign: 'center',
  },
  optionButton: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 14,
    paddingHorizontal: 16,
    borderRadius: 10,
    marginBottom: 12,
    borderWidth: 1,
  },
  optionButtonPressed: {
    opacity: 0.85,
  },
  optionIcon: {
    fontWeight: '600',
  },
  optionButtonText: {
    fontWeight: '600',
    marginLeft: 12,
  },
  cancelButton: {
    alignItems: 'center',
    paddingVertical: 14,
    borderRadius: 10,
    backgroundColor: 'transparent',
    marginTop: 4,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  cancelButtonText: {
    fontWeight: '600',
  },
  sheetScroll: {
    maxHeight: 460,
  },
  statsSection: {
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 12,
  },
  statsHeading: {
    fontWeight: '700',
    marginBottom: 6,
  },
  copyStatsButton: {
    marginTop: 10,
    borderRadius: 10,
    borderWidth: 1,
    paddingVertical: 10,
    minHeight: 44,
    justifyContent: 'center',
    alignItems: 'center',
  },
  copyStatsText: {
    fontWeight: '600',
  },
});
