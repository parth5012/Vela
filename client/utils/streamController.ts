/**
 * Module: client/utils/streamController
 * Intent: Deep module owning all streaming orchestration, token throttling, tag healing,
 *         placeholder pruning, AbortController lifecycle, and backend /stop dispatch.
 * Responsibilities:
 *  - Manage AbortController instances per thread.
 *  - Accumulate raw token chunks and flush them on a 100ms throttle interval,
 *    diverting to useActiveStreamStore when the WF-455 display overlay targets
 *    the thread's last message (zero persisted-store writes while streaming).
 *  - On stream stop/cleanup: flush pending tokens, heal unclosed XML tags with healXmlTags,
 *    prune empty or reasoning-only assistant placeholders, and clear interval timers.
 *  - In server connection mode: dispatch non-blocking, timeout-bounded POST /chat/threads/{id}/stop.
 *  - Provide abortAll for mass cancellation across threads (e.g. app backgrounding or unmount).
 * Public API:
 *  - interface StreamController
 *  - createStreamController(): StreamController (factory)
 *  - streamController: StreamController (default singleton instance)
 *  - Functional aliases: startStream, stopStream, isStreaming, abortAll, appendChunk, cleanup
 */

import { useChatStore } from '../store/useChatStore';
import { setTurnMetrics } from '../store/useTurnMetricsStore';
import type { ChatEngine, ChatTurnMetrics, TurnCapture, TurnOutcome } from './chatTurnMetrics';

type ExtendedTurnCapture = TurnCapture & {
  setEngine?: (engine: ChatEngine) => void;
  addTokens?: (promptDelta: number | null, completionDelta: number | null) => void;
  markModelLoaded: (ms: number, opts?: { emitCatalogMetric?: boolean }) => void;
  markError?: (cls: string) => void;
  hasError?: () => boolean;
};
import { fetchWithTimeout } from './fetchWithTimeout';
import { useConfigStore } from '../store/useConfigStore';
import { useActiveStreamStore } from '../store/useActiveStreamStore';
import { healXmlTags } from './xmlHealer';
import { stripReasoning } from './reasoning';
import {
  StreamPhase,
  getActiveStreamThreadIds,
  getSharedStreamPhase,
  isActiveStreamPhase,
  registerStreamControllerBridge,
  setSharedStreamPhase,
} from './streamPhase';

export { StreamPhase };

export interface StreamStopOptions {
  notifyBackend?: boolean;
}

export interface StartStreamOptions {
  turn?: TurnCapture;
  onSettled?: (threadId: string, metrics: ChatTurnMetrics) => void;
}

export type TurnSettledListener = (threadId: string, metrics: ChatTurnMetrics) => void;

const turnSettledListeners = new Set<TurnSettledListener>();

export function registerTurnSettledListener(listener: TurnSettledListener): () => void {
  turnSettledListeners.add(listener);
  return () => {
    turnSettledListeners.delete(listener);
  };
}

export interface StreamController {
  /**
   * Contract: runner must honor the AbortSignal; appendChunk after stop is voided.
   */
  startStream(
    threadId: string,
    runner: (signal: AbortSignal) => Promise<void>,
    options?: StartStreamOptions
  ): Promise<void>;
  stopStream(threadId: string, opts?: StreamStopOptions): Promise<void>;
  isStreaming(threadId: string): boolean;
  getPhase(threadId: string): StreamPhase;
  abortAll(opts?: StreamStopOptions): Promise<void>;
  appendChunk(threadId: string, chunk: string): void;
  markStreamError(threadId: string, errorClass?: string): void;
  cleanup(threadId: string, terminalPhase?: StreamPhase): void;
  flush(threadId: string): void;
  /**
   * Monotonic turn generation per thread (exposed per lower layer's design for generation scoping).
   */
  getGeneration(threadId: string): number;
}

interface StreamEntry {
  controller: AbortController;
  placeholderAssistantId: string | null;
  generation: number;
  turn?: TurnCapture;
  onSettled?: (threadId: string, metrics: ChatTurnMetrics) => void;
  settled?: boolean;
  wasAborted?: boolean;
  hasError?: boolean;
}

const BACKEND_STOP_TIMEOUT_MS = 3000;
const THROTTLE_INTERVAL_MS = 100;

function normalizeUrl(url: string): string {
  let formattedUrl = url.trim();
  if (!/^https?:\/\//i.test(formattedUrl)) {
    formattedUrl = 'https://' + formattedUrl;
  }
  return formattedUrl.replace(/\/+$/, '');
}

