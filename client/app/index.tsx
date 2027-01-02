import React, { useState, useMemo, useCallback, useEffect } from 'react';
import {
  AppState,
  View,
  Text,
  StyleSheet,
  TextInput,
  KeyboardAvoidingView,
  Platform,
  Keyboard,
  Alert,
  ScrollView,
  Animated,
  Modal,
} from 'react-native';
import { FlashList, type FlashListRef, type FlashListProps } from '@shopify/flash-list';
import { LinearGradient } from 'expo-linear-gradient';
import PressableScale from '../components/ui/PressableScale';
import Svg, { Path } from 'react-native-svg';
import { DURATIONS, EASING } from '../utils/motion';
import { useReducedMotion } from '../hooks/useReducedMotion';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as FileSystem from 'expo-file-system/legacy';
import MessageOptionsModal from '../components/ui/MessageOptionsModal';
import MarkdownViewerOverlay from '../components/ui/MarkdownViewerOverlay';
import { useActiveStreamStore } from '../store/useActiveStreamStore';
import { healXmlTags } from '../utils/xmlHealer';
import { useConfigStore } from '../store/useConfigStore';
import type { SuggestionStarter } from '../store/useConfigStore';
import type { ConnectionMode } from '../types/connection';
import { usePluginStore } from '../store/usePluginStore';
import { mergeStarterSources } from '../utils/pluginStarters';
import { useChatStore } from '../store/useChatStore';
import type { Message, Thread } from '../types/chat';
import { isToolMarked, markToolExecuted, ensureThreadLoaded, loadMessagesPage } from '../db/chatRepository';
import { fetchThreadHistory } from '../utils/history';
import { parseSafeDate } from '../utils/date';
import { useAurora } from '../hooks/useAurora';
import RichText from '../components/chat/RichText';
import MessageItem from '../components/chat/MessageItem';
import MessageRow, { type MessageRowProps } from '../components/chat/MessageRow';
import BubbleFooter from '../components/chat/BubbleFooter';
import DateDividerPill from '../components/chat/DateDividerPill';
import { buildChatFeedItems, type ChatFeedItem } from '../utils/chatFeed';
import { runServerStream } from '../utils/serverStream';
import { streamController } from '../utils/streamController';
import { isActiveStreamPhase, useThreadStreamPhase } from '../utils/streamPhase';
import CollapsibleBlock from '../components/chat/CollapsibleBlock';
import { getCachedParse } from '../utils/parseCache';
import SourceCard from '../components/chat/SourceCard';
import Grain from '../components/ui/Grain';
import { styles } from '../styles/indexStyles';
import { pickChatImages, uploadChatAttachment, type PickedImageFile } from '../utils/chatAttachments';
import AttachmentPickerTray from '../components/chat/AttachmentPickerTray';
import SendStopButton from '../components/chat/SendStopButton';
import type { ChatAttachment } from '../types/chat';
import { useRouter } from 'expo-router';
import { useBrowserStore } from '../store/useBrowserStore';
import { useGoogleAuthStore } from '../store/useGoogleAuthStore';
import { perfTracker } from '../utils/perfTracker';
import { nowMs } from '../utils/monotonicClock';
import { startTurn, type TurnCapture } from '../utils/chatTurnMetrics';
import { setTurnMetrics } from '../store/useTurnMetricsStore';
import { record } from '../utils/metrics';
import { METRIC_NAMES } from '../utils/metricsCatalog';

// Importing local mode modules
import { initializeLocalModel, streamLocalLlmResponse, getLoadedModelName, isUsingMockFallback, isLocalLlmDown, isStoredModelUsable, localModelStorageKey, LOCAL_MODELS } from '../utils/localLlm';
import {
  downloadResumableWithFallback,
  resolveModelDownloadSpec,
  verifyDownloadedModelArtifact,
} from '../utils/modelGate';
import { hashLocalFileSha256 } from '../utils/sha256';
import { compileLocalPrompt } from '../utils/promptCompiler';
import { parseAndExecuteTools } from '../utils/toolProxy';
import { streamCloudResponse } from '../utils/providers';
import { buildContextMessages } from '../utils/providers/context';
import { buildLocalPromptBlock } from '../utils/standalonePrompt';
import { buildVercelCloudTools } from '../utils/cloudTools';
import {
  formatLiquidDecisionCallTag,
  parseLiquidDecisionEnvelope,
  prepareAndEstimateDecisionArgs,
  unescapeCallTagAttribute,
} from '../utils/liquidDecisionTool';
import { ensureDecisionConsent } from '../utils/liquidDecisionConsent';
import { LiquidDecisionCard } from '../components/chat/LiquidDecisionCard';
import { useDecisionResultsStore } from '../store/useDecisionResultsStore';
import { saveMemory, deleteMemory } from '../db/memoryRepository';
import { filterAvailable } from '../utils/toolRegistry';
import { isSkillCommand, SKILL_PROMPTS, SKILL_METADATA } from '../utils/skillPrompts';
import type { SkillId } from '../utils/skillPrompts';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { evaluateSafety } from '../utils/safetyManager';
import { deriveSafetyTier, type SafetyTierLabel } from '../utils/deriveSafetyTier';
import { executeDeviceAction, sendDeviceResponse } from '../utils/deviceActionExecutor';
import { isShizukuTool } from '../utils/shizuku';
import {
  checkPermission,
  getRationale,
  requestPermission,
  shouldPrompt,
  type OSPermission,
} from '../utils/permissionManager';
import { getMissingSetupPermissions, getMissingSetupIntegrations } from '../utils/setupPermissions';
import { deriveShizukuState, type ShizukuStatus } from '../utils/shizuku';
import DeviceAgentNative from '../modules/device-agent';
import PermissionRequestCard from '../components/chat/PermissionRequestCard';
import { useVoiceInput } from '../hooks/useVoiceInput';
import VoiceRecordingBar from '../components/chat/VoiceRecordingBar';
import VoiceConsentModal from '../components/chat/VoiceConsentModal';

import { resolveAgentPrompt, resolveNewThreadAgent } from '../utils/agents';
import type { Agent } from '../utils/agents';
import { overlayRemoteAgents, getCachedAgents } from '../db/agentRepository';
import { saveMessages } from '../db/chatRepository';
import { useAgents } from '../hooks/useAgents';
import { useMessageActions } from '../hooks/useMessageActions';
import { generateUlid } from '../utils/syncIds';
import { generateUuidV4 } from '../utils/uuid';

// WF-447-06: the empty chat state is one authored feeling-curve beat, not a
// generic placeholder. One headline (<= 8 words), one line of subtext
// (<= 20 words), one primary CTA. Word caps are pinned by
// __tests__/emptyState.test.tsx; copy rules are pinned by docs/DESIGN.md.
export const EMPTY_HEADLINE = 'Ask once. It does the thing.';
export const EMPTY_SUBTEXT =
  'Describe what you need. Vela answers in one composed reply and can run the task on your device.';
export const EMPTY_CTA_LABEL = 'Ask your first question';
const EMPTY_MESSAGES: Message[] = [];

const generateId = (_prefix: string) => {
  // T5 (#253): cursor-safe IDs are pure ULIDs. The prefix argument is kept so
  // existing call sites stay readable (`generateId('msg_user')`), but it is
  // intentionally NOT embedded: any constant prefix would make
  // `sync_pull`'s `id > cursor ORDER BY id` sort by type first and skip rows
  // across pages (finding-009). See utils/syncIds.ts.
  return generateUlid();
};

const resolveAssistantPlaceholderId = (threadId: string, explicitId?: string): string => {
  if (explicitId) return explicitId;
  const threadMsgs = useChatStore.getState().messages[threadId] || [];
  for (let i = threadMsgs.length - 1; i >= 0; i--) {
    if (threadMsgs[i].role === 'assistant') {
      return threadMsgs[i].id;
    }
  }
  return generateId('msg_assistant');
};

// Shared implementation of the local prompt compiling, token streaming, and tool execution
export const streamLocalResponse = async (
  threadId: string,
  userQuery: string,
  historyList: Message[],
  assistantMsgId?: string,
  tapAt?: number
) => {
  const cfg = useConfigStore.getState();
  const localEngine = isUsingMockFallback()
    ? 'local-mock'
    : (cfg.localModelName || '').toLowerCase().includes('needle')
      ? 'local-needle'
      : 'local-gguf';
  const localTurn = startTurn({
    messageId: resolveAssistantPlaceholderId(threadId, assistantMsgId),
    threadId,
    engine: localEngine,
    model: getLoadedModelName() || cfg.localModelName || null,
    tapAt,
  });
  try {
    await streamController.startStream(threadId, async (signal) => {
      let iterationCount = 0;
      try {
        if (signal.aborted) return;
        await initializeLocalModel();
        if (isUsingMockFallback()) {
          localTurn.setEngine('local-mock');
        }
        if (signal.aborted) return;

        let currentHistory = [...historyList];
        let hasMoreIterations = true;

        try {
          while (hasMoreIterations && iterationCount < 5) {
            if (signal.aborted) return;
            iterationCount++;
            hasMoreIterations = false;

            const activeThread = useChatStore.getState().threads.find((t) => t.id === threadId);
            const selectedAgentId = activeThread?.agent || 'personal assistant';
            const agents = getCachedAgents();
            const agentPrompt = resolveAgentPrompt(selectedAgentId, agents);

            // Inject active skill prompt if set (standalone mode)
            const threadSkill = activeThread?.active_skill as SkillId | undefined;
            let skillAugmented = threadSkill && SKILL_PROMPTS[threadSkill]
              ? `${agentPrompt}\n\n# Active Skill Instructions\n${SKILL_PROMPTS[threadSkill]}`
              : agentPrompt;

            const localToolsBlock = buildLocalPromptBlock();
            if (localToolsBlock) {
              skillAugmented = `${skillAugmented}\n\n# Available Tools\n${localToolsBlock}`;
            }

            const { localModelName, apiUrl, apiKey, connectionMode } = useConfigStore.getState();

            // 2. Compile prompt using LLM native chat template
            const compiledPrompt = compileLocalPrompt({
              systemPrompt: skillAugmented,
              history: currentHistory,
              query: userQuery,
              compactInstructions: "Format calls as <call name=\"tool\">PARAMS</call>.",
              toolDeclarations: filterAvailable('local').map((t) => t.name),
              modelName: localModelName,
            });

            // 3. Stream response from local inference engine
            const STREAM_TIMEOUT_MS = 120000; // 2 minutes max per iteration
            const streamStartTime = nowMs();
            const currentIteration = iterationCount;
            const iterationTurn: TurnCapture = {
              ...localTurn,
              markModelLoaded: (ms, opts) => {
                if (currentIteration === 1) {
                  localTurn.markModelLoaded(ms, opts);
                }
              },
              setTokens: (prompt, completion) => {
                localTurn.addTokens(prompt, completion);
              },
            };

            const generator = streamLocalLlmResponse(
              compiledPrompt,
              (token) => {
                if (!signal.aborted) {
                  streamController.appendChunk(threadId, token);
                }
              },
              signal,
              { turn: iterationTurn }
            );

            try {
              for await (const _ of generator) {
                if (signal.aborted) break;
                if (nowMs() - streamStartTime > STREAM_TIMEOUT_MS) {
                  console.warn('[streamLocalResponse] Stream timeout reached, forcing stop');
                  break;
                }
              }
            } catch (genError: any) {
              if (signal.aborted) return;
              console.warn('[streamLocalResponse] Generator error:', genError);
            }

            if (isUsingMockFallback()) {
              localTurn.setEngine('local-mock');
            }

            if (signal.aborted) return;

            // Flush any pending token chunks before checking tools
            streamController.flush(threadId);

            // 4. Check if generated content contains tool invocation requests
            const currentMessagesSnapshot = useChatStore.getState().messages[threadId] || [];
            const lastMessageSnapshot = currentMessagesSnapshot[currentMessagesSnapshot.length - 1];

            if (lastMessageSnapshot && lastMessageSnapshot.role === 'assistant') {
              if (signal.aborted) return;

              const { hasInvocations, updatedContent } = await parseAndExecuteTools(
                lastMessageSnapshot.content,
                threadId,
                apiUrl,
                apiKey,
                connectionMode
              );

              if (signal.aborted) return;

              if (hasInvocations) {
                // Update local message state with response content directly without going through guarded setHistory
                const updatedLastMessage = { ...lastMessageSnapshot, content: updatedContent };
                const updatedHistory = [...currentMessagesSnapshot.slice(0, -1), updatedLastMessage];
                useChatStore.setState((s) => ({
                  messages: {
                    ...s.messages,
                    [threadId]: updatedHistory,
                  },
                }));
                saveMessages(threadId, updatedHistory).catch(() => {});

                // Fetch latest history and loop back for another model reasoning pass
                currentHistory = updatedHistory;
                hasMoreIterations = true;
              }
            }
          }
        } finally {
          if (iterationCount > 0) {
            record(METRIC_NAMES.LOCAL_ITERATIONS, iterationCount);
          }
        }
      } catch (e: any) {
        if (signal.aborted) return;
        console.error("[Local Stream Error]:", e);
        localTurn.markError(e instanceof Error ? e.name : 'local_error');
        streamController.appendChunk(threadId, `\n\n⚠️ **Local Inference Error:** ${e?.message || 'Inference engine failed.'}`);
      }
    }, { turn: localTurn });
  } catch (e: any) {
    console.error('[streamLocalResponse] Error:', e);
    localTurn.markError(e instanceof Error ? e.name : 'local_error');
    localTurn.finish('error');
  }
};

