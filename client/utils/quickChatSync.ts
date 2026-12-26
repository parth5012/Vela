/**
 * Quick Chat Thread Synchronization Utility (#596, #599)
 *
 * Manages the dedicated "Quick Chat" thread and real-time message streaming
 * between the floating overlay and the main app state.
 */
import { useChatStore } from '../store/useChatStore';
import type { Message, Thread, ChatAttachment } from '../types/chat';
import { useConfigStore } from '../store/useConfigStore';
import { DEFAULT_AGENT_ID } from './agents';
import { generateUlid } from './syncIds';
import { saveThread, saveMessage } from '../db/chatRepository';
import { streamController } from './streamController';
import { runServerStream } from './serverStream';
import { streamCloudResponse } from './providers';
import {
  streamLocalLlmResponse,
  isLocalModelLoaded,
  initializeLocalModel,
} from './localLlm';
import { getCachedAgents } from '../db/agentRepository';
import { uploadChatAttachment } from './chatAttachments';
import { QUICK_CHAT_THREAD_ID } from './quickChatConstants';
import { nowMs } from './monotonicClock';
import { startTurn, type ChatEngine, type TurnCapture } from './chatTurnMetrics';
import { getLoadedModelName, isUsingMockFallback } from './localLlm';

type ExtendedTurnCapture = TurnCapture & {
  setEngine?: (engine: ChatEngine) => void;
  markError?: (cls: string) => void;
  hasError?: () => boolean;
};

export { QUICK_CHAT_THREAD_ID };

/**
 * Returns the existing Quick Chat thread or creates one if it does not yet exist.
 * Pinned and titled "Quick Chat".
 */
export function getOrCreateQuickChatThread(): Thread {
  const state = useChatStore.getState();
  const existing = state.threads.find((t) => t.id === QUICK_CHAT_THREAD_ID);
  if (existing) {
    return existing;
  }

  const defaultAgent = useConfigStore.getState().defaultAgent || DEFAULT_AGENT_ID;
  const now = new Date().toISOString();
  const newThread: Thread = {
    id: QUICK_CHAT_THREAD_ID,
    title: 'Quick Chat',
    agent: defaultAgent,
    updated_at: now,
    is_pinned: true,
  };

  useChatStore.setState((s) => ({
    threads: [newThread, ...s.threads.filter((t) => t.id !== QUICK_CHAT_THREAD_ID)],
    messages: {
      ...s.messages,
      [QUICK_CHAT_THREAD_ID]: s.messages[QUICK_CHAT_THREAD_ID] || [],
    },
  }));

  saveThread(newThread).catch(() => {});
  return newThread;
}

/**
 * Sends a message into the Quick Chat thread and streams the assistant reply.
 */
