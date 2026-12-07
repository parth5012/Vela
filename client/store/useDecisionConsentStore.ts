import { create } from 'zustand';
import type { LiquidDecisionCostEstimate } from '../types/liquidDecisions';

export interface DecisionConsentPromptRequest {
  executionMode: 'cloud' | 'local';
  model: string;
  estimate: LiquidDecisionCostEstimate;
  questionCount: number;
  questionTypes: string[];
}

export interface PendingDecisionConsent extends DecisionConsentPromptRequest {
  id: number;
  resolve: (result: { approved: boolean; reason?: string }) => void;
  cleanup?: () => void;
}

interface DecisionConsentStore {
  consentQueue: PendingDecisionConsent[];
  pendingConsent: PendingDecisionConsent | null;
  requestConsent: (
    request: DecisionConsentPromptRequest,
    signal?: AbortSignal
  ) => Promise<{ approved: boolean; reason?: string }>;
  resolveConsent: (approved: boolean, reason?: string, targetId?: number) => void;
}

let nextConsentId = 1;

export const useDecisionConsentStore = create<DecisionConsentStore>((set, get) => ({
  consentQueue: [],
  pendingConsent: null,
  requestConsent: (request, signal) => {
    if (signal?.aborted) {
      return Promise.resolve({
        approved: false,
        reason: 'Decision execution cancelled.',
      });
    }

    return new Promise((resolve) => {
      const id = nextConsentId++;
      let settled = false;

      const finish = (result: { approved: boolean; reason?: string }) => {
        if (settled) return;
        settled = true;
        entry.cleanup?.();
        resolve(result);
      };

      const onAbort = () => {
        set((state) => {
          const nextQueue = state.consentQueue.filter((item) => item.id !== id);
          return {
            consentQueue: nextQueue,
            pendingConsent: nextQueue[0] ?? null,
          };
        });
        finish({ approved: false, reason: 'Decision execution cancelled.' });
      };

      const entry: PendingDecisionConsent = {
        ...request,
        id,
        resolve: finish,
        cleanup: signal
          ? () => signal.removeEventListener('abort', onAbort)
          : undefined,
      };

      signal?.addEventListener('abort', onAbort, { once: true });

      set((state) => {
        const nextQueue = [...state.consentQueue, entry];
        return {
          consentQueue: nextQueue,
          pendingConsent: nextQueue[0] ?? null,
        };
      });
    });
  },
  resolveConsent: (approved, reason, targetId) => {
    const { consentQueue, pendingConsent } = get();
    const current = consentQueue[0] ?? pendingConsent;
    if (!current) return;
    if (targetId !== undefined && current.id !== targetId) return;

    const nextQueue = consentQueue.filter((item) => item.id !== current.id);
    set({
      consentQueue: nextQueue,
      pendingConsent: nextQueue[0] ?? null,
    });
    current.resolve({ approved, reason });
  },
}));