export class StreamControllerImpl implements StreamController {
  private abortControllers = new Map<string, AbortController>();
  private activeEntries = new Map<string, StreamEntry>();
  private throttleTimers: Record<string, ReturnType<typeof setInterval>> = {};
  private pendingTokens: Record<string, string> = {};
  private streamGenerations: Record<string, number> = {};

  /**
   * WF-455 display fast-path bridge. While the UI overlay (useActiveStreamStore)
   * is streaming into this thread's last message, deliver pending tokens there —
   * per-chunk display buffer, zero useChatStore (persisted) writes during the
   * stream. Otherwise commit directly to useChatStore. This mirrors the legacy
   * ChatScreen appendToken wrapper so both write paths stay coherent.
   */
  private transitionPhase(threadId: string, nextPhase: StreamPhase): void {
    const current = getSharedStreamPhase(threadId);
    if (current === nextPhase) return;
    setSharedStreamPhase(threadId, nextPhase);
    const wasActive = isActiveStreamPhase(current);
    const isNowActive = isActiveStreamPhase(nextPhase);
    if (wasActive && !isNowActive) {
      useChatStore.getState().setStreamingThread(threadId, false);
    }
  }

  private deliverTokens(threadId: string, pending: string): void {
    const activeStream = useActiveStreamStore.getState();
    const threadMsgs = useChatStore.getState().messages[threadId] || [];
    const lastMsg = threadMsgs.length > 0 ? threadMsgs[threadMsgs.length - 1] : null;
    if (activeStream.isActiveForMessage(lastMsg?.id)) {
      activeStream.appendChunk(pending);
      const phase = this.getPhase(threadId);
      if (phase === StreamPhase.Initializing || phase === StreamPhase.StreamingPersisted) {
        this.transitionPhase(threadId, StreamPhase.StreamingBuffered);
      }
    } else {
      useChatStore.getState().appendToken(threadId, pending);
      const phase = this.getPhase(threadId);
      if (phase === StreamPhase.Initializing || phase === StreamPhase.StreamingBuffered) {
        this.transitionPhase(threadId, StreamPhase.StreamingPersisted);
      }
    }
  }

  private ensureThrottleTimer(threadId: string): void {
    if (this.throttleTimers[threadId]) return;
    this.throttleTimers[threadId] = setInterval(() => {
      if (!isActiveStreamPhase(this.getPhase(threadId))) {
        this.cleanup(threadId);
        return;
      }
      const pending = this.pendingTokens[threadId];
      if (pending) {
        this.deliverTokens(threadId, pending);
        this.pendingTokens[threadId] = '';
      }
    }, THROTTLE_INTERVAL_MS);
  }

