import { create } from 'zustand';
import type { StreamPhase } from '../utils/streamPhaseTypes';

export interface StreamPhaseState {
  phases: Record<string, StreamPhase>;
  setPhase: (threadId: string, phase: StreamPhase) => void;
  clearPhase: (threadId: string) => void;
  clearAll: () => void;
}

export const useStreamPhaseStore = create<StreamPhaseState>((set) => ({
  phases: {},
  setPhase: (threadId, phase) =>
    set((state) => ({ phases: { ...state.phases, [threadId]: phase } })),
  clearPhase: (threadId) =>
    set((state) => {
      if (!(threadId in state.phases)) return state;
      const phases = { ...state.phases };
      delete phases[threadId];
      return { phases };
    }),
  clearAll: () => set((state) => (Object.keys(state.phases).length === 0 ? state : { phases: {} })),
}));
