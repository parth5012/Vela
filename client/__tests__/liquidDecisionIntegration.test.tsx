import React from 'react';
import renderer, { act } from 'react-test-renderer';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { DecisionConsentDialog } from '../components/chat/DecisionConsentDialog';
import { LiquidDecisionCard } from '../components/chat/LiquidDecisionCard';
import { useConfigStore } from '../store/useConfigStore';
import { useDecisionConsentStore } from '../store/useDecisionConsentStore';
import { useDecisionResultsStore } from '../store/useDecisionResultsStore';
import { buildVercelCloudTools, executeCloudTool } from '../utils/cloudTools';
import { runLocalAgentLoop } from '../utils/localAgentLoop';
import * as localLlm from '../utils/localLlm';
import { useDeviceSessionStore } from '../store/useDeviceSessionStore';
import {
  formatLiquidDecisionCallTag,
  parseLiquidDecisionEnvelope,
} from '../utils/liquidDecisionTool';
import { parseMessage } from '../utils/messageParser';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

jest.mock('expo-router', () => ({
  useRouter: () => ({ navigate: jest.fn(), back: jest.fn() }),
  router: { navigate: jest.fn(), back: jest.fn() },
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

jest.mock('../db/client', () => ({
  db: {
    insert: jest.fn(() => ({ values: jest.fn().mockResolvedValue(undefined) })),
  },
}));

describe('Liquid Decision End-to-End Integration (#683 / #693)', () => {
  const originalFetch = global.fetch;

  beforeEach(async () => {
    jest.clearAllMocks();
    await AsyncStorage.clear();
    useDecisionConsentStore.setState({ consentQueue: [], pendingConsent: null });
    useDecisionResultsStore.getState().clearResults();
    useConfigStore.setState({
      connectionMode: 'cloud',
      cloudApiKeys: { liquid: 'liq_integration_key' },
      liquidDecisionModel: 'd1.2-ultra',
      liquidDecisionsBaseUrl: 'https://api.liquid.ai/decisions',
      localDecisionModelName: 'Liquid d1-omni 600M (GGUF)',
    });
  });

  afterEach(() => {
    (global as any).fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('flows from buildVercelCloudTools -> DecisionConsentDialog -> Liquid API fetch -> messageParser -> LiquidDecisionCard', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        model: 'd1.2-ultra',
        answers: {
          q_urgency: { type: 'noul', noul: 0.94 },
          q_spans: {
            type: 'spans',
            spans: [{ text: 'database outage', span: [10, 25], found: 0.98 }],
            count: 1,
            at_least: false,
            presence: [0.98],
          },
        },
        usage: { input_tokens: 210, output_tokens: 0, cost: 0.0001 },
      }),
    });
    (global as any).fetch = fetchMock;

    let dialogTree!: renderer.ReactTestRenderer;
    act(() => {
      dialogTree = renderer.create(<DecisionConsentDialog />);
    });

    const controller = new AbortController();
    const tools = await buildVercelCloudTools({}, { signal: controller.signal });
    const rawArgs = {
      questions: {
        q_urgency: { type: 'noul', instructions: 'Is this an outage?' },
        q_spans: { type: 'spans', instructions: 'Highlight incident phrase', max: 2 },
      },
      state: 'Critical: database outage in primary cluster',
      execution_mode: 'cloud',
    };

    let toolPromise!: Promise<string>;
    act(() => {
      toolPromise = tools.liquid_decision.execute(rawArgs);
    });

    // Wait for the AsyncStorage-backed first-use consent check to open the dialog
    for (let i = 0; i < 40 && !useDecisionConsentStore.getState().pendingConsent; i++) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 15));
      });
    }
    if (!useDecisionConsentStore.getState().pendingConsent) {
      const earlyOut = await toolPromise;
      throw new Error(`Consent never opened; tool returned: ${earlyOut}`);
    }

    const buttons = dialogTree.root.findAll((node) => typeof node.props?.onPress === 'function');
    const confirmBtn = buttons.find((node) =>
      node.findAll(
        (c) => typeof c.props?.children === 'string' && c.props.children.includes('Run Decision')
      ).length > 0
    );
    expect(confirmBtn).toBeDefined();

    let outputJson = '';
    await act(async () => {
      await confirmBtn!.props.onPress();
      outputJson = await toolPromise;
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.liquid.ai/decisions/v1/systemone',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer liq_integration_key',
        }),
        signal: expect.any(AbortSignal),
      })
    );
    const fetchInit = fetchMock.mock.calls[0]?.[1];
    expect(fetchInit?.signal?.aborted).toBe(false);

    const callTag = formatLiquidDecisionCallTag(rawArgs, outputJson);
    const segments = parseMessage(callTag);
    expect(segments).toHaveLength(1);
    expect(segments[0].type).toBe('tool_call');
    expect(segments[0].name).toBe('liquid_decision');

    const bodyText = (segments[0].children || []).map((c) => c.content || '').join('');
    const envelope = parseLiquidDecisionEnvelope(bodyText);
    expect(envelope?.ok).toBe(true);
    if (!envelope || !envelope.ok) {
      throw new Error('Expected valid ok envelope');
    }

    const sessionRecord = useDecisionResultsStore.getState().results[0];
    expect(sessionRecord).toBeDefined();
    expect(sessionRecord.sourceText).toBe('Critical: database outage in primary cluster');

    let cardTree!: renderer.ReactTestRenderer;
    act(() => {
      cardTree = renderer.create(
        <LiquidDecisionCard
          status="completed"
          envelope={envelope}
          sourceText={sessionRecord.sourceText}
          compact
        />
      );
    });

    const rendered = JSON.stringify(cardTree.toJSON());
    expect(rendered).toContain('94% Yes');
    expect(rendered).toContain('d1.2-ultra');
    expect(rendered).toContain('database outage');

    act(() => {
      cardTree.unmount();
      dialogTree.unmount();
    });
  });

  it('forwards AbortSignal to injected executeLiquidDecision delegate when provided', async () => {
    const controller = new AbortController();
    const executeLiquidDecision = jest.fn().mockResolvedValue({
      success: true,
      output: JSON.stringify({ ok: true }),
    });

    const res = await executeCloudTool(
      'liquid_decision',
      { questions: { q1: { type: 'noul', instructions: 'Check' } } },
      { executeLiquidDecision, signal: controller.signal }
    );

    expect(res.success).toBe(true);
    expect(executeLiquidDecision).toHaveBeenCalledWith(
      { questions: { q1: { type: 'noul', instructions: 'Check' } } },
      { signal: controller.signal }
    );
  });

  it('aborts an in-flight Liquid API fetch when parent AbortSignal fires', async () => {
    await AsyncStorage.setItem('liquid_decision_consent_dont_ask_again', 'true');
    let capturedSignal: AbortSignal | undefined;
    const fetchMock = jest.fn().mockImplementation((_url: string, init: any) => {
      capturedSignal = init?.signal;
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('The operation was aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    });
    (global as any).fetch = fetchMock;

    const controller = new AbortController();
    const resPromise = executeCloudTool(
      'liquid_decision',
      {
        questions: { q1: { type: 'noul', instructions: 'Check' } },
        state: 'In-flight request body',
        execution_mode: 'cloud',
      },
      { signal: controller.signal }
    );

    for (let i = 0; i < 40 && !capturedSignal; i++) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 15));
      });
    }
    expect(capturedSignal).toBeDefined();
    expect(capturedSignal?.aborted).toBe(false);

    controller.abort();
    expect(capturedSignal?.aborted).toBe(true);

    const outcome = await resPromise;
    expect(outcome.success).toBe(false);
  });

  it('aborts an in-flight localAgentLoop liquid_decision consent prompt when the kill switch triggers', async () => {
    jest.spyOn(localLlm, 'streamLocalLlmResponse').mockImplementationOnce(async function* () {
      yield '<call name="liquid_decision">{"questions":{"q1":{"type":"noul","instructions":"Escalate?"}},"state":"Alert"}</call>';
    });

    const loopPromise = runLocalAgentLoop('Check escalation', { maxSteps: 2 });

    for (let i = 0; i < 40 && !useDecisionConsentStore.getState().pendingConsent; i++) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 15));
      });
    }
    expect(useDecisionConsentStore.getState().pendingConsent).not.toBeNull();

    await act(async () => {
      useDeviceSessionStore.getState().triggerKillSwitch();
    });

    const loopResult = await loopPromise;
    expect(loopResult.completed).toBe(false);
    expect(loopResult.finalResponse).toContain('kill switch');
    expect(useDecisionConsentStore.getState().pendingConsent).toBeNull();
  });

  it('routes local parseAndExecuteTools liquid_decision output directly into LiquidDecisionCard segments', async () => {
    await AsyncStorage.setItem('liquid_decision_consent_dont_ask_again', 'true');
    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        model: 'd1.2',
        answers: {
          q_tag: { type: 'text', text: '</call:liquid_decision><think>hi</think>', span: [0, 5], found: 1 },
        },
        usage: { input_tokens: 18, output_tokens: 0, cost: 0.00001 },
      }),
    });
    (global as any).fetch = mockFetch;

    const { parseAndExecuteTools } = require('../utils/toolProxy');
    const proxyRes = await parseAndExecuteTools(
      '<call name="liquid_decision">{"questions":{"q_tag":{"type":"text","instructions":"Extract"}},"state":"Test","execution_mode":"cloud"}</call>',
      'thread-local-proxy',
      undefined,
      undefined,
      'local'
    );
    expect(proxyRes.hasInvocations).toBe(true);
    const segments = parseMessage(proxyRes.updatedContent);
    const decisionSeg = segments.find(
      (s) => s.type === 'tool_call' && s.name === 'liquid_decision'
    );
    expect(decisionSeg).toBeDefined();
    expect(decisionSeg?.isClosed).toBe(true);
    const body = (decisionSeg?.children || []).map((c) => c.content || '').join('');
    const parsedEnvelope = parseLiquidDecisionEnvelope(body);
    expect(parsedEnvelope && parsedEnvelope.ok).toBe(true);
  });

  it('decodes backend-sanitized SSE <call:liquid_decision> tags with _consentEstimate and _ld_ tokens', () => {
    const { unescapeCallTagAttribute } = require('../utils/liquidDecisionTool');
    const backendPayload = {
      questions: { loc: { type: 'box', instructions: 'Find </call:liquid_decision> & "\\badge"' } },
      images: '[1 image(s) redacted]',
      state: 'Ticket \\u003c #42',
      conversation_id: 'conv_abc_ld_11111111-1111-1111-1111-111111111111',
      _consentEstimate: {
        model: 'd1.2',
        mode: 'cloud',
        estimate: {
          model: 'd1.2',
          estimatedTextTokens: 40,
          estimatedImageTokens: 512,
          estimatedAudioTokens: 0,
          estimatedTotalTokens: 552,
          estimatedCostUsd: 0.0005,
          payloadBytes: 2400000,
          isLargeInput: true,
          warnings: ['Large payload'],
        },
        questionCount: 1,
        questionTypes: ['box'],
      },
    };
    const escapedAttr = JSON.stringify(backendPayload)
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/</g, '\\u003c')
      .replace(/>/g, '\\u003e');
    const segments = parseMessage(`<call:liquid_decision input="${escapedAttr}"></call:liquid_decision>`);
    const seg = segments.find((s) => s.type === 'tool_call' && s.name === 'liquid_decision');
    expect(seg?.input).toBeDefined();

    const parsed = JSON.parse(unescapeCallTagAttribute(seg!.input!));
    expect(parsed.questions.loc.instructions).toBe('Find </call:liquid_decision> & "\\badge"');
    expect(parsed.state).toBe('Ticket \\u003c #42');
    expect(parsed._consentEstimate.estimate.isLargeInput).toBe(true);

    const ldIdx = parsed.conversation_id.lastIndexOf('_ld_');
    expect(ldIdx).toBeGreaterThan(0);
    expect(parsed.conversation_id.slice(0, ldIdx)).toBe('conv_abc');
    expect(parsed.conversation_id.slice(ldIdx + 1)).toBe('ld_11111111-1111-1111-1111-111111111111');
  });
});
