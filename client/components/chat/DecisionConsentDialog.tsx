import React, { useEffect, useRef, useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useAurora } from '../../hooks/useAurora';
import { useDecisionConsentStore } from '../../store/useDecisionConsentStore';
import {
  formatEstimatedDecisionCost,
  setDecisionConsentDontAskAgain,
} from '../../utils/liquidDecisionConsent';
import PressableScale from '../ui/PressableScale';

export function DecisionConsentDialog() {
  const pendingConsent = useDecisionConsentStore((s) => s.pendingConsent);
  const resolveConsent = useDecisionConsentStore((s) => s.resolveConsent);
  const { colors, sizes, aurora } = useAurora();
  const [dontAskAgain, setDontAskAgain] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submittedConsentIdRef = useRef<number | null>(null);

  const activeConsentId = pendingConsent?.id ?? null;

  useEffect(() => {
    if (activeConsentId !== null) {
      setDontAskAgain(false);
      setIsSubmitting(false);
      submittedConsentIdRef.current = null;
    }
  }, [activeConsentId]);

  if (!pendingConsent) return null;

  const { executionMode, model, estimate, questionCount, questionTypes } =
    pendingConsent;
  const isLarge = estimate.isLargeInput;
  const costLabel = formatEstimatedDecisionCost(estimate, executionMode);
  const modeLabel =
    executionMode === 'local'
      ? `On-device (${model})`
      : `Liquid Cloud API (${model})`;

  const consentId = pendingConsent.id;

  const handleConfirm = async () => {
    if (submittedConsentIdRef.current === consentId) return;
    submittedConsentIdRef.current = consentId;
    setIsSubmitting(true);
    try {
      if (dontAskAgain && !isLarge) {
        await setDecisionConsentDontAskAgain(true);
      }
    } finally {
      resolveConsent(true, undefined, consentId);
    }
  };

  const handleCancel = () => {
    if (submittedConsentIdRef.current === consentId) return;
    submittedConsentIdRef.current = consentId;
    setIsSubmitting(true);
    resolveConsent(false, 'Decision execution cancelled by user.', consentId);
  };

  return (
    <Modal
      transparent
      visible={!!pendingConsent}
      animationType="fade"
      onRequestClose={handleCancel}
    >
      <View style={styles.overlay}>
        <View
          style={[
            styles.dialogContainer,
            { backgroundColor: colors.skyBottom, borderColor: colors.glassBorder },
          ]}
        >
          <Text style={[styles.dialogTitle, { color: colors.text, fontSize: sizes.title }]}>
            {isLarge ? '⚠️ Confirm Large Liquid Decision' : '⚡ Run Liquid Decision?'}
          </Text>

          <Text style={[styles.dialogSubtitle, { color: colors.textMuted, fontSize: sizes.sub }]}>
            {executionMode === 'local'
              ? 'Vela will evaluate this structured decision locally using Liquid d1 on your device.'
              : 'Vela will send this structured decision request to Liquid Decisions API.'}
          </Text>

          <View style={[styles.metaBox, { backgroundColor: colors.glass, borderColor: colors.glassBorder }]}>
            <View style={styles.metaRow}>
              <Text style={[styles.metaLabel, { color: colors.textMuted, fontSize: sizes.sub }]}>
                Engine
              </Text>
              <Text style={[styles.metaValue, { color: colors.text, fontSize: sizes.sub }]}>
                {modeLabel}
              </Text>
            </View>
            <View style={styles.metaRow}>
              <Text style={[styles.metaLabel, { color: colors.textMuted, fontSize: sizes.sub }]}>
                Questions
              </Text>
              <Text style={[styles.metaValue, { color: colors.text, fontSize: sizes.sub }]}>
                {questionCount} ({questionTypes.join(', ')})
              </Text>
            </View>
            <View style={styles.metaRow}>
              <Text style={[styles.metaLabel, { color: colors.textMuted, fontSize: sizes.sub }]}>
                Estimated Input
              </Text>
              <Text style={[styles.metaValue, { color: colors.text, fontSize: sizes.sub }]}>
                ~{estimate.estimatedTotalTokens.toLocaleString()} tokens • {costLabel}
              </Text>
            </View>
          </View>

          {isLarge && estimate.warnings.length > 0 && (
            <View style={[styles.warningCard, { borderColor: aurora.acc1, backgroundColor: colors.glass }]}>
              <Text style={[styles.warningText, { color: aurora.acc1, fontSize: sizes.sub }]}>
                {`⚠️ ${estimate.warnings.join(' • ')}`}
              </Text>
            </View>
          )}

          {!isLarge && (
            <Pressable
              onPress={() => setDontAskAgain((prev) => !prev)}
              style={styles.checkboxRow}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: dontAskAgain }}
              accessibilityLabel="Don't ask again for standard inputs"
            >
              <View
                style={[
                  styles.checkbox,
                  { borderColor: colors.textMuted },
                  dontAskAgain && { backgroundColor: aurora.acc1, borderColor: aurora.acc1 },
                ]}
              >
                {dontAskAgain && (
                  <Text style={[styles.checkmark, { color: aurora.onAccent }]}>✓</Text>
                )}
              </View>
              <Text style={[styles.checkboxLabel, { color: colors.text, fontSize: sizes.sub }]}>
                Don&apos;t ask again for standard inputs
              </Text>
            </Pressable>
          )}

          <View style={styles.actions}>
            <PressableScale
              testID="decision-consent-cancel"
              style={[styles.button, { backgroundColor: colors.glass, borderColor: colors.glassBorder, borderWidth: 1 }]}
              onPress={handleCancel}
              disabled={isSubmitting}
            >
              <Text style={[styles.cancelText, { color: colors.text, fontSize: sizes.text }]}>
                Cancel
              </Text>
            </PressableScale>
            <PressableScale
              testID="decision-consent-confirm"
              style={[styles.button, { backgroundColor: aurora.acc1 }]}
              onPress={handleConfirm}
              disabled={isSubmitting}
            >
              <Text style={[styles.confirmText, { color: aurora.onAccent, fontSize: sizes.text }]}>
                Run Decision
              </Text>
            </PressableScale>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.6)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  dialogContainer: {
    width: '100%',
    maxWidth: 420,
    borderRadius: 20,
    borderWidth: 1,
    padding: 20,
    gap: 12,
  },
  dialogTitle: {
    fontWeight: '700',
  },
  dialogSubtitle: {
    lineHeight: 20,
  },
  metaBox: {
    borderRadius: 12,
    borderWidth: 1,
    padding: 12,
    gap: 6,
  },
  metaRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 12,
  },
  metaLabel: {
    fontWeight: '600',
  },
  metaValue: {
    fontWeight: '500',
    flexShrink: 1,
    textAlign: 'right',
  },
  warningCard: {
    borderRadius: 12,
    borderWidth: 1,
    padding: 10,
  },
  warningText: {
    fontWeight: '600',
  },
  checkboxRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 4,
  },
  checkbox: {
    width: 20,
    height: 20,
    borderRadius: 5,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkmark: {
    fontSize: 12,
    fontWeight: '700',
  },
  checkboxLabel: {
    flex: 1,
  },
  actions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 4,
  },
  button: {
    flex: 1,
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelText: {
    fontWeight: '600',
  },
  confirmText: {
    fontWeight: '700',
  },
});