export async function sendQuickChatMessage(
  prompt: string,
  attachments?: ChatAttachment[]
): Promise<void> {
  const trimmed = prompt.trim();
  if (!trimmed && (!attachments || attachments.length === 0)) {
    return;
  }

  const thread = getOrCreateQuickChatThread();
  const threadId = QUICK_CHAT_THREAD_ID;

  // Finalize and stop any prior in-flight stream to prevent token bleed
  if (streamController.isStreaming(threadId)) {
    await streamController.stopStream(threadId);
  }

  const effectiveContent = trimmed || (attachments && attachments.length > 0 ? (attachments[0].alt_text || `[Attached ${attachments.length} image(s)]`) : '');
  const tapAt = nowMs();
  const userMsgId = generateUlid();

  const config = useConfigStore.getState();
  const connectionMode = config.connectionMode;

  let finalAttachments: ChatAttachment[] = attachments || [];
  if (attachments && attachments.length > 0 && connectionMode === 'server' && config.apiUrl && config.apiKey) {
    try {
      finalAttachments = await Promise.all(
        attachments.map(async (att) => {
          return await uploadChatAttachment({
            apiUrl: config.apiUrl!,
            apiKey: config.apiKey!,
            threadId,
            messageId: userMsgId,
            fileUri: att.storage_path,
            mimeType: att.mime_type,
            filename: att.alt_text || 'image.jpg',
            altText: att.alt_text,
          });
        })
      );
    } catch (uploadErr) {
      console.warn('[QuickChat] Attachment upload failed, using staged attachments:', uploadErr);
      finalAttachments = attachments;
    }
  }

  const userMessage: Message = {
    id: userMsgId,
    role: 'user',
    content: effectiveContent,
    created_at: new Date().toISOString(),
    attachments: finalAttachments.length > 0 ? finalAttachments : undefined,
  };

  const assistantMsgId = generateUlid();
  const assistantMessage: Message = {
    id: assistantMsgId,
    role: 'assistant',
    content: '',
    created_at: new Date().toISOString(),
  };

  useChatStore.getState().addMessage(threadId, userMessage);
  useChatStore.getState().addMessage(threadId, assistantMessage);
  saveMessage(threadId, userMessage).catch(() => {});

  if (connectionMode === 'server' && config.apiUrl && config.apiKey) {
    const serverTurn = startTurn({
      messageId: assistantMsgId,
      threadId,
      engine: 'server',
      model: config.modelName || null,
      tapAt,
    });
    await runServerStream({
      apiUrl: config.apiUrl,
      apiKey: config.apiKey,
      threadId,
      prompt: effectiveContent,
      agent: thread.agent || DEFAULT_AGENT_ID,
      syncUserEntry: userMessage,
      setAuthRequired: () => {},
      attachments: finalAttachments,
      cloudPrivacyConsent: config.cloudPrivacyConsent,
      turn: serverTurn,
    });
    return;
  }

  if (connectionMode === 'cloud') {
    const provider = config.activeCloudProvider || 'gemini';
    const providerConfig = config.cloudProviders?.[provider];
    const apiKey = config.cloudApiKeys?.[provider] || '';
    const baseUrl = providerConfig?.baseUrl;
    const agents = getCachedAgents();
    const activeAgent = agents.find((a) => a.id === thread.agent);
    const model = activeAgent?.model?.trim() || providerConfig?.model || 'gemini-1.5-flash';
    const cloudTurn = startTurn({
      messageId: assistantMsgId,
      threadId,
      engine: 'cloud',
      provider,
      model,
      tapAt,
    });

    await streamController.startStream(
      threadId,
      async (signal) => {
        try {
          const historySnapshot = useChatStore.getState().messages[threadId] || [];
          const payloadMessages = historySnapshot
            .filter((m) => m.id !== assistantMsgId)
            .map((m) => ({
              role: m.role,
              content: m.content,
            }));

          if (attachments && attachments.length > 0 && payloadMessages.length > 0) {
            payloadMessages[payloadMessages.length - 1].content += `\n[Image attachment: ${attachments.map((a) => a.alt_text || 'image').join(', ')}]`;
          }

          await streamCloudResponse({
            provider,
            apiKey,
            model,
            baseUrl,
            messages: payloadMessages,
            signal,
            turn: cloudTurn,
            onToken: (token: string) => {
              if (!signal.aborted) {
                streamController.appendChunk(threadId, token);
              }
            },
            onDone: () => {},
            onError: (error) => {
              if (signal.aborted) return;
              const errClass = (error as { kind?: string } | undefined)?.kind || 'cloud_error';
              const extTurn = cloudTurn as ExtendedTurnCapture;
              if (!extTurn.hasError?.()) {
                extTurn.markError?.(errClass);
              }
              streamController.markStreamError(threadId, errClass);
              streamController.appendChunk(
                threadId,
                `\n\n⚠️ **[${provider.toUpperCase()} Error]** ${error?.message || 'Cloud inference failed.'}`
              );
            },
          });
        } catch (err: unknown) {
          if (signal.aborted) return;
          const msg = err instanceof Error ? err.message : String(err);
          const errClass =
            (err as { kind?: string } | undefined)?.kind ||
            (err instanceof Error ? err.name : 'cloud_error');
          const extTurn = cloudTurn as ExtendedTurnCapture;
          if (!extTurn.hasError?.()) {
            extTurn.markError?.(errClass);
          }
          streamController.markStreamError(threadId, errClass);
          streamController.appendChunk(threadId, `\n\n⚠️ **Error:** ${msg || 'Streaming failed.'}`);
        }
      },
      { turn: cloudTurn }
    );
    return;
  }

  if (connectionMode === 'local') {
    const resolveLocalEngine = (): ChatEngine =>
      isUsingMockFallback()
        ? 'local-mock'
        : (config.localModelName || '').toLowerCase().includes('needle')
          ? 'local-needle'
          : 'local-gguf';
    const localTurn = startTurn({
      messageId: assistantMsgId,
      threadId,
      engine: resolveLocalEngine(),
      model: getLoadedModelName() || config.localModelName || null,
      tapAt,
    });
    const extLocalTurn = localTurn as ExtendedTurnCapture;
    await streamController.startStream(
      threadId,
      async (signal) => {
        if (signal.aborted) return;
        try {
          if (!isLocalModelLoaded) {
            try {
              await initializeLocalModel();
            } catch (initErr: unknown) {
              if (signal.aborted) return;
              const initMsg = initErr instanceof Error ? initErr.message : String(initErr);
              extLocalTurn.markError?.('local_init_error');
              streamController.markStreamError(threadId, 'local_init_error');
              streamController.appendChunk(
                threadId,
                `\n\n⚠️ **Local Model Error:** ${initMsg || 'Local model is not loaded. Download and initialize it in Settings.'}`
              );
              return;
            }
          }
          if (signal.aborted) return;
          if (!isLocalModelLoaded) {
            extLocalTurn.markError?.('local_not_loaded');
            streamController.markStreamError(threadId, 'local_not_loaded');
            streamController.appendChunk(
              threadId,
              '\n\n⚠️ **Local Model Error:** Local model is not loaded. Please initialize a model in Settings.'
            );
            return;
          }

          extLocalTurn.setEngine?.(resolveLocalEngine());
          if (isUsingMockFallback()) {
            localTurn.setSimulated(true);
          }

          const generator = streamLocalLlmResponse(
            effectiveContent,
            (token: string) => {
              if (!signal.aborted) {
                streamController.appendChunk(threadId, token);
              }
            },
            signal,
            { turn: localTurn }
          );
          for await (const _ of generator) {
            if (signal.aborted) break;
          }
        } catch (err: unknown) {
          if (signal.aborted) return;
          const msg = err instanceof Error ? err.message : String(err);
          const errClass = err instanceof Error ? err.name : 'local_error';
          if (!extLocalTurn.hasError?.()) {
            extLocalTurn.markError?.(errClass);
          }
          streamController.markStreamError(threadId, errClass);
          streamController.appendChunk(
            threadId,
            `\n\n⚠️ **Local Inference Error:** ${msg || 'Local inference failed.'}`
          );
        }
      },
      { turn: localTurn }
    );
    return;
  }

  const fallbackTurn = startTurn({
    messageId: assistantMsgId,
    threadId,
    engine: 'local-mock',
    model: 'unconfigured',
    tapAt,
    isSimulated: true,
  });
  await streamController.startStream(
    threadId,
    async (signal) => {
      if (signal.aborted) return;
      fallbackTurn.markRequestStart();
      fallbackTurn.markFirstToken();
      const response = 'Vela Quick Chat is ready. Please configure your API key or connection in Settings to enable live assistant responses.';
      fallbackTurn.addChars(response.length);
      streamController.appendChunk(threadId, response);
    },
    { turn: fallbackTurn }
  );
}