// Shared implementation of cloud model prompt compiling, token streaming, and tool execution
export const streamCloudChatResponse = async (
  threadId: string,
  historyList: Message[],
  assistantMsgId?: string,
  tapAt?: number
) => {
  const preCfg = useConfigStore.getState();
  const preProvider = preCfg.activeCloudProvider || 'gemini';
  const preProviderConfig = preCfg.cloudProviders?.[preProvider];
  const preThread = useChatStore.getState().threads.find((t) => t.id === threadId);
  const preAgentId = preThread?.agent || 'personal assistant';
  const preAgent = getCachedAgents().find((candidate) => candidate.id === preAgentId);
  const preModel = preAgent?.model?.trim() || preProviderConfig?.model || 'gemini-1.5-flash';
  const cloudAssistantMsgId = resolveAssistantPlaceholderId(threadId, assistantMsgId);
  const cloudTurn = startTurn({
    messageId: cloudAssistantMsgId,
    threadId,
    engine: 'cloud',
    provider: preProvider,
    model: preModel,
    tapAt,
  });
  try {
    await streamController.startStream(threadId, async (signal) => {
      const config = useConfigStore.getState();
      const provider = config.activeCloudProvider || 'gemini';
      const providerConfig = config.cloudProviders?.[provider];
      const apiKey = config.cloudApiKeys?.[provider] || '';

      const threads = useChatStore.getState().threads;
      const activeThread = threads.find((t) => t.id === threadId);
      const selectedAgentId = activeThread?.agent || 'personal assistant';
      const agents = getCachedAgents();
      const activeAgent = agents.find((candidate) => candidate.id === selectedAgentId);
      const agentPrompt = resolveAgentPrompt(selectedAgentId, agents);

      // Inject active skill prompt if set (standalone mode)
      const cloudThreadSkill = activeThread?.active_skill as SkillId | undefined;
      const cloudSkillAugmented = cloudThreadSkill && SKILL_PROMPTS[cloudThreadSkill]
        ? `${agentPrompt}\n\n# Active Skill Instructions\n${SKILL_PROMPTS[cloudThreadSkill]}`
        : agentPrompt;

      const systemPromptToUse = config.systemPromptEnabled === false ? undefined : cloudSkillAugmented;

      const contextMessages = buildContextMessages(historyList, {
        maxMessages: config.contextCompression ? 30 : 100,
      });

      const pendingDecisionArgsQueue: Record<string, unknown>[] = [];
      try {
        const cloudTools = await buildVercelCloudTools(
          {},
          {
            evaluateSafety,
            signal,
            memoryStore: {
              saveMemory: (_convId, fact) => saveMemory(threadId, fact),
              deleteMemory: (_convId, fact) => deleteMemory(threadId, fact),
            },
          },
          {
            onToolCall: (call) => {
              if (signal.aborted) {
                const err = new Error('AbortError');
                err.name = 'AbortError';
                throw err;
              }
              if (call.toolName === 'liquid_decision') {
                pendingDecisionArgsQueue.push(call.args || {});
              }
              streamController.appendChunk(threadId, `\n\n🔧 *Executing ${call.toolName}...*\n`);
            },
            onToolResult: (res) => {
              if (signal.aborted) {
                const err = new Error('AbortError');
                err.name = 'AbortError';
                throw err;
              }
              if (res.toolName === 'liquid_decision') {
                let matchedArgs: Record<string, unknown> = {};
                if (pendingDecisionArgsQueue.length > 0) {
                  let envelopeQuestionsKey: string | null = null;
                  try {
                    const parsed = JSON.parse(String(res.result?.output || ''));
                    if (parsed?.questions && typeof parsed.questions === 'object') {
                      envelopeQuestionsKey = JSON.stringify(parsed.questions);
                    }
                  } catch {
                    // fallback to FIFO dequeue
                  }
                  const idx = envelopeQuestionsKey
                    ? pendingDecisionArgsQueue.findIndex((candidate) => {
                        let normalizedCandidateQ: unknown = candidate.questions ?? null;
                        if (typeof normalizedCandidateQ === 'string') {
                          try {
                            normalizedCandidateQ = JSON.parse(normalizedCandidateQ);
                          } catch {
                            return false;
                          }
                        }
                        return JSON.stringify(normalizedCandidateQ) === envelopeQuestionsKey;
                      })
                    : -1;
                  matchedArgs =
                    idx >= 0
                      ? pendingDecisionArgsQueue.splice(idx, 1)[0]
                      : (pendingDecisionArgsQueue.shift() ?? {});
                }
                if (res.result?.output) {
                  streamController.appendChunk(
                    threadId,
                    `\n${formatLiquidDecisionCallTag(matchedArgs, res.result.output)}\n`
                  );
                } else {
                  streamController.appendChunk(threadId, `\n⚠️ *Tool output: ${res.result?.output}*\n`);
                }
              } else if (!res.result?.success) {
                streamController.appendChunk(threadId, `\n⚠️ *Tool output: ${res.result?.output}*\n`);
              }
            },
          }
        );

        if (signal.aborted) return;

        await streamCloudResponse({
          provider,
          apiKey,
          model: activeAgent?.model?.trim() || providerConfig?.model || 'gemini-1.5-flash',
          baseUrl: providerConfig?.baseUrl,
          systemPrompt: systemPromptToUse,
          temperature: config.temperature,
          maxTokens: config.maxTokens,
          messages: contextMessages,
          tools: cloudTools,
          signal,
          turn: cloudTurn,
          onToken: (chunk) => {
            if (!signal.aborted) {
              streamController.appendChunk(threadId, chunk);
            }
          },
          onDone: () => {},
          onError: (error: any) => {
            if (signal.aborted) return;
            const errClass =
              (error as { kind?: string })?.kind ||
              (error instanceof Error ? error.name : 'cloud_error');
            cloudTurn.markError(errClass);
            const errText = `⚠️ **[${provider.toUpperCase()} Error]** ${error?.message || 'Cloud inference failed.'}`;
            const cur = useChatStore.getState().messages[threadId] || [];
            const last = cur[cur.length - 1];
            if (last?.role === 'assistant') {
              streamController.appendChunk(threadId, `\n\n${errText}`);
            } else {
              useChatStore.getState().addMessage(threadId, {
                id: cloudAssistantMsgId,
                role: 'assistant',
                content: errText,
                created_at: new Date().toISOString(),
              });
            }
          },
        });
      } catch (e: any) {
        if (signal.aborted || e?.name === 'AbortError') return;
        console.error('[Cloud Stream Error]:', e);
        const errClass =
          (e as { kind?: string })?.kind ||
          (e instanceof Error ? e.name : 'cloud_error');
        cloudTurn.markError(errClass);
        const errText = `⚠️ **[${provider.toUpperCase()} Error]** ${e?.message || 'Cloud inference failed.'}`;
        const cur = useChatStore.getState().messages[threadId] || [];
        const last = cur[cur.length - 1];
        if (last?.role === 'assistant') {
          streamController.appendChunk(threadId, `\n\n${errText}`);
        } else {
          useChatStore.getState().addMessage(threadId, {
            id: cloudAssistantMsgId,
            role: 'assistant',
            content: errText,
            created_at: new Date().toISOString(),
          });
        }
      }
    }, { turn: cloudTurn });
  } catch (e: any) {
    console.error('[streamCloudChatResponse] Error:', e);
    cloudTurn.markError(e instanceof Error ? e.name : 'cloud_error');
    cloudTurn.finish('error');
  }
};

export function handleSendPressAction(params: {
  isCurrentThreadStreaming: boolean;
  activeThreadId: string | null;
  input: string;
  hasAttachments?: boolean;
  onStop: (threadId: string) => void | Promise<void>;
  onSend: () => void | Promise<void>;
  onSendWelcome: (input: string) => void | Promise<void>;
}): void {
  // While streaming, the button acts as "Stop" — onStop owns the abort path.
  if (params.isCurrentThreadStreaming && params.activeThreadId) {
    params.onStop(params.activeThreadId);
    return;
  }
  if (params.activeThreadId) {
    Promise.resolve(params.onSend()).catch((err) => console.error('[handleSendPress] error:', err));
    return;
  }
  if (!params.input.trim() && !params.hasAttachments) return;
  Promise.resolve(params.onSendWelcome(params.input)).catch((err) => console.error('[handleSendPress] error:', err));
}

type AuroraBundle = ReturnType<typeof useAurora>;

/**
 * WF-447-06: the empty chat state, rendered both on the no-thread welcome
 * screen and inside a thread with zero messages. Recognition beat of the
 * feeling curve: the brand, one headline, one line of subtext and exactly one
 * primary action; starters and the agent picker stay quiet below it. The whole
 * block is the state's single animated element: one ease-out entrance
 * (opacity + slight rise, reveal duration, native driver). Reduced motion
 * keeps the fade and drops the travel.
 */
export function EmptyChatState({
  colors,
  sizes,
  aurora,
  onPressAsk,
  starters,
  onSelectStarter,
  agents,
  currentAgentId,
  onSelectAgent,
}: {
  colors: AuroraBundle['colors'];
  sizes: AuroraBundle['sizes'];
  aurora: AuroraBundle['aurora'];
  onPressAsk: () => void;
  /** Welcome variant only: quiet starter prompts under the primary action. */
  starters?: SuggestionStarter[];
  onSelectStarter?: (starter: SuggestionStarter) => void;
  agents?: Agent[];
  currentAgentId?: string;
  onSelectAgent?: (agentId: string) => void;
}) {
  const reducedMotion = useReducedMotion();
  const entrance = React.useRef(new Animated.Value(0)).current;

  React.useEffect(() => {
    Animated.timing(entrance, {
      toValue: 1,
      duration: DURATIONS.reveal,
      easing: EASING.out,
      useNativeDriver: true,
    }).start();
  }, [entrance]);

  const showStarters = !!starters?.length && !!onSelectStarter;
  const showAgents = !!agents?.length && !!onSelectAgent;

  return (
    <Animated.View
      testID="empty-state-root"
      style={[
        styles.emptyContainer,
        {
          opacity: entrance,
          transform: [
            {
              translateY: reducedMotion
                ? 0
                : entrance.interpolate({ inputRange: [0, 1], outputRange: [14, 0] }),
            },
          ],
        },
      ]}
    >
      <Text
        testID="empty-headline"
        style={[styles.emptyHeadline, { color: colors.text, fontSize: sizes.title, letterSpacing: sizes.titleLetterSpacing }]}
      >
        {EMPTY_HEADLINE}
      </Text>
      <Text
        testID="empty-subtext"
        style={[
          styles.emptySubtext,
          {
            color: colors.textDark === '#5E5B6B' ? '#E0DCED' : '#2A2433',
            opacity: 1,
            fontWeight: '400',
            fontSize: sizes.text - 1,
            lineHeight: sizes.lineHeight,
            letterSpacing: sizes.letterSpacing,
          },
        ]}
      >
        {EMPTY_SUBTEXT}
      </Text>

      <PressableScale
        testID="empty-cta"
        accessibilityLabel={EMPTY_CTA_LABEL}
        accessibilityRole="button"
        onPress={onPressAsk}
        style={[styles.emptyCta, { backgroundColor: aurora.acc1 }]}
      >
        <Text style={[styles.emptyCtaText, { color: aurora.onAccent, fontSize: sizes.text }]}>
          {EMPTY_CTA_LABEL}
        </Text>
      </PressableScale>

      {showStarters && (
        <>
          <Text style={[styles.sectionTitleLabel, { color: colors.text, fontSize: sizes.text }]}>Suggestions</Text>
          <View style={styles.suggestionsContainer}>
            {starters!.map((item, idx) => (
              <PressableScale
                key={idx}
                scaleTo={0.98}
                accessibilityLabel={`Suggestion: ${item.label}`}
                style={({ pressed }) => [
                  styles.suggestionCard,
                  { backgroundColor: colors.card, borderColor: colors.border, borderRadius: 999 },
                  pressed && { borderColor: aurora.acc1, backgroundColor: aurora.acc1 + '1A', opacity: 0.95 }
                ]}
                onPress={() => onSelectStarter!(item)}
              >
                <Text style={[styles.suggestionText, { color: colors.text, fontSize: sizes.text - 1 }]}>
                  <Text style={{ color: aurora.acc1, fontWeight: '700' }}>{item.label}</Text>
                  {': '}<Text style={{ color: colors.textMuted }}>"{item.text}"</Text>
                </Text>
              </PressableScale>
            ))}
          </View>
        </>
      )}

      {showAgents && (
        <>
          <Text style={[styles.sectionTitleLabel, { color: colors.text, fontSize: sizes.text }]}>
            Choose Agent
          </Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.agentScrollContainer}>
            {agents!.map((p) => {
              const isSelected = currentAgentId === p.id;
              return (
                <PressableScale
                  key={p.id}
                  scaleTo={0.96}
                  accessibilityState={{ selected: isSelected }}
                  accessibilityLabel={`${p.name} agent`}
                  style={({ pressed }) => [
                    styles.agentPill,
                    { backgroundColor: colors.card, borderColor: colors.border, borderRadius: 999 },
                    isSelected && { backgroundColor: aurora.acc1, borderColor: aurora.acc1 },
                    pressed && { opacity: 0.85 }
                  ]}
                  onPress={() => onSelectAgent!(p.id)}
                >
                  <Text style={[styles.agentPillText, { color: isSelected ? aurora.onAccent : colors.textMuted, fontSize: sizes.sub }]}>
                    {p.icon} {p.name}
                  </Text>
                </PressableScale>
              );
            })}
          </ScrollView>
        </>
      )}
    </Animated.View>
  );
}

/**
 * WF-447-06 peak device: bubble entrance. The assistant answer arrives ONCE
 * with a single ease-out entrance (opacity + slight rise, reveal duration,
 * native driver) and then fills in as one composed block. The other two peak
 * devices are deliberately static: no streaming progress bar exists, and the
 * send button is a plain Send/Stop state swap. The entrance plays only when
 * the row mounts while its message is the one currently streaming, so history
 * bubbles never re-animate. Reduced motion keeps the fade, drops the rise.
 */
function AnimatedAnswerEntrance({
  reducedMotion,
  children,
}: {
  reducedMotion: boolean;
  children: React.ReactNode;
}) {
  const progress = React.useRef(new Animated.Value(0)).current;

  React.useEffect(() => {
    const anim = Animated.timing(progress, {
      toValue: 1,
      duration: DURATIONS.reveal,
      easing: EASING.out,
      useNativeDriver: true,
    });
    anim.start();
    return () => anim.stop();
  }, [progress]);

  return (
    <Animated.View
      style={[
        styles.answerEntrance,
        {
          opacity: progress,
          transform: [
            {
              translateY: reducedMotion
                ? 0
                : progress.interpolate({ inputRange: [0, 1], outputRange: [10, 0] }),
            },
          ],
        },
      ]}
    >
      {children}
    </Animated.View>
  );
}

