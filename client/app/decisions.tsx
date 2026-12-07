import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { LiquidDecisionCard } from '../components/chat/LiquidDecisionCard';
import PressableScale from '../components/ui/PressableScale';
import { useAurora } from '../hooks/useAurora';
import { useConfigStore } from '../store/useConfigStore';
import {
  useDecisionResultsStore,
  type DecisionSessionRecord,
} from '../store/useDecisionResultsStore';
import type { LiquidQuestion, LiquidQuestionType } from '../types/liquidDecisions';
import { formatEstimatedDecisionCost } from '../utils/liquidDecisionConsent';
import { executeLiquidDecisionTool } from '../utils/liquidDecisionTool';
import { estimateDecisionInput } from '../utils/providers/liquidDecisions';
import { hexToRgba } from '../utils/theme';

const INTERACTIVE_TYPES: { id: Exclude<LiquidQuestionType, 'box' | 'boxes'>; label: string }[] = [
  { id: 'noul', label: 'noul' },
  { id: 'choice', label: 'choice' },
  { id: 'score', label: 'score' },
  { id: 'text', label: 'text' },
  { id: 'number', label: 'number' },
  { id: 'date', label: 'date' },
  { id: 'spans', label: 'spans' },
];

const MODE_OPTIONS: { id: 'auto' | 'cloud' | 'local'; label: string }[] = [
  { id: 'auto', label: 'Auto' },
  { id: 'cloud', label: 'Cloud d1.2' },
  { id: 'local', label: 'On-Device' },
];

