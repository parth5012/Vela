import React from 'react';
import renderer, { act } from 'react-test-renderer';
import * as Clipboard from 'expo-clipboard';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import { Share } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  buildHighlightedTextSegments,
  LiquidDecisionCard,
} from '../components/chat/LiquidDecisionCard';
import { DecisionConsentDialog } from '../components/chat/DecisionConsentDialog';
import DecisionResultsScreen from '../app/decisions';
import { useConfigStore } from '../store/useConfigStore';
import { useDecisionConsentStore } from '../store/useDecisionConsentStore';
import { useDecisionResultsStore } from '../store/useDecisionResultsStore';
import { parseMessage } from '../utils/messageParser';
import {
  executeLiquidDecisionTool,
  formatLiquidDecisionCallTag,
  parseLiquidDecisionEnvelope,
} from '../utils/liquidDecisionTool';
import type { LiquidDecisionToolEnvelope } from '../types/liquidDecisions';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

const mockNavigate = jest.fn();
const mockBack = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({
    navigate: (...args: unknown[]) => mockNavigate(...args),
    back: (...args: unknown[]) => mockBack(...args),
  }),
  router: {
    navigate: (...args: unknown[]) => mockNavigate(...args),
    back: (...args: unknown[]) => mockBack(...args),
  },
}));