function AssistantAnswerEntrance({
  animate,
  reducedMotion,
  children,
}: {
  animate: boolean;
  reducedMotion: boolean;
  children: React.ReactNode;
}) {
  const [shouldAnimate, setShouldAnimate] = useState(animate);
  if (animate && !shouldAnimate) {
    setShouldAnimate(true);
  }
  if (!shouldAnimate) {
    return <>{children}</>;
  }
  return (
    <AnimatedAnswerEntrance reducedMotion={reducedMotion}>
      {children}
    </AnimatedAnswerEntrance>
  );
}

const CHAT_FEED_DRAW_DISTANCE = Platform.OS === 'android' ? 300 : 250;

const getChatFeedItemType = (item: ChatFeedItem) =>
  item.type === 'date_divider' ? 'date_divider' : item.message.role;

const getChatFeedItemKey = (item: ChatFeedItem) =>
  item.type === 'date_divider' ? item.id : item.message.id;

interface ChatActionBarHandlers {
  onViewContent: (content: string) => void;
  onCopyCodeBlocks: (content: string) => void | Promise<void>;
  onRegenerate: (message: Message) => void | Promise<void>;
  onToggleRaw: (messageId: string) => void;
  onBranch: (message: Message) => void | Promise<void>;
  onDownloadMd: (message: Message) => void | Promise<void>;
  onShowInfo: (message: Message) => void;
}

function ChatMessageActionBar({
  message,
  isUser,
  colors,
  sizes,
  onCopyText,
  actionHandlersRef,
}: {
  message: Message;
  isUser: boolean;
  colors: AuroraBundle['colors'];
  sizes: AuroraBundle['sizes'];
  onCopyText: (text: string) => void;
  actionHandlersRef: React.RefObject<ChatActionBarHandlers>;
}) {
  return (
    <View style={styles.actionBar}>
      <PressableScale accessibilityLabel="Copy message text" style={[styles.actionBtn, { backgroundColor: colors.card, borderColor: colors.border }]} onPress={() => onCopyText(message.content)}>
        <Text style={[styles.actionBtnText, { color: colors.textMuted, fontSize: sizes.sub }]}>Copy</Text>
      </PressableScale>
      {!isUser && (
        <>
          <PressableScale accessibilityLabel="View message source" style={[styles.actionBtn, { backgroundColor: colors.card, borderColor: colors.border }]} onPress={() => actionHandlersRef.current.onViewContent(message.content)}>
            <Text style={[styles.actionBtnText, { color: colors.textMuted, fontSize: sizes.sub }]}>View</Text>
          </PressableScale>
          <PressableScale accessibilityLabel="Copy code blocks" style={[styles.actionBtn, { backgroundColor: colors.card, borderColor: colors.border }]} onPress={() => { Promise.resolve(actionHandlersRef.current.onCopyCodeBlocks(message.content)).catch((err) => console.error('[actionBar:copyCode] error:', err)); }}>
            <Text style={[styles.actionBtnText, { color: colors.textMuted, fontSize: sizes.sub }]}>Code</Text>
          </PressableScale>
          <PressableScale accessibilityLabel="Regenerate response" style={[styles.actionBtn, { backgroundColor: colors.card, borderColor: colors.border }]} onPress={() => { Promise.resolve(actionHandlersRef.current.onRegenerate(message)).catch((err) => console.error('[actionBar:regenerate] error:', err)); }}>
            <Text style={[styles.actionBtnText, { color: colors.textMuted, fontSize: sizes.sub }]}>Retry</Text>
          </PressableScale>
          <PressableScale accessibilityLabel="Toggle raw view" style={[styles.actionBtn, { backgroundColor: colors.card, borderColor: colors.border }]} onPress={() => actionHandlersRef.current.onToggleRaw(message.id)}>
            <Text style={[styles.actionBtnText, { color: colors.textMuted, fontSize: sizes.sub }]}>Raw</Text>
          </PressableScale>
        </>
      )}
      <PressableScale accessibilityLabel="Branch conversation" style={[styles.actionBtn, { backgroundColor: colors.card, borderColor: colors.border }]} onPress={() => { Promise.resolve(actionHandlersRef.current.onBranch(message)).catch((err) => console.error('[actionBar:branch] error:', err)); }}>
        <Text style={[styles.actionBtnText, { color: colors.textMuted, fontSize: sizes.sub }]}>Branch</Text>
      </PressableScale>
      <PressableScale accessibilityLabel="Download as Markdown" style={[styles.actionBtn, { backgroundColor: colors.card, borderColor: colors.border }]} onPress={() => { Promise.resolve(actionHandlersRef.current.onDownloadMd(message)).catch((err) => console.error('[actionBar:download] error:', err)); }}>
        <Text style={[styles.actionBtnText, { color: colors.textMuted, fontSize: sizes.sub }]}>Download</Text>
      </PressableScale>
      <PressableScale accessibilityLabel="Message details" style={[styles.actionBtn, { backgroundColor: colors.card, borderColor: colors.border }]} onPress={() => actionHandlersRef.current.onShowInfo(message)}>
        <Text style={[styles.actionBtnText, { color: colors.textMuted, fontSize: sizes.sub }]}>Info</Text>
      </PressableScale>
    </View>
  );
}

interface ChatFeedListProps {
  data: ChatFeedItem[];
  colors: AuroraBundle['colors'];
  sizes: AuroraBundle['sizes'];
  aurora: AuroraBundle['aurora'];
  theme: AuroraBundle['theme'];
  accentHex: string;
  isLocalMode: boolean;
  agentName: string;
  showRawMap: Record<string, boolean>;
  activeMenuMessageId: string | null;
  streamingMessageId: string | null;
  reduceMotion: boolean;
  showPerfChip?: boolean;
  onScroll: NonNullable<FlashListProps<ChatFeedItem>['onScroll']>;
  onLongPress: (msg: Message) => void;
  onCopyText: (text: string) => void;
  renderSegment: MessageRowProps['renderSegment'];
  actionHandlersRef: React.RefObject<ChatActionBarHandlers>;
  hasMoreOlder?: boolean;
  loadingOlder?: boolean;
  onLoadOlder?: () => void;
}

const ChatFeedList = React.memo(
  React.forwardRef<FlashListRef<ChatFeedItem>, ChatFeedListProps>(function ChatFeedList(
    {
      data,
      colors,
      sizes,
      aurora,
      theme,
      accentHex,
      isLocalMode,
      agentName,
      showRawMap,
      activeMenuMessageId,
      streamingMessageId,
      reduceMotion,
      showPerfChip,
      onScroll,
      onLongPress,
      onCopyText,
      renderSegment,
      actionHandlersRef,
      hasMoreOlder,
      loadingOlder,
      onLoadOlder,
    },
    ref
  ) {
    const renderItem = useCallback<NonNullable<FlashListProps<ChatFeedItem>['renderItem']>>(
      ({ item }) => {
        if (item.type === 'date_divider') {
          return (
            <MessageRow
              key={item.id}
              item={item}
              colors={colors}
              sizes={sizes}
              aurora={aurora}
              theme={theme}
              isStreamingMessage={false}
            />
          );
        }
        const message = item.message;
        const isUser = message.role === 'user';
        const isStreamingThis = !isUser && streamingMessageId === message.id;

        const quietStreamIntro =
          isStreamingThis && !message.content.trim() ? (
            <Text style={[styles.quietStreamLine, { color: colors.textMuted, fontSize: sizes.sub, lineHeight: sizes.subLineHeight }]}>
              {isLocalMode ? 'Composing on-device.' : 'Writing your answer.'}
            </Text>
          ) : null;

        const actionBar =
          activeMenuMessageId === message.id ? (
            <ChatMessageActionBar
              message={message}
              isUser={isUser}
              colors={colors}
              sizes={sizes}
              onCopyText={onCopyText}
              actionHandlersRef={actionHandlersRef}
            />
          ) : null;

        const row = (
          <MessageRow
            key={message.id}
            item={item}
            colors={colors}
            sizes={sizes}
            aurora={aurora}
            theme={theme}
            accentHex={accentHex}
            isLocalMode={isLocalMode}
            agentName={agentName}
            showRaw={showRawMap[message.id]}
            isStreamingMessage={isStreamingThis}
            inViewport={true}
            onLongPress={onLongPress}
            onCopyText={onCopyText}
            renderSegment={renderSegment}
            actionBar={actionBar}
            compilingIndicator={quietStreamIntro}
            showPerfChip={showPerfChip}
          />
        );

        if (isUser) {
          return row;
        }

        return (
          <AssistantAnswerEntrance
            key={message.id}
            animate={isStreamingThis}
            reducedMotion={reduceMotion}
          >
            {row}
          </AssistantAnswerEntrance>
        );
      },
      [
        colors,
        sizes,
        aurora,
        theme,
        accentHex,
        isLocalMode,
        agentName,
        showRawMap,
        activeMenuMessageId,
        streamingMessageId,
        reduceMotion,
        showPerfChip,
        onLongPress,
        onCopyText,
        renderSegment,
        actionHandlersRef,
      ]
    );

    return (
      <FlashList
        ref={ref}
        data={data}
        inverted
        getItemType={getChatFeedItemType}
        drawDistance={CHAT_FEED_DRAW_DISTANCE}
        keyExtractor={getChatFeedItemKey}
        onScroll={onScroll}
        scrollEventThrottle={16}
        contentContainerStyle={styles.messagesList}
        keyboardShouldPersistTaps="handled"
        renderItem={renderItem}
        ListFooterComponent={
          hasMoreOlder && onLoadOlder ? (
            <PressableScale
              accessibilityRole="button"
              accessibilityLabel="Load earlier messages"
              disabled={loadingOlder}
              onPress={onLoadOlder}
              style={{
                alignSelf: 'center',
                marginVertical: 12,
                paddingHorizontal: 14,
                paddingVertical: 8,
                borderRadius: 999,
                borderWidth: 1,
                borderColor: colors.glassBorder,
                backgroundColor: colors.glass,
                opacity: loadingOlder ? 0.6 : 1,
              }}
            >
              <Text style={{ color: colors.textMuted, fontSize: 12, fontWeight: '600' }}>
                {loadingOlder ? 'Loading earlier messages…' : 'Load earlier messages'}
              </Text>
            </PressableScale>
          ) : null
        }
      />
    );
  })
);

