export enum StreamPhase {
  Idle = 'idle',
  Initializing = 'initializing',
  StreamingBuffered = 'streaming_buffered',
  StreamingPersisted = 'streaming_persisted',
  Finalizing = 'finalizing',
  Settled = 'settled',
  Error = 'error',
}

export function isActiveStreamPhase(phase: StreamPhase): boolean {
  return (
    phase === StreamPhase.Initializing ||
    phase === StreamPhase.StreamingBuffered ||
    phase === StreamPhase.StreamingPersisted ||
    phase === StreamPhase.Finalizing
  );
}

const threadPhases = new Map<string, StreamPhase>();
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
  if (phase === StreamPhase.Idle) {
    threadPhases.delete(threadId);
  } else {
    threadPhases.set(threadId, phase);
  }
}

export function getSharedStreamPhase(threadId: string): StreamPhase {
  return threadPhases.get(threadId) ?? StreamPhase.Idle;
}

export function getAuthoritativeStreamPhase(threadId: string): StreamPhase {
  if (phaseProvider) {
    return phaseProvider(threadId);
  }
  return getSharedStreamPhase(threadId);
}

export function clearSharedStreamPhases(): void {
  threadPhases.clear();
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
