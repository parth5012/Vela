import { useStreamPhaseStore } from '../store/useStreamPhaseStore';
import { StreamPhase, isActiveStreamPhase } from './streamPhaseTypes';

export { StreamPhase, isActiveStreamPhase };

let stopStreamHandler: ((threadId: string) => Promise<void>) | null = null;
let abortAllHandler: (() => Promise<void>) | null = null;
let phaseProvider: ((threadId: string) => StreamPhase) | null = null;

export function registerStreamControllerBridge(handlers: {
  getPhase: (threadId: string) => StreamPhase;
  stopStream: (threadId: string) => Promise<void>;
  abortAll: () => Promise<void>;
}): void {
  phaseProvider = handlers.getPhase;
  stopStreamHandler = handlers.stopStream;
  abortAllHandler = handlers.abortAll;
}

export function setSharedStreamPhase(threadId: string, phase: StreamPhase): void {
  const { setPhase, clearPhase } = useStreamPhaseStore.getState();
  if (phase === StreamPhase.Idle) {
    clearPhase(threadId);
  } else {
    setPhase(threadId, phase);
  }
}

export function getSharedStreamPhase(threadId: string): StreamPhase {
  return useStreamPhaseStore.getState().phases[threadId] ?? StreamPhase.Idle;
}

export function getAuthoritativeStreamPhase(threadId: string): StreamPhase {
  if (phaseProvider) {
    return phaseProvider(threadId);
  }
  return getSharedStreamPhase(threadId);
}

export function getActiveStreamThreadIds(): string[] {
  return Object.entries(useStreamPhaseStore.getState().phases)
    .filter(([, phase]) => isActiveStreamPhase(phase))
    .map(([threadId]) => threadId);
}

export function clearSharedStreamPhases(): void {
  useStreamPhaseStore.getState().clearAll();
}

export function useThreadStreamPhase(threadId: string | null | undefined): StreamPhase {
  return useStreamPhaseStore((state) =>
    threadId ? state.phases[threadId] ?? StreamPhase.Idle : StreamPhase.Idle
  );
}

export async function requestStreamStop(threadId: string): Promise<void> {
  if (stopStreamHandler) {
    await stopStreamHandler(threadId);
  }
}

export async function requestAbortAllStreams(): Promise<void> {
  if (abortAllHandler) {
    await abortAllHandler();
  }
}
