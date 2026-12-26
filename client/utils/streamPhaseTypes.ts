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