  private finalizeThread(
    threadId: string,
    entry?: StreamEntry,
    terminalPhase: StreamPhase = StreamPhase.Settled
  ): void {
    this.transitionPhase(threadId, StreamPhase.Finalizing);
    // 3. Flush pending tokens immediately (divert-aware; see deliverTokens)
    this.flush(threadId);

    // 3b. WF-455 fast-path fold: if the display overlay buffer holds this
    // stream's text, commit it through updateLastMessageContent — it
    // sanitizes, clears the persist debounce, and saves to SQLite right
    // away. Diverted tokens bypass appendToken's scheduleMessagePersist,
    // so this fold is the only durable write for fast-path streams.
    const activeStream = useActiveStreamStore.getState();
    const preFoldMsgs = useChatStore.getState().messages[threadId] || [];
    const preFoldLast = preFoldMsgs.length > 0 ? preFoldMsgs[preFoldMsgs.length - 1] : null;
    if (activeStream.isActiveForMessage(preFoldLast?.id)) {
      const finalContent = activeStream.resetStream();
      useChatStore.getState().updateLastMessageContent(
        threadId,
        healXmlTags(finalContent || preFoldLast?.content || '')
      );
    }

    // 4. Apply healXmlTags to the last assistant message (non-overlay streams;
    // their tokens already scheduled a persist via appendToken)
    const threadMsgs = useChatStore.getState().messages[threadId] || [];
    if (threadMsgs.length > 0) {
      const last = threadMsgs[threadMsgs.length - 1];
      if (last.role === 'assistant') {
        const healed = healXmlTags(last.content || '');
        if (healed !== last.content) {
          const updatedHistory = [...threadMsgs.slice(0, -1), { ...last, content: healed }];
          useChatStore.setState((s) => ({
            messages: {
              ...s.messages,
              [threadId]: updatedHistory,
            },
          }));
        }
      }
    }

    // 5. Clean up throttle interval timers
    if (this.throttleTimers[threadId]) {
      clearInterval(this.throttleTimers[threadId]);
      delete this.throttleTimers[threadId];
    }

    // 6. Check if assistant message is empty or whitespace-only (or only unclosed reasoning that was stripped)
    let wasPruned = false;
    const currentMsgs = useChatStore.getState().messages[threadId] || [];
    if (currentMsgs.length > 0) {
      const lastMsg = currentMsgs[currentMsgs.length - 1];
      if (lastMsg.role === 'assistant') {
        const expectedPlaceholderId = entry ? entry.placeholderAssistantId : lastMsg.id;
        if (expectedPlaceholderId && lastMsg.id === expectedPlaceholderId) {
          const stripped = stripReasoning(lastMsg.content || '', false).trim();
          if (!stripped) {
            if ((lastMsg.content || '').trim() !== '') {
              useChatStore.setState((s) => {
                const cur = s.messages[threadId] || [];
                if (cur.length === 0) return {};
                const l = cur[cur.length - 1];
                if (l.id !== lastMsg.id) return {};
                return {
                  messages: {
                    ...s.messages,
                    [threadId]: [...cur.slice(0, -1), { ...l, content: '' }],
                  },
                };
              });
            }
            useChatStore.getState().removeLastEmptyAssistant(threadId);
            wasPruned = true;
          }
        }
      }
    }

    const extTurn = entry?.turn as ExtendedTurnCapture | undefined;
    const isAborted = Boolean(entry?.wasAborted || entry?.controller.signal.aborted);
    const hasError = Boolean(
      terminalPhase === StreamPhase.Error || entry?.hasError || extTurn?.hasError?.()
    );
    const effectiveTerminalPhase = hasError && !isAborted ? StreamPhase.Error : terminalPhase;

    if (entry?.turn && !entry.settled) {
      entry.settled = true;
      if (wasPruned) {
        const prunedOutcome: TurnOutcome =
          hasError && !isAborted ? 'error' : isAborted ? 'aborted' : 'empty';
        entry.turn.finish(prunedOutcome);
      } else {
        const outcome: TurnOutcome =
          hasError && !isAborted ? 'error' : isAborted ? 'aborted' : 'completed';
        const finalMetrics = entry.turn.finish(outcome);
        setTurnMetrics(finalMetrics);
        if (entry.onSettled) {
          try {
            entry.onSettled(threadId, finalMetrics);
          } catch (err) {
            console.warn('[StreamController] onSettled callback failed:', err);
          }
        }
        for (const listener of Array.from(turnSettledListeners)) {
          try {
            listener(threadId, finalMetrics);
          } catch (err) {
            console.warn('[StreamController] turnSettledListener failed:', err);
          }
        }
      }
    }

    // 7. Call useChatStore.getState().setStreamingThread(threadId, false)
    this.transitionPhase(threadId, effectiveTerminalPhase);
  }

  async startStream(
    threadId: string,
    runner: (signal: AbortSignal) => Promise<void>,
    options?: StartStreamOptions
  ): Promise<void> {
    if (this.abortControllers.has(threadId)) {
      await this.stopStream(threadId);
    }

    this.streamGenerations[threadId] = (this.streamGenerations[threadId] ?? 0) + 1;
    const generation = this.streamGenerations[threadId];

    const threadMsgs = useChatStore.getState().messages[threadId] || [];
    const lastAssistant = [...threadMsgs].reverse().find((m) => m.role === 'assistant') ?? null;
    const placeholderAssistantId = lastAssistant?.id ?? null;

    const controller = new AbortController();
    const entry: StreamEntry = {
      controller,
      placeholderAssistantId,
      generation,
      turn: options?.turn,
      onSettled: options?.onSettled,
      settled: false,
    };
    this.activeEntries.set(threadId, entry);
    this.abortControllers.set(threadId, controller);
    this.transitionPhase(threadId, StreamPhase.Initializing);

    let hadError = false;
    try {
      await runner(controller.signal);
    } catch (err: any) {
      if (controller.signal.aborted) {
        return;
      }
      hadError = true;
      entry.hasError = true;
      const extTurn = entry.turn as ExtendedTurnCapture | undefined;
      if (extTurn && !extTurn.hasError?.()) {
        extTurn.markError?.(err instanceof Error ? err.name : 'stream_error');
      }
      throw err;
    } finally {
      if (this.abortControllers.get(threadId) === controller) {
        this.cleanup(threadId, hadError ? StreamPhase.Error : StreamPhase.Settled);
      }
    }
  }