export default function ChatScreen() {
  const router = useRouter();
  const executedDeviceToolsRef = React.useRef(new Set());
  const handledDecisionConsentRef = React.useRef(new Set<string>());
  const sendInFlightThreadsRef = React.useRef<Set<string>>(new Set());
  const regenInFlightThreadsRef = React.useRef<Set<string>>(new Set());
  const welcomeSendInFlightRef = React.useRef(false);
  const insets = useSafeAreaInsets();

  // Config State
  const apiUrl = useConfigStore((state) => state.apiUrl);
  const apiKey = useConfigStore((state) => state.apiKey);
  const modelName = useConfigStore((state) => state.modelName);
  const defaultAgent = useConfigStore((state) => state.defaultAgent);
  const setDefaultAgent = useConfigStore((state) => state.setDefaultAgent);
  const suggestionStarters = useConfigStore((state) => state.suggestionStarters);
  const installedStarters = usePluginStore((state) => state.installedStarters);
  const welcomeStarters = useMemo(
    () => mergeStarterSources(suggestionStarters, installedStarters),
    [suggestionStarters, installedStarters]
  );

  // Local and cloud mode states
  const connectionMode = useConfigStore((state) => state.connectionMode);
  const setConnectionMode = useConfigStore((state) => state.setConnectionMode);
  const activeCloudProvider = useConfigStore((state) => state.activeCloudProvider);
  const isLocalMode = connectionMode === 'local';
  const localModelName = useConfigStore((state) => state.localModelName);
  const localModelDownloadProgress = useConfigStore((state) => state.localModelDownloadProgress);
  const wifiOnlyDownload = useConfigStore((state) => state.wifiOnlyDownload);
  const setLocalModelDownloadProgress = useConfigStore((state) => state.setLocalModelDownloadProgress);
  const maxImagesPerMessage = useConfigStore((state) => state.maxImagesPerMessage) || 2;
  const cloudPrivacyConsent = useConfigStore((state) => state.cloudPrivacyConsent);
  const showMessagePerfChip = useConfigStore((state) => state.showMessagePerfChip);

  // #556: persistent "finish setup later" banner — shown while any onboarding
  // permission was explicitly denied during setup; links to Settings →
  // Permissions. Derived from the store so it hides as soon as everything
  // requested is granted.
  const osPermissions = useConfigStore((state) => state.osPermissions);
  const missingSetupPermissions = getMissingSetupPermissions(osPermissions);
  const googleSetupPending = useConfigStore((state) => state.googleSetupPending);
  const googleBackendConnected = useGoogleAuthStore((state) => state.backendConnected);
  const googleIsConnected = useGoogleAuthStore((state) => state.isConnected);
  const [shizukuStatusForBanner, setShizukuStatusForBanner] = React.useState<ShizukuStatus | null>(null);
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    let cancelled = false;
    const readStatus = async () => {
      try {
        const native = DeviceAgentNative as any;
        if (native && typeof native.getShizukuStatus === 'function') {
          const s = await native.getShizukuStatus();
          if (!cancelled) setShizukuStatusForBanner(s ?? null);
        }
      } catch {
        // ignore — unknown state surfaces nothing
      }
    };
    void readStatus();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void readStatus();
      }
    });
    return () => {
      cancelled = true;
      sub.remove();
    };
  }, []);
  const shizukuStateForBanner: string = shizukuStatusForBanner
    ? deriveShizukuState(shizukuStatusForBanner)
    : 'unknown';
  const missingSetupIntegrations = getMissingSetupIntegrations({
    connectionMode,
    googlePending: googleSetupPending,
    googleConnected: googleBackendConnected === true || googleIsConnected,
    shizukuState: shizukuStateForBanner,
  });

  // Chat State
  const threads = useChatStore((state) => state.threads);
  const activeThreadId = useChatStore((state) => state.activeThreadId);
  const activeMessages = useChatStore((state) =>
    state.activeThreadId ? state.messages[state.activeThreadId] || EMPTY_MESSAGES : EMPTY_MESSAGES
  );
  const activeThreadMeta = useChatStore((state) =>
    state.activeThreadId ? state.threadMeta[state.activeThreadId] : undefined
  );
  const [loadingOlder, setLoadingOlder] = useState(false);
  const setStreamingThread = useChatStore((state) => state.setStreamingThread);
  const selectThread = useChatStore((state) => state.selectThread);
  const deleteThread = useChatStore((state) => state.deleteThread);
  const renameThread = useChatStore((state) => state.renameThread);
  const togglePinThread = useChatStore((state) => state.togglePinThread);
  const setThreadAgent = useChatStore((state) => state.setThreadAgent);
  const setThreadSkill = useChatStore((state) => state.setThreadSkill);
  const createThread = useChatStore((state) => state.createThread);
  const addMessage = useChatStore((state) => state.addMessage);
  // WF-455 overlay lifecycle: fold any stale overlay text into its owning
  // message BEFORE starting a new overlay stream. Without this, a second
  // thread's startStream would wipe the first stream's diverted tokens
  // (cross-thread background streaming edge).
  const beginStreamOverlay = useCallback((messageId: string) => {
    const activeStream = useActiveStreamStore.getState();
    if (
      activeStream.isStreaming &&
      activeStream.streamingMessageId &&
      activeStream.streamingMessageId !== messageId &&
      activeStream.streamingText.trim() !== ''
    ) {
      const staleId = activeStream.streamingMessageId;
      const allMsgs = useChatStore.getState().messages;
      for (const [tid, msgs] of Object.entries(allMsgs)) {
        const stale = msgs.find((m) => m.id === staleId);
        if (stale && stale.role === 'assistant') {
          useChatStore.getState().updateLastMessageContent(
            tid,
            healXmlTags((stale.content || '') + activeStream.streamingText)
          );
          break;
        }
      }
    }
    activeStream.startStream(messageId);
  }, []);
  const setThreads = useChatStore((state) => state.setThreads);
  const setHistory = useChatStore((state) => state.setHistory);
  const branchThread = useChatStore((state) => state.branchThread);
  const truncateThreadHistory = useChatStore((state) => state.truncateThreadHistory);

  // Local/UI States
  const [input, setInput] = useState('');
  const pendingPrompt = useChatStore((state) => state.pendingPrompt);
  useEffect(() => {
    if (pendingPrompt) {
      setInput(pendingPrompt);
      useChatStore.getState().setPendingPrompt(null);
      inputRef.current?.focus();
    }
  }, [pendingPrompt]);
  // WF-447-06: the empty state's primary CTA focuses the composer — the one
  // action the screen asks for is the first question.
  const inputRef = React.useRef<TextInput | null>(null);
  const focusComposer = React.useCallback(() => {
    inputRef.current?.focus();
  }, []);
  // #357: agents come from the shared DB-backed selector (no local copy).
  const agents = useAgents();
  const quickAgents = useMemo(
    () => agents.filter((a) => a.id !== 'my-prompt').slice(0, 4),
    [agents]
  );
  const currentThread = useMemo(
    () => threads.find((t) => t.id === activeThreadId),
    [threads, activeThreadId]
  );
  const currentAgentId = currentThread?.agent || defaultAgent;
  const currentAgentName = useMemo(
    () => agents.find((p) => p.id === currentAgentId)?.name || 'Vela',
    [agents, currentAgentId]
  );
  const [showRawMap, setShowRawMap] = useState<Record<string, boolean>>({});
  const [activeMenuMessage, setActiveMenuMessage] = useState<Message | null>(null);
  const [authRequired, setAuthRequired] = useState<Record<string, boolean>>({});
  const [viewerContent, setViewerContent] = useState<string | null>(null);
  // #158: pending OS-permission prompt + session-scoped denial set so a denied
  // permission is not re-prompted until the app restarts.
  const [permissionPrompt, setPermissionPrompt] = useState<OSPermission | null>(null);
  // #583: separate from the accessibility prompt so the #158 contract stays intact.
  const [voicePermissionPrompt, setVoicePermissionPrompt] = useState(false);
  const sessionDeniedPermissionsRef = React.useRef<Set<OSPermission>>(new Set());

  // Multimodal image attachment staging (#559, #562)
  const [stagedAttachments, setStagedAttachments] = useState<PickedImageFile[]>([]);

  const handlePickImages = useCallback(async () => {
    const remainingSlots = Math.max(0, maxImagesPerMessage - stagedAttachments.length);
    if (remainingSlots <= 0) {
      Alert.alert('Limit Reached', `You can attach up to ${maxImagesPerMessage} images per message.`);
      return;
    }
    const picked = await pickChatImages(remainingSlots);
    if (picked.length > 0) {
      setStagedAttachments((prev) => [...prev, ...picked].slice(0, maxImagesPerMessage));
    }
  }, [maxImagesPerMessage, stagedAttachments.length]);

  const handleRemoveAttachment = useCallback((index: number) => {
    setStagedAttachments((prev) => prev.filter((_, i) => i !== index));
  }, []);

  const handleUpdateAttachmentAltText = useCallback((index: number, altText: string) => {
    setStagedAttachments((prev) =>
      prev.map((att, i) => (i === index ? { ...att, altText } : att))
    );
  }, []);

  // Theme values — Aurora: theme = atmosphere (colors), accent = energy (aurora)
  const { colors, sizes, aurora, theme } = useAurora();
  const accentHex = aurora.acc1;

  // Refs
  const flashListRef = React.useRef<FlashListRef<ChatFeedItem> | null>(null);
  const lastOffsetY = React.useRef(0);
  const isAgentBarVisible = React.useRef(true);

  const triggerAutoScroll = useCallback(() => {
    if (lastOffsetY.current < 120) {
      setTimeout(() => {
        flashListRef.current?.scrollToOffset({ offset: 0, animated: true });
      }, 50);
    }
  }, []);
  const AGENT_BAR_HEIGHT = 46;
  // WF-447-04: bar collapse is transform/opacity only — the layout height is a
  // static prop switched once at animation end; the bar itself slides out via
  // translateY on the native driver. Under reduced motion the state flips
  // without any position animation.
  const agentBarSlide = React.useRef(new Animated.Value(0)).current;
  const [agentBarShown, setAgentBarShown] = React.useState(true);
  const reduceMotion = useReducedMotion();

  // 180ms sits inside every motion cap (press 120–180, transitions ≤300).
  const slideAgentBar = React.useCallback(
    (toValue: number, onDone?: () => void) => {
      if (reduceMotion) {
        agentBarSlide.setValue(toValue);
        if (onDone) onDone();
      } else {
        Animated.timing(agentBarSlide, {
          toValue,
          duration: 180,
          easing: EASING.out,
          useNativeDriver: true,
        }).start(({ finished }) => {
          if (finished && onDone) onDone();
        });
      }
    },
    [agentBarSlide, reduceMotion]
  );

  const handleScroll = useCallback((event: any) => {
    const currentOffset = event.nativeEvent.contentOffset.y;
    const diff = currentOffset - lastOffsetY.current;

    if (currentOffset > 30) {
      if (diff > 10 && isAgentBarVisible.current) {
        // Scrolling down: Hide agent bar
        isAgentBarVisible.current = false;
        slideAgentBar(-AGENT_BAR_HEIGHT, () => setAgentBarShown(false));
      } else if (diff < -10 && !isAgentBarVisible.current) {
        // Scrolling up: Show agent bar
        isAgentBarVisible.current = true;
        setAgentBarShown(true);
        slideAgentBar(0);
      }
    } else if (currentOffset <= 5 && !isAgentBarVisible.current) {
      isAgentBarVisible.current = true;
      setAgentBarShown(true);
      slideAgentBar(0);
    }

    lastOffsetY.current = currentOffset;
  }, [slideAgentBar]);

  React.useEffect(() => {
    setStreamingThread(activeThreadId || '', false);
  }, []);

  React.useEffect(() => {
    return () => {
      // Unmount cleanup must not destructively abort server producer (map #480 locked decision / 481a466a)
      streamController.abortAll({ notifyBackend: false });
    };
  }, []);

  // Backgrounding mid-stream aborts local streams without cancelling server producer (map #480 locked decision / 481a466a)
  React.useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') {
        streamController.abortAll({ notifyBackend: false });
      }
    });
    return () => sub.remove();
  }, []);

  // #357: server mode overlays the remote agent list onto the local rows by
  // id, so locally-created agents are never dropped. Standalone (local/cloud)
  // never fetches.
  React.useEffect(() => {
    if (connectionMode !== 'server' || !apiUrl || !apiKey) return;
    let cancelled = false;
    const fetchAgents = async () => {
      try {
        const res = await fetch(`${apiUrl}/chat/personas?view=summary`, {
          headers: { 'Authorization': `Bearer ${apiKey}` }
        });
        if (!res.ok) return;
        const data = await res.json();
        if (cancelled || !Array.isArray(data)) return;
        await overlayRemoteAgents(data);
      } catch (err) {
        console.error('[fetchAgents] Failed:', err);
      }
    };
    fetchAgents();
    return () => {
      cancelled = true;
    };
  }, [connectionMode, apiUrl, apiKey]);

  React.useEffect(() => {
    if (!activeThreadId) return;
    let cancelled = false;
    (async () => {
      await ensureThreadLoaded(activeThreadId);
      if (cancelled) return;
      if (
        connectionMode === 'server' &&
        apiUrl &&
        apiKey &&
        !useChatStore.getState().isThreadStreaming(activeThreadId)
      ) {
        await fetchThreadHistory(activeThreadId, { apiUrl, apiKey });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeThreadId, connectionMode, apiUrl, apiKey]);

  React.useEffect(() => {
    if (connectionMode !== 'server' || !apiUrl || !apiKey) return;
    const controller = new AbortController();
    usePluginStore
      .getState()
      .loadFromServer(apiUrl, apiKey, controller.signal)
      .catch((err) => {
        if (!controller.signal.aborted) console.error('[loadPlugins] Failed:', err);
      });
    return () => controller.abort();
  }, [connectionMode, apiUrl, apiKey]);

  const lastMsg = activeMessages[activeMessages.length - 1];

  const isCurrentThreadStreaming = isActiveStreamPhase(useThreadStreamPhase(activeThreadId));
  const streamingMessageId =
    isCurrentThreadStreaming && lastMsg && lastMsg.role !== 'user' ? lastMsg.id : null;

  // #583: push-to-talk voice input. The transcript lands in the ordinary
  // editable composer before send; no floating overlay.
  const voice = useVoiceInput({
    onTranscript: (text) => {
      if (!text) return;
      setInput((prev) => (prev.trim() ? `${prev.trim()} ${text}` : text));
      inputRef.current?.focus();
    },
  });

  const handleMicPressIn = useCallback(async () => {
    if (isCurrentThreadStreaming) return;
    // Mark the hold before the async permission check so a release during
    // that check is not lost (it would otherwise start an orphaned recording).
    voice.beginHold();
    const status = await checkPermission('microphone');
    if (status === 'granted') {
      try {
        await voice.start();
      } catch {
        // The hook surfaces the failure inline.
      }
      return;
    }
    if (shouldPrompt('microphone', sessionDeniedPermissionsRef.current)) {
      setVoicePermissionPrompt(true);
    }
  }, [isCurrentThreadStreaming, voice]);

  const handleMicPressOut = useCallback(() => {
    // Remember the release even if the permission check has not resolved and
    // start() has not run yet; the hook consumes it after the hold starts.
    voice.endHold();
  }, [voice]);

  // Shared skill slash-command handling for handleSend, handleSendWelcome and
  // the indicator's deactivate tap. Returns true when the input was consumed.
  // Reads thread state fresh from the store to avoid stale closures.
  const handleSkillCommand = useCallback((threadId: string, rawInput: string): boolean => {
    const skillCmd = isSkillCommand(rawInput.trim());
    if (!skillCmd) return false;

    // Record the command as a user turn so roles alternate (strict APIs
    // like Anthropic reject consecutive assistant turns).
    addMessage(threadId, {
      id: generateId('msg_user'),
      role: 'user',
      content: rawInput.trim(),
      created_at: new Date().toISOString(),
    });

    if (skillCmd.type === 'activate') {
      setThreadSkill(threadId, skillCmd.skillId);
      const meta = SKILL_METADATA[skillCmd.skillId];
      addMessage(threadId, {
        id: generateId('msg_assistant'),
        role: 'assistant',
        content: `${meta.icon} **${meta.name}** activated. ${meta.description}.\n\nType \`/stop\` to deactivate.`,
        created_at: new Date().toISOString(),
      });
    } else {
      const currentThread = useChatStore.getState().threads.find((t) => t.id === threadId);
      const wasActive = currentThread?.active_skill as SkillId | undefined;
      const meta = wasActive ? SKILL_METADATA[wasActive] : undefined;
      setThreadSkill(threadId, null);
      addMessage(threadId, {
        id: generateId('msg_assistant'),
        role: 'assistant',
        content: meta ? `${meta.icon} **${meta.name}** deactivated.` : '⏹️ No skill was active.',
        created_at: new Date().toISOString(),
      });
    }
    return true;
  }, [addMessage, setThreadSkill]);

  const activeThreadSkill = useMemo(() => {
    if (!activeThreadId) return null;
    const thread = threads.find((t) => t.id === activeThreadId);
    return (thread?.active_skill as SkillId | undefined) || null;
  }, [activeThreadId, threads]);

  const handleDeactivateSkill = useCallback(() => {
    if (!activeThreadId) return;
    // Reuses the shared helper so the /stop user turn is recorded (roles
    // alternate) and the confirmation matches the slash-command path.
    handleSkillCommand(activeThreadId, '/stop');
  }, [activeThreadId, handleSkillCommand]);

  React.useEffect(() => {
    if (!lastMsg || lastMsg.role !== 'assistant' || !activeThreadId) return;

    const regex = /<call:webview_browser\s+input="((?:[^"\\]|\\.)*)"\s*>/g;
    let match;
    let lastMatch = null;

    while ((match = regex.exec(lastMsg.content)) !== null) {
      lastMatch = match;
    }

    if (lastMatch) {
      const rawInput = lastMatch[1];
      const executionId = `${lastMsg.id}_${lastMatch.index}`;
      const lastExecutedId = useBrowserStore.getState().lastExecutedId;

      if (lastExecutedId !== executionId) {
        useBrowserStore.getState().setLastExecutedId(executionId);
        (async () => {
          if (await isToolMarked(executionId)) return;
          try {
            const unescapedVal = rawInput.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
            const parsedInput = JSON.parse(unescapedVal);
            useBrowserStore.getState().handleWebviewAction(parsedInput);
            await markToolExecuted(executionId);
            router.push('/browser');
          } catch (e) {
            console.error("Failed to parse webview_browser input:", e);
          }
        })();
      }
    }
  }, [lastMsg?.content, activeThreadId, router]);

  const scanDeviceToolTags = useCallback((msgId: string, content: string) => {
    if (!content.includes('<call:device_')) return;

    const deviceRegex = /<call:(device_[a-z_]+)\s+input="((?:[^"\\]|\\.)*)"\s*>/g;
    let match;
    const matches: { toolName: string; rawInput: string; index: number }[] = [];

    while ((match = deviceRegex.exec(content)) !== null) {
      matches.push({
        toolName: match[1],
        rawInput: match[2],
        index: match.index,
      });
    }

    for (const item of matches) {
      const executionId = `${msgId}_${item.index}`;
      if (!executedDeviceToolsRef.current.has(executionId)) {
        executedDeviceToolsRef.current.add(executionId);

        (async () => {
          if (await isToolMarked(executionId)) {
            return;
          }
          try {
            const unescapedVal = item.rawInput.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
            const parsedInput = JSON.parse(unescapedVal);
            // Extract conversation ID and task token
            const fullConvId = parsedInput.conversation_id || '';
            const lastUnderscore = fullConvId.lastIndexOf('_');
            const conversationId = lastUnderscore !== -1 ? fullConvId.slice(0, lastUnderscore) : fullConvId;
            const taskToken = lastUnderscore !== -1 ? fullConvId.slice(lastUnderscore + 1) : undefined;

            // #158: device automation requires the accessibility service. When
            // it is missing, surface the in-app permission prompt (unless the
            // user denied it this session) instead of executing, and answer the
            // pending tool call so the agent loop is not left hanging.
            // Shizuku allowlisted ops don't touch accessibility at all — they
            // gate on Shizuku readiness inside the executor.
            if (!isShizukuTool(item.toolName)) {
              const accessibilityStatus = await checkPermission('accessibility');
              if (accessibilityStatus !== 'granted') {
                if (shouldPrompt('accessibility', sessionDeniedPermissionsRef.current)) {
                  setPermissionPrompt('accessibility');
                }
                await sendDeviceResponse(
                  conversationId,
                  taskToken,
                  'error',
                  'Blocked: the Accessibility permission is required for this action.'
                );
                await markToolExecuted(executionId);
                return;
              }
            }

            // Run safety check
            const safetyResult = await evaluateSafety(
              item.toolName,
              parsedInput.target,
              parsedInput.value,
              parsedInput.thoughts,
              conversationId,
              taskToken
            );

            let status = safetyResult.status;
            let result = safetyResult.result;

            if (status === 'success') {
              try {
                // #308: the executor says what actually happened — an action
                // the agent could not run is an error, not a success, and its
                // observation says so instead of claiming execution.
                const action = await executeDeviceAction(
                  item.toolName,
                  parsedInput.target,
                  parsedInput.value
                );
                result = action.observation;
                if (action.outcome !== 'executed' && action.outcome !== 'simulated') {
                  status = 'error';
                }
              } catch (e: any) {
                status = 'error';
                result = `Execution exception: ${e?.message || e}`;
              }
            }

            await sendDeviceResponse(conversationId, taskToken, status, result);
            await markToolExecuted(executionId);
          } catch (err) {
            console.error('Failed to execute safety or device action:', err);
          }
        })();
      }
    }
  }, []);

  React.useEffect(() => {
    if (!lastMsg || lastMsg.role !== 'assistant' || !activeThreadId) return;
    const activeStream = useActiveStreamStore.getState();
    const content =
      activeStream.isStreaming && activeStream.streamingMessageId === lastMsg.id
        ? activeStream.streamingText || lastMsg.content
        : lastMsg.content;
    scanDeviceToolTags(lastMsg.id, content);
  }, [lastMsg?.content, lastMsg?.id, activeThreadId, scanDeviceToolTags]);

  React.useEffect(() => {
    return useActiveStreamStore.subscribe((state, prev) => {
      if (
        !state.isStreaming ||
        state.streamingText === prev.streamingText ||
        !state.streamingText.includes('<call:device_')
      ) {
        return;
      }
      const { activeThreadId: tid, messages } = useChatStore.getState();
      if (!tid) return;
      const threadMsgs = messages[tid];
      const tail = threadMsgs?.[threadMsgs.length - 1];
      if (!tail || tail.role !== 'assistant' || tail.id !== state.streamingMessageId) return;
      scanDeviceToolTags(tail.id, state.streamingText);
    });
  }, [scanDeviceToolTags]);

  // Interactive per-call consent bridge for server-mode SSE `<call:liquid_decision>`
  React.useEffect(() => {
    if (!lastMsg || lastMsg.role !== 'assistant' || !activeThreadId || connectionMode !== 'server') {
      return;
    }

    const decisionRegex = /<call:liquid_decision\s+input="((?:[^"\\]|\\.)*)"\s*>/g;
    let match: RegExpExecArray | null;
    while ((match = decisionRegex.exec(lastMsg.content)) !== null) {
      const afterTag = lastMsg.content.slice(match.index + match[0].length);
      const nextCallIdx = afterTag.indexOf('<call:');
      const scopeSlice = nextCallIdx === -1 ? afterTag : afterTag.slice(0, nextCallIdx);
      if (scopeSlice.includes('</call:liquid_decision>')) {
        continue;
      }

      const consentExecutionId = `decision_consent_${lastMsg.id}_${match.index}`;
      if (handledDecisionConsentRef.current.has(consentExecutionId)) {
        continue;
      }
      handledDecisionConsentRef.current.add(consentExecutionId);

      const rawInput = match[1];
      (async () => {
        if (await isToolMarked(consentExecutionId)) {
          return;
        }
        let conversationId = '';
        let taskToken = '';
        try {
          const unescapedVal = unescapeCallTagAttribute(rawInput);
          const parsedInput = JSON.parse(unescapedVal);
          const fullConvId =
            typeof parsedInput.conversation_id === 'string' ? parsedInput.conversation_id : '';
          const ldMarkerIdx = fullConvId.lastIndexOf('_ld_');
          if (ldMarkerIdx !== -1) {
            conversationId = fullConvId.slice(0, ldMarkerIdx);
            taskToken = fullConvId.slice(ldMarkerIdx + 1);
          } else {
            const lastUnderscore = fullConvId.lastIndexOf('_');
            if (lastUnderscore === -1) return;
            conversationId = fullConvId.slice(0, lastUnderscore);
            taskToken = fullConvId.slice(lastUnderscore + 1);
          }
          if (!conversationId || !taskToken) return;

          const precomputed = parsedInput._consentEstimate;
          const hasValidEstimate =
            precomputed &&
            typeof precomputed === 'object' &&
            typeof precomputed.model === 'string' &&
            precomputed.estimate &&
            typeof precomputed.estimate.estimatedTotalTokens === 'number' &&
            typeof precomputed.estimate.estimatedCostUsd === 'number' &&
            typeof precomputed.estimate.isLargeInput === 'boolean';

          const consentReq = hasValidEstimate
            ? {
                executionMode: 'cloud' as const,
                model: precomputed.model,
                estimate: precomputed.estimate,
                questionCount:
                  typeof precomputed.questionCount === 'number' ? precomputed.questionCount : 1,
                questionTypes: Array.isArray(precomputed.questionTypes)
                  ? precomputed.questionTypes
                  : [],
              }
            : (() => {
                const prepared = prepareAndEstimateDecisionArgs(parsedInput, {}, 'cloud');
                return {
                  executionMode: 'cloud' as const,
                  model: prepared.payload.model,
                  estimate: prepared.estimate,
                  questionCount: prepared.questionCount,
                  questionTypes: prepared.questionTypes,
                };
              })();

          const consent = await ensureDecisionConsent(consentReq);

          await sendDeviceResponse(
            conversationId,
            taskToken,
            consent.approved ? 'success' : 'error',
            consent.approved ? 'approved' : consent.reason || 'Declined by user'
          );
          await markToolExecuted(consentExecutionId);
        } catch (err) {
          console.warn('[ChatScreen] Failed to handle server liquid_decision consent:', err);
          if (conversationId && taskToken) {
            await sendDeviceResponse(
              conversationId,
              taskToken,
              'error',
              err instanceof Error ? err.message : String(err)
            ).catch(() => {});
          }
        }
      })();
    }
  }, [lastMsg?.content, lastMsg?.id, activeThreadId, connectionMode]);

  const reversedChatItems = useMemo(() => {
    return buildChatFeedItems(activeMessages);
  }, [activeMessages]);

  const handleLoadOlderMessages = useCallback(async () => {
    if (!activeThreadId || loadingOlder || !activeThreadMeta?.hasMore) return;
    const beforeId = activeThreadMeta.oldestId || activeMessages[0]?.id;
    if (!beforeId) return;
    setLoadingOlder(true);
    try {
      if (connectionMode === 'server' && apiUrl && apiKey) {
        await fetchThreadHistory(activeThreadId, {
          apiUrl,
          apiKey,
          beforeId,
        });
      } else {
        const oldestMessage = activeMessages[0];
        const oldestCreatedAt = oldestMessage?.created_at
          ? parseSafeDate(oldestMessage.created_at)?.getTime()
          : undefined;
        const { messages: older, hasMore } = await loadMessagesPage(activeThreadId, {
          beforeCreatedAt: oldestCreatedAt,
          beforeRole: oldestMessage?.role,
          beforeId: oldestMessage?.id,
        });
        useChatStore.getState().mergeHistoryPage(activeThreadId, older, {
          prepend: true,
          hasMore,
          oldestId: older[0]?.id ?? beforeId,
        });
      }
    } finally {
      setLoadingOlder(false);
    }
  }, [activeThreadId, loadingOlder, activeThreadMeta, activeMessages, connectionMode, apiUrl, apiKey]);

  const {
    handleCopyText,
    handleShareText,
    handleDownloadMd,
    handleCopyCodeBlocks,
    handleShowInfo,
  } = useMessageActions();

  const handleMessageLongPress = useCallback((msg: Message) => {
    if (!isCurrentThreadStreaming) {
      setActiveMenuMessage(msg);
    }
  }, [isCurrentThreadStreaming]);

  const toggleRaw = useCallback((msgId: string) => {
    setShowRawMap(prev => ({
      ...prev,
      [msgId]: !prev[msgId]
    }));
  }, []);

  const cleanupFailedAttachmentTurn = useCallback(
    (threadId: string, assistantMsgId: string, tapAt: number) => {
      useActiveStreamStore.getState().resetStream();
      useChatStore.getState().removeLastEmptyAssistant(threadId);
      setStreamingThread(threadId, false);
      const uploadTurn = startTurn({
        messageId: assistantMsgId,
        threadId,
        engine: 'server',
        model: modelName || null,
        tapAt,
      });
      uploadTurn.markError('attachment_upload_error');
      const settledMetrics = uploadTurn.finish('error');
      setTurnMetrics(settledMetrics);
    },
    [modelName, setStreamingThread]
  );

  const handleSend = useCallback(async () => {
    if (!activeThreadId) return;

    // Stop-streaming must be checked BEFORE the empty-input guard: the input is
    // cleared on send, so requiring text here would make "Stop" unreachable.
    if (isCurrentThreadStreaming) {
      Keyboard.dismiss();
      await streamController.stopStream(activeThreadId);
      return;
    }

    if (streamController.isStreaming(activeThreadId) || sendInFlightThreadsRef.current.has(activeThreadId)) {
      return;
    }

    if (!input.trim() && stagedAttachments.length === 0) return;

    // Skill slash command handling (standalone modes only)
    if (connectionMode !== 'server' && activeThreadId && handleSkillCommand(activeThreadId, input)) {
      Keyboard.dismiss();
      setInput('');
      return;
    }

    if (connectionMode === 'server' && (!apiUrl || !apiKey)) {
      Alert.alert('Configuration Required', 'Please configure API URL and Key in Settings.');
      return;
    }
    if (connectionMode === 'cloud') {
      const activeProvider = useConfigStore.getState().activeCloudProvider || 'gemini';
      const key = useConfigStore.getState().cloudApiKeys?.[activeProvider];
      if (!key) {
        Alert.alert('Configuration Required', `Please configure API key for ${activeProvider} in Settings.`);
        return;
      }
    }

    sendInFlightThreadsRef.current.add(activeThreadId);
    try {
      Keyboard.dismiss();

      const attachmentsToUpload = [...stagedAttachments];
      setStagedAttachments([]);

      const userText = input.trim() || (attachmentsToUpload.length > 0 ? (attachmentsToUpload[0].altText || `[Attached ${attachmentsToUpload.length} image(s)]`) : '');
      setInput('');

      const syncStart = nowMs();

      const userMsgId = generateId('msg_user');
      const assistantMsgId = generateId('msg_assistant');
      const nowIso = new Date().toISOString();

      const originalHistory = activeMessages;

      const initialAttachments: ChatAttachment[] = attachmentsToUpload.map((att) => ({
        storage_path: '',
        mime_type: att.compressed?.mimeType || att.mimeType,
        file_size: att.compressed?.size || att.size || 0,
        width: att.compressed?.width,
        height: att.compressed?.height,
        alt_text: att.altText,
        url: att.compressed?.uri || att.uri,
      }));

      // Instantaneous optimistic state commit (< 4ms synchronous blocking invariant)
      addMessage(activeThreadId, {
        id: userMsgId,
        role: 'user',
        content: userText,
        created_at: nowIso,
        attachments: initialAttachments.length > 0 ? initialAttachments : undefined,
      });

      addMessage(activeThreadId, {
        id: assistantMsgId,
        role: 'assistant',
        content: '',
        created_at: nowIso,
      });

      beginStreamOverlay(assistantMsgId);
      setStreamingThread(activeThreadId, true);
      sendInFlightThreadsRef.current.delete(activeThreadId);
      triggerAutoScroll();

      const syncDuration = nowMs() - syncStart;
      perfTracker.recordMetric('sync_blocking_invariant_ms', syncDuration, 'ms');
      record(METRIC_NAMES.CHAT_SEND_TAP_TO_BUBBLE_MS, Math.max(0, syncDuration));

      let uploadedAttachments: ChatAttachment[] = [];
      if (attachmentsToUpload.length > 0) {
        if (connectionMode === 'server' && apiUrl && apiKey) {
          try {
            uploadedAttachments = await Promise.all(
              attachmentsToUpload.map(async (att) => {
                const fileUri = att.compressed?.uri || att.uri;
                return await uploadChatAttachment({
                  apiUrl,
                  apiKey,
                  threadId: activeThreadId,
                  messageId: userMsgId,
                  fileUri,
                  mimeType: att.compressed?.mimeType || att.mimeType,
                  filename: att.name,
                  altText: att.altText,
                  width: att.compressed?.width,
                  height: att.compressed?.height,
                });
              })
            );
          } catch (uploadErr) {
            console.error('[handleSend] Attachment upload error:', uploadErr);
            Alert.alert('Upload Failed', 'Failed to upload image attachments. Please check your network and try again.');
            cleanupFailedAttachmentTurn(activeThreadId, assistantMsgId, syncStart);
            return;
          }
        } else {
          uploadedAttachments = initialAttachments;
        }
      }

      try {
        if (isLocalMode) {
          await streamLocalResponse(activeThreadId, userText, [...originalHistory, { id: userMsgId, role: 'user', content: userText, attachments: uploadedAttachments.length > 0 ? uploadedAttachments : undefined }], assistantMsgId, syncStart);
          return;
        }

        if (connectionMode === 'cloud') {
          await streamCloudChatResponse(activeThreadId, [...originalHistory, { id: userMsgId, role: 'user', content: userText, attachments: uploadedAttachments.length > 0 ? uploadedAttachments : undefined }], assistantMsgId, syncStart);
          return;
        }

        const activeThread = threads.find((t) => t.id === activeThreadId);
        const selectedAgent = activeThread?.agent || 'personal assistant';
        const serverTurn = startTurn({
          messageId: assistantMsgId,
          threadId: activeThreadId,
          engine: 'server',
          model: modelName || null,
          tapAt: syncStart,
        });

        await runServerStream({
          apiUrl,
          apiKey,
          threadId: activeThreadId,
          prompt: userText,
          agent: selectedAgent,
          syncUserEntry: {
            id: userMsgId,
            role: 'user',
            content: userText,
            created_at: nowIso,
            attachments: uploadedAttachments.length > 0 ? uploadedAttachments : undefined,
          },
          threads,
          setThreads,
          setAuthRequired,
          attachments: uploadedAttachments.length > 0 ? uploadedAttachments : undefined,
          cloudPrivacyConsent,
          turn: serverTurn,
        });
      } catch (err: any) {
        console.error('[handleSend] Stream error:', err);
      }
    } finally {
      sendInFlightThreadsRef.current.delete(activeThreadId);
    }
  }, [
    input,
    stagedAttachments,
    isCurrentThreadStreaming,
    activeThreadId,
    activeMessages,
    apiUrl,
    apiKey,
    threads,
    addMessage,
    setStreamingThread,
    beginStreamOverlay,
    setThreads,
    isLocalMode,
    connectionMode,
    cloudPrivacyConsent,
    triggerAutoScroll,
    handleSkillCommand,
    cleanupFailedAttachmentTurn,
  ]);

  const handleRegenerate = useCallback(async (message: Message) => {
    if (isCurrentThreadStreaming || !activeThreadId) return;
    if (streamController.isStreaming(activeThreadId) || regenInFlightThreadsRef.current.has(activeThreadId)) {
      return;
    }

    const threadMsgs = activeMessages;
    const index = threadMsgs.findIndex((m) => m.id === message.id);
    if (index === -1) return;

    // Find the user query preceding this assistant message
    let userPrompt = '';
    let userIndex = -1;
    for (let i = index - 1; i >= 0; i--) {
      if (threadMsgs[i].role === 'user') {
        userPrompt = threadMsgs[i].content;
        userIndex = i;
        break;
      }
    }

    if (!userPrompt) {
      Alert.alert('Error', 'No preceding query found to regenerate.');
      return;
    }

    const regenTapAt = nowMs();
    const originalHistoryForRegen = threadMsgs.slice(0, userIndex);
    const assistantMsgId = generateId('msg_assistant');

    regenInFlightThreadsRef.current.add(activeThreadId);
    try {
      // Truncate thread history up to this assistant message
      await truncateThreadHistory(activeThreadId, message.id);

      // Add empty message for streaming
      addMessage(activeThreadId, {
        id: assistantMsgId,
        role: 'assistant',
        content: '',
        created_at: new Date().toISOString(),
      });

      beginStreamOverlay(assistantMsgId);
      setStreamingThread(activeThreadId, true);
      record(METRIC_NAMES.CHAT_SEND_TAP_TO_BUBBLE_MS, Math.max(0, nowMs() - regenTapAt));
    } catch (err: any) {
      console.error('[handleRegenerate] Pre-stream error:', err);
      return;
    } finally {
      regenInFlightThreadsRef.current.delete(activeThreadId);
    }
    try {
      if (isLocalMode) {
        await streamLocalResponse(activeThreadId, userPrompt, [...originalHistoryForRegen, { id: generateId('msg_user'), role: 'user', content: userPrompt }], assistantMsgId, regenTapAt);
        return;
      }

      if (connectionMode === 'cloud') {
        await streamCloudChatResponse(activeThreadId, [...originalHistoryForRegen, { id: generateId('msg_user'), role: 'user', content: userPrompt }], assistantMsgId, regenTapAt);
        return;
      }

      // Get the active thread agent
      const regenerateAgent = threads.find((t) => t.id === activeThreadId)?.agent || 'personal assistant';
      const regenTurn = startTurn({
        messageId: assistantMsgId,
        threadId: activeThreadId,
        engine: 'server',
        model: modelName || null,
        tapAt: regenTapAt,
      });

      await runServerStream({
        apiUrl,
        apiKey,
        threadId: activeThreadId,
        prompt: userPrompt,
        agent: regenerateAgent,
        syncUserEntry: {
          id: threadMsgs[userIndex]?.id || generateId('msg_user'),
          role: 'user',
          content: userPrompt,
          created_at: threadMsgs[userIndex]?.created_at,
        },
        threads,
        setThreads,
        setAuthRequired,
        turn: regenTurn,
      });
    } catch (err: any) {
      console.error('[handleRegenerate] Stream error:', err);
    }
  }, [
    isCurrentThreadStreaming,
    activeThreadId,
    activeMessages,
    apiUrl,
    apiKey,
    threads,
    truncateThreadHistory,
    addMessage,
    setStreamingThread,
    beginStreamOverlay,
    setThreads,
    isLocalMode,
    connectionMode,
  ]);

  const handleBranch = useCallback(async (message: Message) => {
    if (isCurrentThreadStreaming || !activeThreadId) return;
    const threadMsgs = activeMessages;
    const index = threadMsgs.findIndex((m) => m.id === message.id);
    if (index === -1) return;

    const newThreadId = generateUuidV4();
    const parentThread = threads.find((t) => t.id === activeThreadId);
    const title = `Branch of ${parentThread?.title || 'Chat'}`;

    await branchThread(activeThreadId, message.id, newThreadId, title);
  }, [
    activeThreadId,
    activeMessages,
    isCurrentThreadStreaming,
    branchThread,
    threads
  ]);

  const actionHandlersRef = React.useRef<ChatActionBarHandlers>({
    onViewContent: setViewerContent,
    onCopyCodeBlocks: handleCopyCodeBlocks,
    onRegenerate: handleRegenerate,
    onToggleRaw: toggleRaw,
    onBranch: handleBranch,
    onDownloadMd: handleDownloadMd,
    onShowInfo: handleShowInfo,
  });
  useEffect(() => {
    actionHandlersRef.current = {
      onViewContent: setViewerContent,
      onCopyCodeBlocks: handleCopyCodeBlocks,
      onRegenerate: handleRegenerate,
      onToggleRaw: toggleRaw,
      onBranch: handleBranch,
      onDownloadMd: handleDownloadMd,
      onShowInfo: handleShowInfo,
    };
  }, [handleCopyCodeBlocks, handleRegenerate, toggleRaw, handleBranch, handleDownloadMd, handleShowInfo]);

  const handleSendWelcome = useCallback(async (textToSend: string, agentId?: string) => {
    if (!textToSend.trim() && stagedAttachments.length === 0) return;
    if (welcomeSendInFlightRef.current || useChatStore.getState().activeThreadId !== null) return;

    // Skill slash commands are intercepted BEFORE the credential checks:
    // activation is local-only and must work without API URL/key configured
    // (standalone modes only — server mode still requires credentials).
    if (connectionMode !== 'server' && isSkillCommand(textToSend.trim())) {
      Keyboard.dismiss();
      const newThreadId = generateUuidV4();
      const agent = resolveNewThreadAgent(agentId);
      createThread('New Conversation', newThreadId, agent);
      setInput('');
      handleSkillCommand(newThreadId, textToSend);
      return;
    }

    if (connectionMode === 'server' && (!apiUrl || !apiKey)) {
      Alert.alert('Configuration Required', 'Please configure API URL and Key in Settings.');
      return;
    }
    if (connectionMode === 'cloud') {
      const activeProvider = useConfigStore.getState().activeCloudProvider || 'gemini';
      const key = useConfigStore.getState().cloudApiKeys?.[activeProvider];
      if (!key) {
        Alert.alert('Configuration Required', `Please configure API key for ${activeProvider} in Settings.`);
        return;
      }
    }

    welcomeSendInFlightRef.current = true;
    try {
      const syncStart = nowMs();
      Keyboard.dismiss();

      const attachmentsToUpload = [...stagedAttachments];
      setStagedAttachments([]);

      const newThreadId = generateUuidV4();
      const agent = resolveNewThreadAgent(agentId);

      createThread('New Conversation', newThreadId, agent);
      setInput('');

      const effectiveText = textToSend.trim() || (attachmentsToUpload.length > 0 ? (attachmentsToUpload[0].altText || `[Attached ${attachmentsToUpload.length} image(s)]`) : '');
      const userMsgId = generateId('msg_user');
      const assistantMsgId = generateId('msg_assistant');
      const nowIso = new Date().toISOString();

      const initialAttachments: ChatAttachment[] = attachmentsToUpload.map((att) => ({
        storage_path: '',
        mime_type: att.compressed?.mimeType || att.mimeType,
        file_size: att.compressed?.size || att.size || 0,
        width: att.compressed?.width,
        height: att.compressed?.height,
        alt_text: att.altText,
        url: att.compressed?.uri || att.uri,
      }));

      addMessage(newThreadId, {
        id: userMsgId,
        role: 'user',
        content: effectiveText,
        created_at: nowIso,
        attachments: initialAttachments.length > 0 ? initialAttachments : undefined,
      });

      addMessage(newThreadId, {
        id: assistantMsgId,
        role: 'assistant',
        content: '',
        created_at: nowIso,
      });

      beginStreamOverlay(assistantMsgId);
      setStreamingThread(newThreadId, true);
      welcomeSendInFlightRef.current = false;
      triggerAutoScroll();

      const syncDuration = Math.max(0, nowMs() - syncStart);
      perfTracker.recordMetric('sync_blocking_invariant_ms', syncDuration, 'ms');
      record(METRIC_NAMES.CHAT_SEND_TAP_TO_BUBBLE_MS, syncDuration);

      let uploadedAttachments: ChatAttachment[] = [];
      if (attachmentsToUpload.length > 0) {
        if (connectionMode === 'server' && apiUrl && apiKey) {
          try {
            uploadedAttachments = await Promise.all(
              attachmentsToUpload.map(async (att) => {
                const fileUri = att.compressed?.uri || att.uri;
                return await uploadChatAttachment({
                  apiUrl,
                  apiKey,
                  threadId: newThreadId,
                  messageId: userMsgId,
                  fileUri,
                  mimeType: att.compressed?.mimeType || att.mimeType,
                  filename: att.name,
                  altText: att.altText,
                  width: att.compressed?.width,
                  height: att.compressed?.height,
                });
              })
            );
          } catch (uploadErr) {
            console.error('[handleSendWelcome] Upload error:', uploadErr);
            Alert.alert('Upload Failed', 'Failed to upload image attachments. Please check your network and try again.');
            cleanupFailedAttachmentTurn(newThreadId, assistantMsgId, syncStart);
            return;
          }
        } else {
          uploadedAttachments = initialAttachments;
        }
      }

      try {
        if (isLocalMode) {
          await streamLocalResponse(newThreadId, effectiveText, [{ id: userMsgId, role: 'user', content: effectiveText, attachments: uploadedAttachments.length > 0 ? uploadedAttachments : undefined }], assistantMsgId, syncStart);
          return;
        }

        if (connectionMode === 'cloud') {
          await streamCloudChatResponse(newThreadId, [{ id: userMsgId, role: 'user', content: effectiveText, attachments: uploadedAttachments.length > 0 ? uploadedAttachments : undefined }], assistantMsgId, syncStart);
          return;
        }

        const welcomeTurn = startTurn({
          messageId: assistantMsgId,
          threadId: newThreadId,
          engine: 'server',
          model: modelName || null,
          tapAt: syncStart,
        });

        await runServerStream({
          apiUrl,
          apiKey,
          threadId: newThreadId,
          prompt: effectiveText,
          agent,
          syncUserEntry: {
            id: userMsgId,
            role: 'user',
            content: effectiveText,
            created_at: nowIso,
            attachments: uploadedAttachments.length > 0 ? uploadedAttachments : undefined,
          },
          setThreads,
          setAuthRequired,
          attachments: uploadedAttachments.length > 0 ? uploadedAttachments : undefined,
          cloudPrivacyConsent,
          turn: welcomeTurn,
        });
      } catch (err: any) {
        console.error('[handleSendWelcome] Stream error:', err);
      }
    } finally {
      welcomeSendInFlightRef.current = false;
    }
  }, [
    apiUrl,
    apiKey,
    stagedAttachments,
    cloudPrivacyConsent,
    createThread,
    addMessage,
    beginStreamOverlay,
    setStreamingThread,
    isLocalMode,
    connectionMode,
    triggerAutoScroll,
    handleSkillCommand,
    cleanupFailedAttachmentTurn,
  ]);

  const handleSendPress = () => {
    handleSendPressAction({
      isCurrentThreadStreaming,
      activeThreadId,
      input,
      hasAttachments: stagedAttachments.length > 0,
      onStop: (threadId) => {
        streamController.stopStream(threadId);
      },
      onSend: handleSend,
      onSendWelcome: handleSendWelcome,
    });
  };


  const handleToggleLocalMode = async () => {
    const nextMode = !isLocalMode;
    if (nextMode) {
      if (isLocalLlmDown) {
        Alert.alert('Local Model Down', 'The local LLM is currently down/unavailable.');
        return;
      }
      const selectedModel = LOCAL_MODELS.find(m => m.name === localModelName);
      if (!selectedModel) {
        Alert.alert('Error', 'Selected model not found.');
        return;
      }

      // Check if model already downloaded. A stale file from a previous model
      // list (e.g. a `.task` bundle after the switch to GGUF) is not usable.
      const storageKey = localModelStorageKey(localModelName);
      const [downloadedFlag, storedPath] = await Promise.all([
        AsyncStorage.getItem(storageKey),
        AsyncStorage.getItem(`${storageKey}_path`),
      ]);
      if (isStoredModelUsable(selectedModel, downloadedFlag, storedPath)) {
        setConnectionMode('local');
        return;
      }

      // Check space
      try {
        const freeBytes = await FileSystem.getFreeDiskStorageAsync();
        const freeGB = freeBytes / (1024 * 1024 * 1024);
        const sizeMatch = selectedModel.size.match(/([\d.]+)/);
        const requiredSpace = sizeMatch ? parseFloat(sizeMatch[1]) * 1.2 : 2.0;
        if (freeGB < requiredSpace) {
          Alert.alert(
            'Low Storage Space',
            `You need at least ${requiredSpace.toFixed(1)}GB of free space to download the ${localModelName} model.`
          );
          return;
        }
      } catch (err) {
        console.warn('Failed to verify free space:', err);
      }

      // Warn/Prompt about cellular if wifiOnlyDownload is active
      const downloadModel = async () => {
        setConnectionMode('local');
        const modelDir = `${FileSystem.documentDirectory}models/`;
        const modelUri = `${modelDir}${selectedModel.filename}`;
        try {
          // Ensure models directory exists
          const dirInfo = await FileSystem.getInfoAsync(modelDir);
          if (!dirInfo.exists) {
            await FileSystem.makeDirectoryAsync(modelDir, { intermediates: true });
          }

          setLocalModelDownloadProgress(0);

          const { apiUrl, apiKey } = useConfigStore.getState();
          const resolvedSpec =
            apiUrl?.trim() && apiKey?.trim()
              ? await resolveModelDownloadSpec(selectedModel, { apiUrl, apiKey })
              : {
                  downloadUrl: selectedModel.downloadUrl,
                  legacyFallbackUrl: selectedModel.legacyFallbackUrl,
                  sha256: selectedModel.sha256,
                  sizeBytes: selectedModel.sizeBytes,
                };

          const result = await downloadResumableWithFallback({
            primaryUrl: resolvedSpec.downloadUrl,
            fallbackUrl: resolvedSpec.legacyFallbackUrl,
            modelUri,
            headers: { Accept: 'application/octet-stream' },
            onProgress: (downloadProgress) => {
              if (downloadProgress.totalBytesExpectedToWrite > 0) {
                const progress = Math.min(
                  100,
                  Math.round((downloadProgress.totalBytesWritten / downloadProgress.totalBytesExpectedToWrite) * 100)
                );
                setLocalModelDownloadProgress(progress);
              }
            },
            onResumableCreated: () => {},
            isAborted: () => false,
          });

          if (result && result.status === 200) {
            // Guard against a 200 that is actually a small HTML/JSON error body
            // (gated repos return "Invalid username or password." with 200).
            const info = await FileSystem.getInfoAsync(modelUri);
            const bytes = info.exists && 'size' in info ? (info.size as number) : 0;
            const storageKey = localModelStorageKey(localModelName);
            await verifyDownloadedModelArtifact({
              modelUri,
              modelId: selectedModel.modelId ?? localModelName,
              storageKey,
              actualBytes: bytes,
              expectedBytes: resolvedSpec.sizeBytes,
              expectedSha256: resolvedSpec.sha256,
              hashProvider: hashLocalFileSha256,
            });

            await AsyncStorage.setItem(storageKey, 'true');
            await AsyncStorage.setItem(`${storageKey}_path`, modelUri);
            setLocalModelDownloadProgress(null);
            Alert.alert('Download Complete', `${localModelName} downloaded and ready.`);
          } else {
            throw new Error(`Download failed with status: ${result?.status ?? 'unknown'}`);
          }
        } catch (downloadError: any) {
          console.error('[handleToggleLocalMode] Download failed:', downloadError);
          await FileSystem.deleteAsync(modelUri, { idempotent: true }).catch(() => undefined);
          setLocalModelDownloadProgress(null);
          const fallbackMode: ConnectionMode = useConfigStore.getState().cloudApiKeys?.[useConfigStore.getState().activeCloudProvider || 'gemini']
            ? 'cloud'
            : 'server';
          setConnectionMode(fallbackMode);
          Alert.alert('Download Failed', `Failed to download ${localModelName}: ${downloadError.message || 'Network error'}.`);
        }
      };

      if (wifiOnlyDownload) {
        Alert.alert(
          'Confirm Cellular Download',
          `You are on a cellular connection. Continuing will download ${selectedModel.size} (${selectedModel.filename}). Proceed?`,
          [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Download', onPress: downloadModel },
          ]
        );
      } else {
        await downloadModel();
      }
    } else {
      const fallbackMode: ConnectionMode = useConfigStore.getState().cloudApiKeys?.[useConfigStore.getState().activeCloudProvider || 'gemini']
        ? 'cloud'
        : 'server';
      setConnectionMode(fallbackMode);
    }
  };

  const renderSegment = useCallback(function renderSegmentCb(segment: any, idx: number): React.ReactNode {
    const isClosed = segment.isClosed;
    const hasChildren = segment.children && segment.children.length > 0;
    const isThoughtOrIntent = segment.type === 'thought' || segment.type === 'intent';

    if (segment.type === 'tool_call' && segment.name === 'liquid_decision') {
      const extractSegmentText = (seg: any): string => {
        if (!seg) return '';
        if (typeof seg.content === 'string' && seg.content) return seg.content;
        if (Array.isArray(seg.children)) {
          return seg.children.map(extractSegmentText).join('');
        }
        return '';
      };
      const rawBody = extractSegmentText(segment);
      const parsedEnvelope = rawBody
        ? parseLiquidDecisionEnvelope(rawBody)
        : null;

      let parsedInputObj: Record<string, any> | null = null;
      if (typeof segment.input === 'string' && segment.input.trim()) {
        try {
          const parsed = JSON.parse(unescapeCallTagAttribute(segment.input));
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            parsedInputObj = parsed;
          }
        } catch {
          parsedInputObj = null;
        }
      }

      let previewQuestionCount: number | undefined;
      let previewQuestionTypes: string[] | undefined;
      if (parsedInputObj?.questions) {
        let qObj: unknown = parsedInputObj.questions;
        if (typeof qObj === 'string') {
          try {
            qObj = JSON.parse(qObj);
          } catch {
            qObj = null;
          }
        }
        if (qObj && typeof qObj === 'object' && !Array.isArray(qObj)) {
          const entries = Object.values(qObj as Record<string, any>);
          previewQuestionCount = entries.length;
          previewQuestionTypes = Array.from(
            new Set(entries.map((q) => (typeof q?.type === 'string' ? q.type : 'noul')))
          );
        }
      }

      const inputExecutionId =
        typeof parsedInputObj?.executionId === 'string' ? parsedInputObj.executionId : undefined;
      const storeState = useDecisionResultsStore.getState();
      const matchedActiveExec =
        inputExecutionId && storeState.activeExecutions?.[inputExecutionId]?.status === 'evaluating'
          ? storeState.activeExecutions[inputExecutionId]
          : undefined;

      const sessionMatch =
        parsedEnvelope && parsedEnvelope.ok
          ? (parsedEnvelope.executionId
              ? storeState.results.find((r) => r.id === parsedEnvelope.executionId)
              : undefined) ??
            storeState.results.find((r) => r.envelope.executedAt === parsedEnvelope.executedAt)
          : undefined;
      const cardStatus = !isClosed
        ? 'evaluating'
        : parsedEnvelope?.ok
        ? 'completed'
        : parsedEnvelope?.blockedByConsent
        ? 'cancelled'
        : 'error';
      const openPreviewModel =
        typeof parsedInputObj?.model === 'string' && parsedInputObj.model.trim()
          ? parsedInputObj.model.trim()
          : parsedInputObj?.execution_mode === 'local'
          ? useConfigStore.getState().localDecisionModelName || 'Liquid d1-omni 600M (GGUF)'
          : useConfigStore.getState().liquidDecisionModel || 'd1.2';
      const openPreviewMode: 'cloud' | 'local' =
        parsedInputObj?.execution_mode === 'local'
          ? 'local'
          : parsedInputObj?.execution_mode === 'cloud'
          ? 'cloud'
          : parsedInputObj?.conversation_id
          ? 'cloud'
          : connectionMode === 'local'
          ? 'local'
          : 'cloud';

      return (
        <View key={idx} style={{ marginVertical: 4 }}>
          <LiquidDecisionCard
            status={cardStatus}
            envelope={parsedEnvelope && parsedEnvelope.ok ? parsedEnvelope : null}
            model={!isClosed ? matchedActiveExec?.model ?? openPreviewModel : undefined}
            mode={!isClosed ? matchedActiveExec?.mode ?? openPreviewMode : undefined}
            questionCount={!isClosed ? matchedActiveExec?.questionCount ?? previewQuestionCount : undefined}
            questionTypes={!isClosed ? matchedActiveExec?.questionTypes ?? previewQuestionTypes : undefined}
            sourceText={sessionMatch?.sourceText}
            sourceImageUri={sessionMatch?.sourceImages?.[0]}
            errorMessage={
              parsedEnvelope && !parsedEnvelope.ok ? parsedEnvelope.error : undefined
            }
            compact
            onCancel={
              !isClosed && matchedActiveExec
                ? () => useDecisionResultsStore.getState().cancelExecution(matchedActiveExec.id)
                : undefined
            }
            onOpenScreen={() => router.navigate('/decisions')}
          />
        </View>
      );
    }

    // #160: prefer an explicit parser-provided tier, else derive it from the
    // segment's tool name/input against the active safety policy.
    const safetyTier =
      segment.type === 'tool_call'
        ? ((segment.safetyTier as SafetyTierLabel | undefined) ?? deriveSafetyTier(segment.name, segment.input))
        : undefined;

    return (
      <CollapsibleBlock
        key={idx}
        type={segment.type}
        name={segment.name}
        input={segment.input}
        isClosed={isClosed}
        themeColors={colors}
        themeSizes={sizes}
        accentHex={accentHex}
        safetyTier={safetyTier}
        onToggle={() => {
          // #154 anchor: maintainVisibleContentPosition keeps viewport anchored on
          // height collapse/expand; no manual offset correction needed here.
        }}
      >
        {hasChildren ? (
          <View style={{ gap: 4, width: '100%' }}>
            {segment.children.map((child: any, childIdx: number) => renderSegmentCb(child, childIdx))}
          </View>
        ) : isThoughtOrIntent ? null : (
          <Text style={[styles.rawText, { color: colors.text, fontSize: sizes.sub, fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace' }]}>
            {segment.content || (segment.type === 'skill' ? '(Executing skill...)' : '(Executing...)')}
          </Text>
        )}
      </CollapsibleBlock>
    );
  }, [colors, sizes, accentHex, connectionMode, router]);

  // #556: persistent "finish setup later" banner, shown in both the thread
  // view and the welcome screen while any onboarding permission was denied.
  const setupPermissionsBanner = missingSetupPermissions.length > 0 ? (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel="Finish setup: review permissions"
      style={[styles.setupBanner, { backgroundColor: colors.glass, borderColor: colors.glassBorder }]}
      onPress={() => router.push('/settings/permissions')}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <Text style={[styles.setupBannerText, { color: colors.textMuted, fontSize: sizes.sub, flex: 1 }]}>
          {missingSetupPermissions.length === 1
            ? '1 permission needs review in Settings'
            : `${missingSetupPermissions.length} permissions need review in Settings`}
        </Text>
        <Text style={{ color: colors.textDark, fontSize: 16, fontWeight: '600' }}>›</Text>
      </View>
    </PressableScale>
  ) : null;

  // #557: persistent "finish setup later" banner for integration gaps
  // (Google Workspace / Shizuku) recorded by the onboarding wizard.
  const setupIntegrationsBanner = missingSetupIntegrations.length > 0 ? (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel="Finish setup: review integrations"
      style={[styles.setupBanner, { backgroundColor: colors.glass, borderColor: colors.glassBorder }]}
      onPress={() => {
        const hasGoogle = missingSetupIntegrations.some((g) => g.kind === 'google');
        if (hasGoogle) router.push('/settings/connection' as any);
        else router.push('/settings/shizuku' as any);
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <View style={{ flex: 1, paddingRight: 8 }}>
          <Text style={[styles.setupBannerTitle, { color: colors.text, fontSize: sizes.text }]}>
            Finish setup later
          </Text>
          <Text style={[styles.setupBannerText, { color: colors.textMuted, fontSize: sizes.sub }]}>
            {missingSetupIntegrations.length === 1
              ? '1 integration still needs attention. Tap to review in Settings.'
              : `${missingSetupIntegrations.length} integrations still need attention. Tap to review in Settings.`}
          </Text>
        </View>
        <Text style={{ color: colors.textDark, fontSize: 18, fontWeight: '600' }}>›</Text>
      </View>
    </PressableScale>
  ) : null;

  return (
    <LinearGradient
      colors={[colors.skyTop, colors.skyBottom]}
      style={styles.container}
    >
      <Grain />
      <View pointerEvents="none" style={styles.auroraGlow}>
        <LinearGradient
          colors={[aurora.glow, 'transparent']}
          style={StyleSheet.absoluteFill}
          start={{ x: 0.2, y: 0 }}
          end={{ x: 0.8, y: 0.6 }}
        />
      </View>
    <KeyboardAvoidingView
      behavior="padding"
      keyboardVerticalOffset={Platform.OS === 'ios' ? 90 : 80}
      style={styles.screen}
    >
      {activeThreadId ? (
        <View style={styles.chatArea}>
          {/* Horizontal Agent Selector Bar */}
          <View style={{ height: agentBarShown ? AGENT_BAR_HEIGHT : 0, overflow: 'hidden' }}>
            <Animated.View style={{ transform: [{ translateY: agentBarSlide }] }}>
            <View style={[styles.agentBar, { borderBottomColor: colors.glassBorder, backgroundColor: colors.glass }]}>
              <View style={styles.agentBarRow}>
                {quickAgents.map((p) => {
                  const isSelected = currentAgentId === p.id;
                  const displayName = p.name === 'Personal Assistant' ? 'Assistant' : p.name === 'Prompt Builder' ? 'Writer' : p.name;
                  return (
                    <PressableScale
                      key={p.id}
                      accessibilityState={{ selected: isSelected }}
                      accessibilityLabel={`${p.name} agent`}
                      style={[
                        styles.agentBarCell,
                        { borderColor: colors.border, backgroundColor: colors.card },
                        isSelected && { borderColor: aurora.acc1, backgroundColor: aurora.acc1 + '1f' }
                      ]}
                      onPress={() => {
                        setThreadAgent(activeThreadId, p.id);
                      }}
                    >
                      <Text
                        numberOfLines={1}
                        style={[styles.agentBarText, { color: isSelected ? aurora.acc1 : colors.textMuted }]}
                      >
                        {displayName}
                      </Text>
                    </PressableScale>
                  );
                })}
              </View>
            </View>
            </Animated.View>
          </View>

          {activeMessages.length === 0 ? (
            <View style={styles.emptyThreadContainer}>
              <EmptyChatState colors={colors} sizes={sizes} aurora={aurora} onPressAsk={focusComposer} />
            </View>
          ) : (
            <ChatFeedList
              ref={flashListRef}
              data={reversedChatItems}
              colors={colors}
              sizes={sizes}
              aurora={aurora}
              theme={theme}
              accentHex={accentHex}
              isLocalMode={isLocalMode}
              agentName={currentAgentName}
              showRawMap={showRawMap}
              activeMenuMessageId={activeMenuMessage?.id ?? null}
              streamingMessageId={streamingMessageId}
              reduceMotion={reduceMotion}
              showPerfChip={showMessagePerfChip}
              onScroll={handleScroll}
              onLongPress={handleMessageLongPress}
              onCopyText={handleCopyText}
              renderSegment={renderSegment}
              actionHandlersRef={actionHandlersRef}
              hasMoreOlder={Boolean(activeThreadMeta?.hasMore)}
              loadingOlder={loadingOlder}
              onLoadOlder={handleLoadOlderMessages}
            />
          )}
        </View>
      ) : (
        <ScrollView contentContainerStyle={styles.welcomeScroll} keyboardShouldPersistTaps="handled">
          <EmptyChatState
            colors={colors}
            sizes={sizes}
            aurora={aurora}
            onPressAsk={focusComposer}
            starters={welcomeStarters}
            onSelectStarter={(item) => handleSendWelcome(item.text, item.agent)}
            agents={agents}
            currentAgentId={currentAgentId}
            onSelectAgent={setDefaultAgent}
          />
        </ScrollView>
      )}

      {/* Model Mode Selector */}
      <View style={styles.modelSwitcherContainer}>
        <PressableScale
          accessibilityLabel="Toggle engine mode"
          style={({ pressed }) => [
            styles.switcherButton,
            { borderColor: colors.glassBorder, backgroundColor: colors.glass },
            pressed && { opacity: 0.85 }
          ]}
          onPress={handleToggleLocalMode}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <View
              style={{
                width: 6,
                height: 6,
                borderRadius: 3,
                backgroundColor: colors.textMuted,
              }}
            />
            <Text style={[styles.switcherLabel, { color: colors.textMuted }]}>
              {connectionMode === 'local' ? `Local · ${localModelName}` : connectionMode === 'cloud' ? `Cloud · ${activeCloudProvider || 'gemini'}` : `Server · ${modelName || 'Gemini'}`}
            </Text>
          </View>
        </PressableScale>
        {localModelDownloadProgress !== null && (
          <Text style={[styles.downloadProgressText, { color: aurora.acc2 }]}>
            Downloading model: {localModelDownloadProgress}%
          </Text>
        )}
      </View>

      {/* Active skill indicator */}
      {activeThreadId && activeThreadSkill && SKILL_METADATA[activeThreadSkill] && connectionMode !== 'server' && (
        <PressableScale
          style={({ pressed }) => [
            styles.skillIndicator,
            { backgroundColor: aurora.acc1 + '1A', borderColor: aurora.acc1 },
            pressed && { opacity: 0.7 }
          ]}
          onPress={handleDeactivateSkill}
          // Deactivating mid-stream would mutate thread skill state while
          // the in-flight prompt still carries the old skill instructions.
          disabled={isCurrentThreadStreaming}
          accessibilityRole="button"
          accessibilityLabel="Deactivate skill"
        >
          <Text style={[styles.skillIndicatorText, { color: aurora.acc1, fontSize: sizes.sub }]}>
            {SKILL_METADATA[activeThreadSkill].icon} {SKILL_METADATA[activeThreadSkill].name} · tap to stop
          </Text>
        </PressableScale>
      )}

      {/* Unifying Input container at bottom */}
      <View
        style={[
          styles.inputWrapper,
          { backgroundColor: colors.background, borderTopColor: colors.glassBorder, paddingBottom: Math.max(12, insets.bottom) }
        ]}
      >
        {voice.state.recording && (
          <VoiceRecordingBar
            elapsedMs={voice.state.elapsedMs}
            levels={voice.state.levels}
            partialText={voice.state.partialText}
            onCancel={() => void voice.cancel()}
          />
        )}
        {voice.state.failure && (
          <View style={styles.voiceFailureRow}>
            <Text numberOfLines={2} style={[styles.voiceFailureText, { color: colors.textMuted, fontSize: sizes.sub }]}>
              {voice.state.failure}
            </Text>
            {voice.state.canRetry && (
              <PressableScale
                onPress={() => void voice.retry()}
                accessibilityRole="button"
                accessibilityLabel="Retry transcription"
                style={({ pressed }) => [styles.voiceRetry, pressed && { opacity: 0.7 }]}
              >
                <Text style={[styles.voiceRetryText, { color: aurora.acc1, fontSize: sizes.sub }]}>Retry</Text>
              </PressableScale>
            )}
          </View>
        )}
        {stagedAttachments.length > 0 && (
          <AttachmentPickerTray
            attachments={stagedAttachments}
            onRemove={handleRemoveAttachment}
            onUpdateAltText={handleUpdateAttachmentAltText}
            maxCount={maxImagesPerMessage}
            colors={colors}
            accentColor={accentHex}
          />
        )}
        <View
          style={[
            styles.inputContainer,
            { backgroundColor: colors.card, borderColor: colors.border, borderRadius: 28, minHeight: 48 }
          ]}
        >
          <PressableScale
            scaleTo={0.92}
            onPress={handlePickImages}
            disabled={isCurrentThreadStreaming || stagedAttachments.length >= maxImagesPerMessage}
            style={[
              styles.attachButton,
              (isCurrentThreadStreaming || stagedAttachments.length >= maxImagesPerMessage) && styles.attachButtonDisabled,
            ]}
            accessibilityLabel="Attach images"
            accessibilityRole="button"
          >
            <Svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke={aurora.acc1} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
              <Path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
            </Svg>
          </PressableScale>
          <PressableScale
            scaleTo={0.92}
            onPressIn={handleMicPressIn}
            onPressOut={handleMicPressOut}
            disabled={isCurrentThreadStreaming}
            style={[styles.attachButton, isCurrentThreadStreaming && styles.attachButtonDisabled]}
            accessibilityLabel="Hold to speak"
            accessibilityRole="button"
          >
            <Svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke={aurora.acc1} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
              <Path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
              <Path d="M19 10v2a7 7 0 0 1-14 0v-2" />
              <Path d="M12 19v4" />
              <Path d="M8 23h8" />
            </Svg>
          </PressableScale>
          <TextInput
            ref={inputRef}
            style={[styles.input, { color: colors.text, fontSize: sizes.text, backgroundColor: 'transparent' }]}
            placeholder="Ask Vela anything..."
            placeholderTextColor={colors.textDark}
            value={input}
            onChangeText={setInput}
            multiline
          />
          <SendStopButton
            isStreaming={Boolean(isCurrentThreadStreaming)}
            canSend={Boolean(input.trim() || stagedAttachments.length > 0)}
            onPress={handleSendPress}
            aurora={aurora}
            disabledColor={colors.textDark}
            fontSize={sizes.text}
          />
        </View>
      </View>

        {activeMenuMessage !== null ? (
          <MessageOptionsModal
            visible
            isRaw={!!showRawMap[activeMenuMessage.id]}
            onClose={() => setActiveMenuMessage(null)}
            onDownloadMd={() => handleDownloadMd(activeMenuMessage)}
            onRegenerate={() => handleRegenerate(activeMenuMessage)}
            onToggleRaw={() => toggleRaw(activeMenuMessage.id)}
            onBranch={() => handleBranch(activeMenuMessage)}
            onCopyText={() => handleCopyText(activeMenuMessage.content)}
            onCopyCode={() => handleCopyCodeBlocks(activeMenuMessage.content)}
            onShare={() => handleShareText(activeMenuMessage.content)}
            onShowInfo={() => handleShowInfo(activeMenuMessage)}
            onView={(content) => setViewerContent(content)}
            messageId={activeMenuMessage.id}
            messageContent={activeMenuMessage.content}
            themeColors={colors}
            isUser={activeMenuMessage.role === 'user'}
          />
        ) : null}
        {viewerContent ? (
          <MarkdownViewerOverlay
            visible
            content={viewerContent}
            onClose={() => setViewerContent(null)}
          />
        ) : null}
        {/* #158: in-app permission prompt for device actions requiring
            accessibility. Denying suppresses re-prompts for the session. */}
        {permissionPrompt !== null ? (
          <Modal
            visible
            transparent
            animationType="fade"
            onRequestClose={() => setPermissionPrompt(null)}
          >
            <View style={styles.permissionPromptOverlay}>
              <PermissionRequestCard
                permission="accessibility"
                rationale={getRationale('accessibility')}
                onGrant={async () => {
                  await requestPermission('accessibility');
                  setPermissionPrompt(null);
                }}
                onDeny={() => {
                  sessionDeniedPermissionsRef.current.add('accessibility');
                  setPermissionPrompt(null);
                }}
                onDontAskAgain={() => {
                  sessionDeniedPermissionsRef.current.add('accessibility');
                  setPermissionPrompt(null);
                }}
              />
            </View>
          </Modal>
        ) : null}
        {/* #583: just-in-time microphone consent on first mic tap. */}
        {voicePermissionPrompt ? (
          <Modal
            visible
            transparent
            animationType="fade"
            onRequestClose={() => setVoicePermissionPrompt(false)}
          >
            <View style={styles.permissionPromptOverlay}>
              <PermissionRequestCard
                permission="microphone"
                rationale={getRationale('microphone')}
                onGrant={async () => {
                  setVoicePermissionPrompt(false);
                  // Do not auto-start: granting permission is a tap on a modal,
                  // not a hold on the mic. The user presses and holds again.
                  await requestPermission('microphone');
                }}
                onDeny={() => {
                  sessionDeniedPermissionsRef.current.add('microphone');
                  setVoicePermissionPrompt(false);
                }}
                onDontAskAgain={() => {
                  sessionDeniedPermissionsRef.current.add('microphone');
                  setVoicePermissionPrompt(false);
                }}
              />
            </View>
          </Modal>
        ) : null}
        {voice.state.consentProvider !== null ? (
          <VoiceConsentModal
            visible
            provider={voice.state.consentProvider}
            onAccept={voice.acceptCloud}
            onDecline={voice.declineCloud}
          />
        ) : null}
    </KeyboardAvoidingView>
    </LinearGradient>
  );
}