jest.mock('expo-clipboard', () => ({
  setStringAsync: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn().mockResolvedValue(true),
  shareAsync: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('expo-file-system/legacy', () => ({
  cacheDirectory: 'file:///mock-cache/',
  documentDirectory: 'file:///mock-docs/',
  writeAsStringAsync: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('llama.rn', () => ({
  initLlama: jest.fn(),
}));

const FULL_ENVELOPE: LiquidDecisionToolEnvelope = {
  ok: true,
  mode: 'cloud',
  model: 'd1.2',
  executedAt: '2026-12-07T12:00:00.000Z',
  stateSummary: 'Server alert: billing API latency spiked to 2.4s in us-east-1.',
  estimate: {
    model: 'd1.2',
    estimatedTextTokens: 320,
    estimatedImageTokens: 256,
    estimatedAudioTokens: 0,
    estimatedTotalTokens: 576,
    estimatedCostUsd: 0.0002,
    payloadBytes: 1024,
    isLargeInput: false,
    warnings: [],
  },
  questions: {
    q_noul: { type: 'noul', instructions: 'Is this urgent?' },
    q_choice: {
      type: 'choice',
      instructions: 'Select team',
      criteria: { billing: 'Billing', infra: 'Infrastructure', support: 'Support' },
    },
    q_score: { type: 'score', instructions: 'Severity score', criteria: ['1', '2', '3', '4', '5'] },
    q_text: { type: 'text', instructions: 'Extract region' },
    q_number: { type: 'number', instructions: 'Extract latency', unit: 's' },
    q_date: { type: 'date', instructions: 'Due date' },
    q_spans: { type: 'spans', instructions: 'Highlight error phrases', max: 3 },
    q_box: { type: 'box', instructions: 'Locate error dialog' },
    q_boxes: { type: 'boxes', instructions: 'Locate warning badges', max: 3 },
  },
  response: {
    model: 'd1.2',
    answers: {
      q_noul: { type: 'noul', noul: 0.92 },
      q_choice: {
        type: 'choice',
        choice: 'infra',
        confidence: 0.86,
        probabilities: { infra: 0.86, billing: 0.1, support: 0.04 },
      },
      q_score: {
        type: 'score',
        score: 4,
        confidence: 0.81,
        probabilities: { '4': 0.81, '5': 0.12, '3': 0.07 },
      },
      q_text: { type: 'text', text: 'us-east-1', span: [49, 58], found: 0.99 },
      q_number: { type: 'number', number: 2.4, unit: 's', text: '2.4s', found: 0.98 },
      q_date: { type: 'date', date: '2026-05-01', text: 'May 1, 2026', span: null, found: 0.94 },
      q_spans: {
        type: 'spans',
        spans: [
          { text: 'billing API latency', span: [14, 33], found: 0.97 },
          { text: 'us-east-1', span: [49, 58], found: 0.95 },
        ],
        count: 2,
        at_least: false,
        presence: [0.97, 0.95],
      },
      q_box: {
        type: 'box',
        box: { top: 0.1, left: 0.2, bottom: 0.4, right: 0.6 },
        found: 0.95,
        confidence: 0.91,
      },
      q_boxes: {
        type: 'boxes',
        boxes: [
          { box: { top: 0.5, left: 0.1, bottom: 0.7, right: 0.3 }, found: 0.9, confidence: 0.88 },
          { box: { top: 0.6, left: 0.5, bottom: 0.85, right: 0.8 }, found: 0.84, confidence: 0.8 },
        ],
        count: 2,
        at_least: false,
        presence: [0.9, 0.84],
      },
    },
    usage: { input_tokens: 576, output_tokens: 0, cost: 0.0002 },
  },
};

function findButtonByText(tree: renderer.ReactTestRenderer, label: string) {
  const pressables = tree.root.findAll((node) => typeof node.props?.onPress === 'function');
  return pressables.find(
    (node) =>
      node.findAll(
        (child) =>
          typeof child.props?.children === 'string' &&
          child.props.children.includes(label)
      ).length > 0
  );
}

describe('LiquidDecisionCard & DecisionResultsScreen (#692)', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    await AsyncStorage.clear();
    useDecisionResultsStore.getState().clearResults();
    useDecisionConsentStore.setState({ consentQueue: [], pendingConsent: null });
    useConfigStore.setState({
      cloudApiKeys: { liquid: 'liq_test_key' },
      liquidDecisionModel: 'd1.2',
      liquidDecisionsBaseUrl: 'https://api.liquid.ai/decisions',
      localDecisionModelName: 'Liquid d1-omni 600M (GGUF)',
    });
  });

  it('builds non-overlapping highlighted text segments from spans', () => {
    const text = 'Server alert: billing API latency spiked in us-east-1.';
    const segments = buildHighlightedTextSegments(text, [
      { text: 'billing API latency', span: [14, 33], found: 0.97 },
      { text: 'us-east-1', span: null, found: 0.95 },
    ]);

    expect(segments.filter((s) => s.highlighted).map((s) => s.text)).toEqual([
      'billing API latency',
      'us-east-1',
    ]);
    expect(segments.map((s) => s.text).join('')).toBe(text);
  });

  it('renders all 9 typed answers, probability distributions, highlighted spans, and box overlays', () => {
    let tree!: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(
        <LiquidDecisionCard
          status="completed"
          envelope={FULL_ENVELOPE}
          sourceText="Server alert: billing API latency spiked to 2.4s in us-east-1."
          sourceImageUri="data:image/png;base64,iVBORw0KGgo="
        />
      );
    });

    const json = JSON.stringify(tree.toJSON());
    expect(json).toContain('92% Yes');
    expect(json).toContain('infra');
    expect(json).toContain('86%');
    expect(json).toContain('Score: 4');
    expect(json).toContain('2.4 s');
    expect(json).toContain('2026-05-01');
    expect(tree.root.findByProps({ testID: 'decision-spans-highlighted-text' })).toBeDefined();
    expect(
      tree.root.findAll((node) => String(node.type) === 'View' && node.props?.testID === 'decision-box-overlay')
    ).toHaveLength(2);
    expect(
      tree.root.findAll((node) => String(node.type) === 'View' && node.props?.testID === 'decision-box-rect-0')
    ).toHaveLength(2);
    expect(
      tree.root.findAll((node) => String(node.type) === 'View' && node.props?.testID === 'decision-box-rect-1')
    ).toHaveLength(1);
    act(() => {
      tree.unmount();
    });
  });

  it('supports evaluating progress/cancel, error/retry, and save/share/copy actions', async () => {
    const onCancel = jest.fn();
    const onRetry = jest.fn();
    const shareSpy = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' } as any);

    let progressTree!: renderer.ReactTestRenderer;
    act(() => {
      progressTree = renderer.create(
        <LiquidDecisionCard
          status="evaluating"
          model="d1.2-ultra"
          mode="cloud"
          questionCount={3}
          questionTypes={['noul', 'choice']}
          onCancel={onCancel}
        />
      );
    });
    expect(progressTree.root.findByProps({ testID: 'decision-progress-state' })).toBeDefined();
    const cancelBtn = findButtonByText(progressTree, 'Cancel');
    act(() => {
      cancelBtn!.props.onPress();
    });
    expect(onCancel).toHaveBeenCalledTimes(1);

    let errorTree!: renderer.ReactTestRenderer;
    act(() => {
      errorTree = renderer.create(
        <LiquidDecisionCard
          status="error"
          errorMessage="Liquid API rate limit exceeded"
          onRetry={onRetry}
        />
      );
    });
    expect(JSON.stringify(errorTree.toJSON())).toContain('Liquid API rate limit exceeded');
    const retryBtn = findButtonByText(errorTree, 'Retry');
    act(() => {
      retryBtn!.props.onPress();
    });
    expect(onRetry).toHaveBeenCalledTimes(1);

    let completedTree!: renderer.ReactTestRenderer;
    act(() => {
      completedTree = renderer.create(
        <LiquidDecisionCard status="completed" envelope={FULL_ENVELOPE} compact />
      );
    });

    await act(async () => {
      await findButtonByText(completedTree, 'Copy JSON')!.props.onPress();
    });
    expect(Clipboard.setStringAsync).toHaveBeenCalledWith(JSON.stringify(FULL_ENVELOPE, null, 2));

    await act(async () => {
      await findButtonByText(completedTree, 'Share')!.props.onPress();
    });
    expect(shareSpy).toHaveBeenCalled();

    await act(async () => {
      await findButtonByText(completedTree, 'Save')!.props.onPress();
    });
    expect(FileSystem.writeAsStringAsync).toHaveBeenCalled();
    expect(Sharing.shareAsync).toHaveBeenCalledWith(
      expect.stringContaining('liquid-decision-'),
      expect.objectContaining({ mimeType: 'application/json' })
    );

    act(() => {
      findButtonByText(completedTree, 'Results')!.props.onPress();
    });
    expect(mockNavigate).toHaveBeenCalledWith('/decisions');
    act(() => {
      progressTree.unmount();
      errorTree.unmount();
      completedTree.unmount();
    });
    shareSpy.mockRestore();
  });

  it('renders DecisionResultsScreen, executes interactive decision with consent, and displays result', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        model: 'd1.2',
        answers: {
          q1: {
            type: 'choice',
            choice: 'infrastructure',
            confidence: 0.91,
            probabilities: { infrastructure: 0.91, billing: 0.06, support: 0.03 },
          },
        },
        usage: { input_tokens: 180, output_tokens: 0, cost: 0.00004 },
      }),
    });
    (global as any).fetch = fetchMock;

    let screenTree!: renderer.ReactTestRenderer;
    let dialogTree!: renderer.ReactTestRenderer;
    act(() => {
      screenTree = renderer.create(<DecisionResultsScreen />);
      dialogTree = renderer.create(<DecisionConsentDialog />);
    });

    expect(screenTree.root.findByProps({ testID: 'decisions-empty-state' })).toBeDefined();

    const runBtn = screenTree.root.findByProps({ testID: 'run-decision-button' });
    let evalPromise!: Promise<void>;
    act(() => {
      evalPromise = runBtn.props.onPress();
    });

    // Wait a tick for async shouldPromptDecisionConsent -> consent dialog display
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const confirmBtn = findButtonByText(dialogTree, 'Run Decision');
    expect(confirmBtn).toBeDefined();
    await act(async () => {
      await confirmBtn!.props.onPress();
      await evalPromise;
    });

    expect(useDecisionResultsStore.getState().results).toHaveLength(1);
    expect(screenTree.root.findByProps({ testID: 'liquid-decision-card' })).toBeDefined();
    const screenTexts = screenTree.root
      .findAll((node) => typeof node.props?.children === 'string')
      .map((node) => node.props.children)
      .join(' ');
    expect(screenTexts).toContain('infrastructure');
    act(() => {
      screenTree.unmount();
      dialogTree.unmount();
    });
  });

  it('round-trips <call:liquid_decision> through parseMessage -> parseLiquidDecisionEnvelope and handles edge-case answers', async () => {
    const tag = formatLiquidDecisionCallTag(
      { questions: FULL_ENVELOPE.questions },
      JSON.stringify(FULL_ENVELOPE)
    );
    const segments = parseMessage(tag);
    expect(segments).toHaveLength(1);
    expect(segments[0].type).toBe('tool_call');
    expect(segments[0].name).toBe('liquid_decision');
    const bodyText = (segments[0].children || [])
      .map((c) => c.content || '')
      .join('');
    const parsed = parseLiquidDecisionEnvelope(bodyText);
    expect(parsed?.ok).toBe(true);

    // Malformed ok:true envelope missing response.answers/estimate returns null cleanly
    expect(parseLiquidDecisionEnvelope('{"ok":true}')).toBeNull();

    const edgeEnvelope: LiquidDecisionToolEnvelope = {
      ...FULL_ENVELOPE,
      questions: {
        q_multi: {
          type: 'choice',
          instructions: { summary: 'Pick multiple teams' },
          multiple: true,
          criteria: { billing: 'Billing', infra: 'Infra' },
        },
        q_num_null: { type: 'number', instructions: 'Optional amount', unit: 'USD' },
        q_date_null: { type: 'date', instructions: 'Optional date' },
      },
      response: {
        model: 'd1.2',
        answers: {
          q_multi: {
            type: 'choice',
            choices: ['billing', 'infra'],
            probabilities: { billing: 0.72, infra: 0.65 },
          },
          q_num_null: { type: 'number', number: null, text: null },
          q_date_null: { type: 'date', date: null, text: null, span: null, found: 0 },
        },
        usage: { input_tokens: 50, output_tokens: 0 },
      },
    };

    let edgeTree!: renderer.ReactTestRenderer;
    act(() => {
      edgeTree = renderer.create(
        <LiquidDecisionCard status="completed" envelope={edgeEnvelope} />
      );
    });
    const json = JSON.stringify(edgeTree.toJSON());
    expect(json).toContain('billing, infra');
    expect(json).toContain('No value');
    expect(json).toContain('No date');
    expect(json).not.toContain('"null USD"');
    act(() => {
      edgeTree.unmount();
    });

    // AbortSignal during in-flight execution marks store as cancelled (not completed)
    const abortCtrl = new AbortController();
    const res = await executeLiquidDecisionTool(
      {
        questions: { q1: { type: 'noul', instructions: 'Urgent?' } },
        state: 'Alert',
        execution_mode: 'cloud',
      },
      {
        signal: abortCtrl.signal,
        consentHandler: async () => ({ approved: true }),
        runCloud: async () => {
          abortCtrl.abort();
          return FULL_ENVELOPE.response;
        },
        getConfig: () => ({
          connectionMode: 'cloud',
          liquidApiKey: 'liq_test',
          liquidDecisionModel: 'd1.2',
          liquidDecisionsBaseUrl: '',
          localDecisionModelName: 'Liquid d1-omni 600M (GGUF)',
        }),
      }
    );
    expect(res.success).toBe(false);
    expect(res.blockedByConsent).toBe(true);
    expect(useDecisionResultsStore.getState().activeExecution?.status).toBe('cancelled');

    // Escaping </call:x> and <think> inside tag output preserves parseMessage round-trip
    const hostileEnvelope: LiquidDecisionToolEnvelope = {
      ...FULL_ENVELOPE,
      stateSummary: 'Snippet with </call:x> and <think> tag',
    };
    const hostileTag = formatLiquidDecisionCallTag(
      { state: 'Snippet with </call:x> and <think> tag' },
      JSON.stringify(hostileEnvelope)
    );
    const hostileSegs = parseMessage(hostileTag);
    expect(hostileSegs).toHaveLength(1);
    expect(hostileSegs[0].isClosed).toBe(true);
    const hostileBody = (hostileSegs[0].children || []).map((c) => c.content || '').join('');
    expect(parseLiquidDecisionEnvelope(hostileBody)?.ok).toBe(true);

    // Null / malformed bounding boxes do not crash LiquidDecisionCard
    const malformedBoxEnvelope: LiquidDecisionToolEnvelope = {
      ...FULL_ENVELOPE,
      questions: { q_boxes: { type: 'boxes', instructions: 'Check boxes' } },
      response: {
        model: 'd1.2',
        answers: {
          q_boxes: {
            type: 'boxes',
            boxes: [
              { box: null as any, found: 0.4, confidence: 0.4 },
              { box: { top: undefined, left: 0.1, bottom: 0.5, right: 0.5 } as any, found: 0.8, confidence: 0.8 },
            ],
            count: 2,
            at_least: false,
            presence: [0.4, 0.8],
          },
        },
        usage: { input_tokens: 40, output_tokens: 0 },
      },
    };
    let boxTree!: renderer.ReactTestRenderer;
    act(() => {
      boxTree = renderer.create(<LiquidDecisionCard status="completed" envelope={malformedBoxEnvelope} />);
    });
    expect(boxTree.root.findByProps({ testID: 'decision-box-overlay' })).toBeDefined();
    act(() => {
      boxTree.unmount();
    });

    // Store cancelExecution aborts in-flight consent/cloud signal even without deps.onCancel
    let observedSignal: AbortSignal | undefined;
    const cancelPromise = executeLiquidDecisionTool(
      {
        questions: { q1: { type: 'noul', instructions: 'Urgent?' } },
        state: 'Alert',
        execution_mode: 'cloud',
      },
      {
        consentHandler: (_req, sig) =>
          new Promise((resolve) => {
            observedSignal = sig;
            sig?.addEventListener('abort', () => resolve({ approved: false, reason: 'Aborted via card' }), {
              once: true,
            });
          }),
        runCloud: jest.fn(),
        getConfig: () => ({
          connectionMode: 'cloud',
          liquidApiKey: 'liq_test',
          liquidDecisionModel: 'd1.2',
          liquidDecisionsBaseUrl: '',
          localDecisionModelName: 'Liquid d1-omni 600M (GGUF)',
        }),
      }
    );
    await new Promise((r) => setTimeout(r, 10));
    useDecisionResultsStore.getState().cancelExecution();
    const cancelledOutcome = await cancelPromise;
    expect(observedSignal?.aborted).toBe(true);
    expect(cancelledOutcome.success).toBe(false);
    expect(cancelledOutcome.blockedByConsent).toBe(true);
  });

  it('tracks concurrent executions independently by ID and survives null/malformed answer entries', async () => {
    const cancel1 = jest.fn();
    const cancel2 = jest.fn();
    const id1 = useDecisionResultsStore.getState().startExecution({
      mode: 'cloud',
      model: 'd1.2',
      questionCount: 1,
      questionTypes: ['noul'],
      onCancel: cancel1,
    });
    const id2 = useDecisionResultsStore.getState().startExecution({
      mode: 'local',
      model: 'Liquid d1-omni 600M (GGUF)',
      questionCount: 1,
      questionTypes: ['choice'],
      onCancel: cancel2,
    });

    // Cancelling id1 specifically must not cancel id2
    useDecisionResultsStore.getState().cancelExecution(id1);
    expect(cancel1).toHaveBeenCalledTimes(1);
    expect(cancel2).not.toHaveBeenCalled();
    expect(useDecisionResultsStore.getState().activeExecutions[id1].status).toBe('cancelled');
    expect(useDecisionResultsStore.getState().activeExecutions[id2].status).toBe('evaluating');

    // Malformed / null / unknown answers render gracefully without crashing
    const weirdEnvelope: LiquidDecisionToolEnvelope = {
      ...FULL_ENVELOPE,
      executionId: id2,
      response: {
        model: 'd1.2',
        answers: {
          q_null: null as any,
          q_future: { type: 'future_type', score: 1 } as any,
          q_bad_choice: { type: 'choice', choices: 'not-an-array' as any, probabilities: null as any },
        },
        usage: { input_tokens: 10, output_tokens: 0 },
      },
    };
    let weirdTree!: renderer.ReactTestRenderer;
    act(() => {
      weirdTree = renderer.create(<LiquidDecisionCard status="completed" envelope={weirdEnvelope} />);
    });
    expect(
      weirdTree.root.findAll(
        (n) => typeof n.props?.children === 'string' && n.props.children.includes('Malformed answer payload')
      ).length
    ).toBeGreaterThan(0);
    act(() => {
      weirdTree.unmount();
    });
  });

  it('caps finished activeExecutions in useDecisionResultsStore while preserving evaluating entries', () => {
    useDecisionResultsStore.getState().clearResults();
    const pendingId = useDecisionResultsStore.getState().startExecution({
      mode: 'cloud',
      model: 'd1.2',
      questionCount: 1,
      questionTypes: ['noul'],
    });
    for (let i = 0; i < 25; i++) {
      const execId = useDecisionResultsStore.getState().startExecution({
        mode: 'cloud',
        model: 'd1.2',
        questionCount: 1,
        questionTypes: ['noul'],
      });
      useDecisionResultsStore.getState().failExecution(execId, 'error', `err-${i}`);
    }
    const { activeExecutions } = useDecisionResultsStore.getState();
    const finished = Object.values(activeExecutions).filter((e) => e.status !== 'evaluating');
    expect(finished.length).toBe(20);
    expect(activeExecutions[pendingId]?.status).toBe('evaluating');
  });
});
