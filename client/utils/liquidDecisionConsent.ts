import AsyncStorage from '@react-native-async-storage/async-storage';
import type { LiquidDecisionCostEstimate } from '../types/liquidDecisions';
import {
  useDecisionConsentStore,
  type DecisionConsentPromptRequest,
} from '../store/useDecisionConsentStore';

export const LIQUID_DECISION_CONSENT_DONT_ASK_AGAIN_KEY =
  'liquid_decision_consent_dont_ask_again';

export type DecisionConsentHandler = (
  request: DecisionConsentPromptRequest,
  signal?: AbortSignal
) => Promise<{ approved: boolean; reason?: string }>;

/**
 * Checks whether the user should be prompted before executing a Liquid decision.
 * First-use always prompts, and large inputs always re-prompt even if
 * "Don't ask again" was enabled (Decision #3 from #684).
 */
export async function shouldPromptDecisionConsent(
  estimate: LiquidDecisionCostEstimate
): Promise<boolean> {
  try {
    if (estimate.isLargeInput) {
      return true;
    }
    const dontAskAgain = await AsyncStorage.getItem(
      LIQUID_DECISION_CONSENT_DONT_ASK_AGAIN_KEY
    );
    return dontAskAgain !== 'true';
  } catch {
    return true;
  }
}

export async function setDecisionConsentDontAskAgain(dontAsk: boolean): Promise<void> {
  try {
    if (dontAsk) {
      await AsyncStorage.setItem(LIQUID_DECISION_CONSENT_DONT_ASK_AGAIN_KEY, 'true');
    } else {
      await AsyncStorage.removeItem(LIQUID_DECISION_CONSENT_DONT_ASK_AGAIN_KEY);
    }
  } catch {
    // Safe to ignore storage errors
  }
}

export function formatEstimatedDecisionCost(
  estimate: LiquidDecisionCostEstimate,
  executionMode: 'cloud' | 'local'
): string {
  if (executionMode === 'local') {
    return '$0.00 (on-device)';
  }
  const usd = estimate.estimatedCostUsd;
  if (usd <= 0) return '$0.0000';
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

/**
 * Evaluates consent policy and awaits user approval when first-use or large-input gates trigger.
 */
export async function ensureDecisionConsent(
  request: DecisionConsentPromptRequest,
  consentHandler?: DecisionConsentHandler,
  signal?: AbortSignal
): Promise<{ approved: boolean; prompted: boolean; reason?: string }> {
  if (signal?.aborted) {
    return { approved: false, prompted: false, reason: 'Decision execution cancelled.' };
  }

  const needsPrompt = await shouldPromptDecisionConsent(request.estimate);
  if (signal?.aborted) {
    return { approved: false, prompted: false, reason: 'Decision execution cancelled.' };
  }
  if (!needsPrompt) {
    return { approved: true, prompted: false };
  }

  const handler =
    consentHandler ??
    ((req: DecisionConsentPromptRequest, abortSignal?: AbortSignal) =>
      useDecisionConsentStore.getState().requestConsent(req, abortSignal));

  const decision = await handler(request, signal);
  return {
    approved: decision.approved,
    prompted: true,
    reason: decision.reason,
  };
}