export default function DecisionResultsScreen() {
  const router = useRouter();
  const { colors, sizes, aurora } = useAurora();
  const liquidDecisionModel = useConfigStore((s) => s.liquidDecisionModel || 'd1.2');
  const localDecisionModelName = useConfigStore(
    (s) => s.localDecisionModelName || 'Liquid d1-omni 600M (GGUF)'
  );
  const liquidApiKey = useConfigStore((s) => s.cloudApiKeys?.liquid || '');

  const activeExecution = useDecisionResultsStore((s) => s.activeExecution);
  const results = useDecisionResultsStore((s) => s.results);
  const clearResults = useDecisionResultsStore((s) => s.clearResults);

  const [stateText, setStateText] = useState(
    'Server alert: billing API latency spiked to 2.4s in us-east-1. Priority escalation requested before 2026-05-01 for $240 invoice.'
  );
  const [questionType, setQuestionType] = useState<Exclude<LiquidQuestionType, 'box' | 'boxes'>>('choice');
  const [instructions, setInstructions] = useState('Classify the primary issue category');
  const [choiceOptions, setChoiceOptions] = useState('billing, infrastructure, support');
  const [executionMode, setExecutionMode] = useState<'auto' | 'cloud' | 'local'>('auto');
  const [inlineError, setInlineError] = useState<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      abortControllerRef.current?.abort();
    };
  }, []);

  const accent = aurora.acc1 || '#801D78';

  const builtQuestion = useMemo<LiquidQuestion>(() => {
    const cleanInstructions = instructions.trim() || 'Evaluate the input state';
    if (questionType === 'choice') {
      const parts = choiceOptions
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const criteria: Record<string, string> = {};
      for (const p of parts.length > 0 ? parts : ['yes', 'no']) {
        criteria[p] = p;
      }
      return { type: 'choice', instructions: cleanInstructions, criteria };
    }
    if (questionType === 'score') {
      return {
        type: 'score',
        instructions: cleanInstructions,
        criteria: ['1', '2', '3', '4', '5'],
      };
    }
    if (questionType === 'spans') {
      return { type: 'spans', instructions: cleanInstructions, max: 4 };
    }
    return { type: questionType, instructions: cleanInstructions } as LiquidQuestion;
  }, [questionType, instructions, choiceOptions]);

  const targetPreviewMode: 'cloud' | 'local' =
    executionMode === 'local'
      ? 'local'
      : executionMode === 'cloud'
      ? 'cloud'
      : liquidApiKey.trim()
      ? 'cloud'
      : 'local';

  const targetPreviewModel =
    targetPreviewMode === 'local' ? localDecisionModelName : liquidDecisionModel;

  const liveEstimate = useMemo(() => {
    try {
      return estimateDecisionInput({
        request: {
          model: targetPreviewModel,
          state: stateText,
          questions: { q1: builtQuestion },
        },
      });
    } catch {
      return null;
    }
  }, [targetPreviewModel, stateText, builtQuestion]);

  const handleEvaluate = async () => {
    setInlineError(null);
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    const res = await executeLiquidDecisionTool(
      {
        questions: { q1: builtQuestion },
        state: stateText,
        execution_mode: executionMode,
      },
      {
        signal: controller.signal,
        onCancel: () => controller.abort(),
      }
    );

    if (isMountedRef.current && !res.success && res.envelope && !res.envelope.ok) {
      setInlineError(res.envelope.error);
    }
  };

  const handleCancelActive = () => {
    abortControllerRef.current?.abort();
    useDecisionResultsStore.getState().cancelExecution(activeExecution?.id);
  };

  const renderResultItem = ({ item }: { item: DecisionSessionRecord }) => (
    <View style={styles.resultWrapper}>
      <LiquidDecisionCard
        status="completed"
        envelope={item.envelope}
        sourceText={item.sourceText}
        sourceImageUri={item.sourceImages?.[0]}
        onRetry={handleEvaluate}
      />
    </View>
  );

  const listHeader = (
    <View style={styles.headerSections}>
      {/* Engine status banner */}
      <View
        style={[
          styles.statusBanner,
          { backgroundColor: colors.glass, borderColor: colors.glassBorder },
        ]}
      >
        <View style={styles.statusRow}>
          <Text style={[styles.statusLabel, { color: colors.textMuted }]}>Cloud Model</Text>
          <Text style={[styles.statusValue, { color: colors.text }]}>
            {`${liquidDecisionModel} (${liquidApiKey.trim() ? 'Key configured' : 'No API key'})`}
          </Text>
        </View>
        <View style={styles.statusRow}>
          <Text style={[styles.statusLabel, { color: colors.textMuted }]}>On-Device Model</Text>
          <Text style={[styles.statusValue, { color: colors.text }]}>{localDecisionModelName}</Text>
        </View>
      </View>

      {/* Active execution progress / error */}
      {activeExecution && activeExecution.status !== 'completed' && (
        <LiquidDecisionCard
          status={activeExecution.status}
          model={activeExecution.model}
          mode={activeExecution.mode}
          questionCount={activeExecution.questionCount}
          questionTypes={activeExecution.questionTypes}
          errorMessage={activeExecution.errorMessage}
          onCancel={activeExecution.status === 'evaluating' ? handleCancelActive : undefined}
          onRetry={
            activeExecution.status === 'error' || activeExecution.status === 'cancelled'
              ? handleEvaluate
              : undefined
          }
        />
      )}

      {/* Quick evaluator workbench */}
      <View
        style={[
          styles.workbenchCard,
          { backgroundColor: colors.bubbleAssistant, borderColor: colors.bubbleAssistantBorder },
        ]}
      >
        <Text style={[styles.sectionTitle, { color: colors.text, fontSize: sizes.text }]}>
          Evaluate Structured Decision
        </Text>

        <Text style={[styles.fieldLabel, { color: colors.textMuted }]}>Question Type</Text>
        <View style={styles.chipGroup}>
          {INTERACTIVE_TYPES.map((item) => {
            const active = questionType === item.id;
            return (
              <Pressable
                key={item.id}
                onPress={() => setQuestionType(item.id)}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                style={[
                  styles.filterChip,
                  {
                    backgroundColor: active ? accent : colors.glass,
                    borderColor: active ? accent : colors.glassBorder,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.filterChipText,
                    { color: active ? aurora.onAccent : colors.text },
                  ]}
                >
                  {item.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <Text style={[styles.fieldLabel, { color: colors.textMuted }]}>Instructions</Text>
        <TextInput
          value={instructions}
          onChangeText={setInstructions}
          placeholder="What should Liquid d1 evaluate?"
          placeholderTextColor={colors.textDark}
          style={[
            styles.input,
            { backgroundColor: colors.glass, borderColor: colors.glassBorder, color: colors.text },
          ]}
        />

        {questionType === 'choice' && (
          <>
            <Text style={[styles.fieldLabel, { color: colors.textMuted }]}>
              Choice Options (comma-separated)
            </Text>
            <TextInput
              value={choiceOptions}
              onChangeText={setChoiceOptions}
              placeholder="billing, infrastructure, support"
              placeholderTextColor={colors.textDark}
              style={[
                styles.input,
                {
                  backgroundColor: colors.glass,
                  borderColor: colors.glassBorder,
                  color: colors.text,
                },
              ]}
            />
          </>
        )}

        <Text style={[styles.fieldLabel, { color: colors.textMuted }]}>State Input</Text>
        <TextInput
          value={stateText}
          onChangeText={setStateText}
          multiline
          numberOfLines={3}
          placeholder="Paste text to classify, score, or extract spans from..."
          placeholderTextColor={colors.textDark}
          style={[
            styles.input,
            styles.textArea,
            { backgroundColor: colors.glass, borderColor: colors.glassBorder, color: colors.text },
          ]}
        />

        <Text style={[styles.fieldLabel, { color: colors.textMuted }]}>Execution Target</Text>
        <View style={styles.chipGroup}>
          {MODE_OPTIONS.map((opt) => {
            const active = executionMode === opt.id;
            return (
              <Pressable
                key={opt.id}
                onPress={() => setExecutionMode(opt.id)}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                style={[
                  styles.filterChip,
                  {
                    backgroundColor: active ? hexToRgba(accent, 0.16) : colors.glass,
                    borderColor: active ? accent : colors.glassBorder,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.filterChipText,
                    { color: active ? accent : colors.text },
                  ]}
                >
                  {opt.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {liveEstimate && (
          <Text style={[styles.estimateLine, { color: colors.textMuted }]}>
            {`Estimated: ~${liveEstimate.estimatedTotalTokens} tokens (${formatEstimatedDecisionCost(
              liveEstimate,
              targetPreviewMode
            )})`}
          </Text>
        )}

        {inlineError && (
          <Text style={[styles.inlineError, { color: accent }]}>{inlineError}</Text>
        )}

        <PressableScale
          scaleTo={0.97}
          onPress={handleEvaluate}
          disabled={activeExecution?.status === 'evaluating'}
          accessibilityRole="button"
          accessibilityLabel="Run Liquid Decision"
          testID="run-decision-button"
          style={[styles.runButton, { backgroundColor: accent }]}
        >
          <Text style={[styles.runButtonText, { color: aurora.onAccent }]}>
            {activeExecution?.status === 'evaluating' ? 'Evaluating...' : 'Run Decision'}
          </Text>
        </PressableScale>
      </View>

      <View style={styles.resultsHeaderRow}>
        <Text style={[styles.sectionTitle, { color: colors.text, fontSize: sizes.text }]}>
          {`Session Results (${results.length})`}
        </Text>
        <Text style={[styles.ephemeralHint, { color: colors.textMuted }]}>
          Ephemeral in-memory session
        </Text>
      </View>
    </View>
  );

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: colors.skyTop }]}>
      <View style={[styles.topHeader, { borderBottomColor: colors.glassBorder }]}>
        <PressableScale
          scaleTo={0.95}
          onPress={() => (router.canGoBack() ? router.back() : router.navigate('/'))}
          accessibilityRole="button"
          accessibilityLabel="Go back"
          style={[styles.headerBtn, { borderColor: colors.glassBorder, backgroundColor: colors.glass }]}
        >
          <Text style={[styles.headerBtnText, { color: colors.text }]}>Back</Text>
        </PressableScale>

        <Text style={[styles.screenTitle, { color: colors.text, fontSize: sizes.title }]}>
          Decision Results
        </Text>

        <PressableScale
          scaleTo={0.95}
          onPress={clearResults}
          accessibilityRole="button"
          accessibilityLabel="Clear session decision results"
          style={[styles.headerBtn, { borderColor: colors.glassBorder, backgroundColor: colors.glass }]}
        >
          <Text style={[styles.headerBtnText, { color: colors.textMuted }]}>Clear</Text>
        </PressableScale>
      </View>

      <FlatList
        testID="decisions-flat-list"
        data={results}
        keyExtractor={(item) => item.id}
        renderItem={renderResultItem}
        ListHeaderComponent={listHeader}
        ListEmptyComponent={
          <View
            testID="decisions-empty-state"
            style={[
              styles.emptyCard,
              { backgroundColor: colors.glass, borderColor: colors.glassBorder },
            ]}
          >
            <Text style={[styles.emptyTitle, { color: colors.text }]}>
              No decisions evaluated in this session yet
            </Text>
            <Text style={[styles.emptySubtitle, { color: colors.textMuted }]}>
              Run an evaluation above or ask an agent in chat to invoke liquid_decision.
            </Text>
          </View>
        }
        contentContainerStyle={styles.listContent}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  topHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
  },
  headerBtn: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  headerBtnText: {
    fontSize: 13,
    fontWeight: '600',
  },
  screenTitle: {
    fontWeight: '700',
  },
  listContent: {
    padding: 16,
    gap: 14,
  },
  headerSections: {
    gap: 14,
  },
  statusBanner: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 12,
    gap: 6,
  },
  statusRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 12,
  },
  statusLabel: {
    fontSize: 12,
    fontWeight: '600',
  },
  statusValue: {
    fontSize: 12,
    fontWeight: '500',
    flexShrink: 1,
    textAlign: 'right',
  },
  workbenchCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 14,
    gap: 8,
  },
  sectionTitle: {
    fontWeight: '700',
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: '600',
    marginTop: 2,
  },
  chipGroup: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  filterChip: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  filterChipText: {
    fontSize: 12,
    fontWeight: '600',
  },
  input: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 13,
  },
  textArea: {
    minHeight: 72,
    textAlignVertical: 'top',
  },
  estimateLine: {
    fontSize: 12,
  },
  inlineError: {
    fontSize: 12,
    fontWeight: '600',
  },
  runButton: {
    borderRadius: 12,
    paddingVertical: 11,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
  },
  runButtonText: {
    fontSize: 14,
    fontWeight: '700',
  },
  resultsHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
  },
  ephemeralHint: {
    fontSize: 11,
  },
  resultWrapper: {
    marginBottom: 12,
    alignItems: 'center',
  },
  emptyCard: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 16,
    gap: 6,
  },
  emptyTitle: {
    fontSize: 14,
    fontWeight: '700',
  },
  emptySubtitle: {
    fontSize: 12,
    lineHeight: 18,
  },
});
