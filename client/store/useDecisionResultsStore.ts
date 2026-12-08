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
  activeExecutions: Record<string, ActiveDecisionExecution>;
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

function pruneFinishedExecutions(
  execs: Record<string, ActiveDecisionExecution>
): Record<string, ActiveDecisionExecution> {
  const entries = Object.values(execs);
  const finished = entries.filter((e) => e.status !== 'evaluating');
  if (finished.length <= MAX_SESSION_RESULTS) {
    return execs;
  }
  const keepFinishedIds = new Set(finished.slice(-MAX_SESSION_RESULTS).map((e) => e.id));
  const pruned: Record<string, ActiveDecisionExecution> = {};
  for (const [id, entry] of Object.entries(execs)) {
    if (entry.status === 'evaluating' || keepFinishedIds.has(id)) {
      pruned[id] = entry;
    }
  }
  return pruned;
}

export const useDecisionResultsStore = create<DecisionResultsStore>((set) => ({
  activeExecution: null,
  activeExecutions: {},
  results: [],
  selectedResultId: null,
  startExecution: (exec) => {
    const id = `dec_${Date.now()}_${nextExecCounter++}`;
    const entry: ActiveDecisionExecution = {
      ...exec,
      id,
      status: 'evaluating',
      startedAt: new Date().toISOString(),
    };
    set((state) => ({
      activeExecution: entry,
      activeExecutions: {
        ...state.activeExecutions,
        [id]: entry,
      },
    }));
    return id;
  },
  completeExecution: (id, envelope, sourceContext) => {
    const normalizedEnvelope: LiquidDecisionToolEnvelope = envelope.executionId
      ? envelope
      : { ...envelope, executionId: id };
    const record: DecisionSessionRecord = {
      id,
      envelope: normalizedEnvelope,
      sourceText: sourceContext?.sourceText,
      sourceImages: sourceContext?.sourceImages,
      createdAt: normalizedEnvelope.executedAt || new Date().toISOString(),
    };
    set((state) => {
      const existing = state.activeExecutions[id];
      const nextExecs = { ...state.activeExecutions };
      if (existing) {
        nextExecs[id] = {
          ...existing,
          status: 'completed',
          errorMessage: undefined,
          onCancel: undefined,
        };
      }
      const nextActive =
        state.activeExecution?.id === id && nextExecs[id]
          ? nextExecs[id]
          : state.activeExecution;
      return {
        activeExecution: nextActive,
        activeExecutions: pruneFinishedExecutions(nextExecs),
        results: [record, ...state.results.filter((r) => r.id !== id)].slice(
          0,
          MAX_SESSION_RESULTS
        ),
        selectedResultId: id,
      };
    });
  },
  failExecution: (id, status, errorMessage) => {
    set((state) => {
      const existing = state.activeExecutions[id];
      const nextExecs = { ...state.activeExecutions };
      if (existing) {
        nextExecs[id] = { ...existing, status, errorMessage, onCancel: undefined };
      }
      return {
        activeExecution:
          state.activeExecution?.id === id && nextExecs[id]
            ? nextExecs[id]
            : state.activeExecution,
        activeExecutions: pruneFinishedExecutions(nextExecs),
      };
    });
  },
  cancelExecution: (id) => {
    set((state) => {
      const nextExecs = { ...state.activeExecutions };
      let changed = false;
      const targets = id
        ? nextExecs[id]
          ? [nextExecs[id]]
          : []
        : Object.values(nextExecs).filter((e) => e.status === 'evaluating');

      for (const target of targets) {
        if (target.status !== 'evaluating') continue;
        target.onCancel?.();
        nextExecs[target.id] = {
          ...target,
          status: 'cancelled',
          errorMessage: 'Decision evaluation cancelled.',
          onCancel: undefined,
        };
        changed = true;
      }

      if (!changed && state.activeExecution?.status === 'evaluating' && (!id || state.activeExecution.id === id)) {
        state.activeExecution.onCancel?.();
        changed = true;
      }
      if (!changed) return state;

      const updatedActive =
        state.activeExecution && nextExecs[state.activeExecution.id]
          ? nextExecs[state.activeExecution.id]
          : state.activeExecution && (!id || state.activeExecution.id === id)
          ? {
              ...state.activeExecution,
              status: 'cancelled' as const,
              errorMessage: 'Decision evaluation cancelled.',
              onCancel: undefined,
            }
          : state.activeExecution;

      return {
        activeExecution: updatedActive,
        activeExecutions: pruneFinishedExecutions(nextExecs),
      };
    });
  },
  selectResult: (id) => set({ selectedResultId: id }),
  clearResults: () =>
    set({
      activeExecution: null,
      activeExecutions: {},
      results: [],
      selectedResultId: null,
    }),
}));
