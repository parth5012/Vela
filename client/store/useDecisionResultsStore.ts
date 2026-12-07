import { create } from 'zustand';
import type {
  LiquidDecisionCostEstimate,
  LiquidDecisionToolEnvelope,
} from '../types/liquidDecisions';

export type DecisionExecutionStatus =
  | 'idle'
  | 'evaluating'
  | 'completed'
  | 'cancelled'
  | 'error';

export interface ActiveDecisionExecution {
  id: string;
  status: DecisionExecutionStatus;
  mode: 'cloud' | 'local';
  model: string;
  questionCount: number;
  questionTypes: string[];
  estimate?: LiquidDecisionCostEstimate;
  errorMessage?: string;
  startedAt: string;
  onCancel?: () => void;
}

export interface DecisionSessionRecord {
  id: string;
  envelope: LiquidDecisionToolEnvelope;
  sourceText?: string;
  sourceImages?: string[];
  createdAt: string;
}

interface DecisionResultsStore {
  activeExecution: ActiveDecisionExecution | null;
  results: DecisionSessionRecord[];
  selectedResultId: string | null;
  startExecution: (
    exec: Omit<ActiveDecisionExecution, 'id' | 'status' | 'startedAt'>
  ) => string;
  completeExecution: (
    id: string,
    envelope: LiquidDecisionToolEnvelope,
    sourceContext?: { sourceText?: string; sourceImages?: string[] }
  ) => void;
  failExecution: (
    id: string,
    status: 'cancelled' | 'error',
    errorMessage: string
  ) => void;
  cancelExecution: (id?: string) => void;
  selectResult: (id: string | null) => void;
  clearResults: () => void;
}

const MAX_SESSION_RESULTS = 20;
let nextExecCounter = 1;

export const useDecisionResultsStore = create<DecisionResultsStore>((set) => ({
  activeExecution: null,
  results: [],
  selectedResultId: null,
  startExecution: (exec) => {
    const id = `dec_${Date.now()}_${nextExecCounter++}`;
    set({
      activeExecution: {
        ...exec,
        id,
        status: 'evaluating',
        startedAt: new Date().toISOString(),
      },
    });
    return id;
  },
  completeExecution: (id, envelope, sourceContext) => {
    const record: DecisionSessionRecord = {
      id,
      envelope,
      sourceText: sourceContext?.sourceText,
      sourceImages: sourceContext?.sourceImages,
      createdAt: envelope.executedAt || new Date().toISOString(),
    };
    set((state) => ({
      activeExecution:
        state.activeExecution?.id === id
          ? {
              ...state.activeExecution,
              status: 'completed',
              errorMessage: undefined,
              onCancel: undefined,
            }
          : state.activeExecution,
      results: [record, ...state.results].slice(0, MAX_SESSION_RESULTS),
      selectedResultId: id,
    }));
  },
  failExecution: (id, status, errorMessage) => {
    set((state) => ({
      activeExecution:
        state.activeExecution?.id === id
          ? { ...state.activeExecution, status, errorMessage, onCancel: undefined }
          : state.activeExecution,
    }));
  },
  cancelExecution: (id) => {
    set((state) => {
      const target = state.activeExecution;
      if (!target || target.status !== 'evaluating' || (id && target.id !== id)) return state;
      target.onCancel?.();
      return {
        activeExecution: {
          ...target,
          status: 'cancelled',
          errorMessage: 'Decision evaluation cancelled.',
          onCancel: undefined,
        },
      };
    });
  },
  selectResult: (id) => set({ selectedResultId: id }),
  clearResults: () =>
    set({
      activeExecution: null,
      results: [],
      selectedResultId: null,
    }),
}));