  async stopStream(threadId: string, opts?: StreamStopOptions): Promise<void> {
    const notifyBackend = opts?.notifyBackend ?? true;

    // 1. Abort local AbortController in registry for threadId
    const entry = this.activeEntries.get(threadId);
    if (entry) {
      entry.wasAborted = true;
    }
    this.activeEntries.delete(threadId);

    const controller = this.abortControllers.get(threadId);
    if (controller) {
      controller.abort();
      this.abortControllers.delete(threadId);
    }

    // 2. If Server mode: send non-blocking fetch (${apiUrl}/chat/threads/${threadId}/stop) to notify backend
    const { connectionMode, apiUrl, apiKey } = useConfigStore.getState();
    if (connectionMode === 'server' && notifyBackend && apiUrl && apiKey) {
      const normalizedUrl = normalizeUrl(apiUrl);
      const generation = entry?.generation ?? this.streamGenerations[threadId];
      const body = JSON.stringify(
        generation !== undefined ? { stream_generation: generation } : {}
      );

      fetchWithTimeout(
        `${normalizedUrl}/chat/threads/${threadId}/stop`,
        {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${apiKey.trim()}`,
            'Content-Type': 'application/json',
          },
          body,
        },
        BACKEND_STOP_TIMEOUT_MS
      ).catch((err) => {
        console.warn(`[StreamController] Backend stop notification failed for thread ${threadId}:`, err);
      });
    }

    // 3 - 7. Flush tokens, heal tags, clear timers, prune empty placeholder, setStreamingThread false
    this.finalizeThread(threadId, entry);
  }

  getPhase(threadId: string): StreamPhase {
    return getSharedStreamPhase(threadId);
  }

  isStreaming(threadId: string): boolean {
    return isActiveStreamPhase(this.getPhase(threadId));
  }

  appendChunk(threadId: string, chunk: string): void {
    const phase = this.getPhase(threadId);
    if (!isActiveStreamPhase(phase)) {
      return;
    }
    if (phase === StreamPhase.Initializing) {
      this.transitionPhase(threadId, StreamPhase.StreamingBuffered);
    }
    this.pendingTokens[threadId] = (this.pendingTokens[threadId] || '') + chunk;
    this.ensureThrottleTimer(threadId);
  }

  markStreamError(threadId: string, errorClass: string = 'stream_error'): void {
    const entry = this.activeEntries.get(threadId);
    if (!entry) return;
    entry.hasError = true;
    const extTurn = entry.turn as ExtendedTurnCapture | undefined;
    if (extTurn && !extTurn.hasError?.()) {
      extTurn.markError?.(errorClass);
    }
  }

  cleanup(threadId: string, terminalPhase: StreamPhase = StreamPhase.Settled): void {
    const entry = this.activeEntries.get(threadId);
    this.activeEntries.delete(threadId);
    this.abortControllers.delete(threadId);
    this.finalizeThread(threadId, entry, terminalPhase);
  }

  flush(threadId: string): void {
    const pending = this.pendingTokens[threadId];
    if (pending) {
      this.deliverTokens(threadId, pending);
    }
    delete this.pendingTokens[threadId];
  }

  getGeneration(threadId: string): number {
    return this.streamGenerations[threadId] ?? 0;
  }

  async abortAll(opts?: StreamStopOptions): Promise<void> {
    const threadIds = new Set<string>([
      ...this.abortControllers.keys(),
      ...this.activeEntries.keys(),
      ...Object.keys(this.throttleTimers),
      ...getActiveStreamThreadIds(),
    ]);
    await Promise.all(Array.from(threadIds).map((id) => this.stopStream(id, opts)));
  }
}

export function createStreamController(): StreamController {
  return new StreamControllerImpl();
}

export const streamController: StreamController = new StreamControllerImpl();

registerStreamControllerBridge({
  getPhase: (threadId) => streamController.getPhase(threadId),
  stopStream: (threadId) => streamController.stopStream(threadId),
  abortAll: () => streamController.abortAll(),
});

export const startStream = streamController.startStream.bind(streamController);
export const stopStream = streamController.stopStream.bind(streamController);
export const isStreaming = streamController.isStreaming.bind(streamController);
export const abortAll = streamController.abortAll.bind(streamController);
export const appendChunk = streamController.appendChunk.bind(streamController);
export const markStreamError = streamController.markStreamError.bind(streamController);
export const cleanup = streamController.cleanup.bind(streamController);
export const flush = streamController.flush.bind(streamController);
// Exposed per lower layer's design: monotonic turn generation per thread
export const getGeneration = streamController.getGeneration.bind(streamController);
