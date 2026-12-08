import {
  LIQUID_DECISIONS_BASE_URL,
  LIQUID_DECISION_MODELS,
  LiquidDecisionLimitError,
  estimateDecisionInput,
  fetchLiquidDecisionModels,
  isLiquidDecisionModel,
  resolveLiquidDecisionsBaseUrl,
  runCloudLiquidDecision,
  testLiquidDecisionConnection,
  validateAndPrepareDecisionRequest,
} from '../utils/providers/liquidDecisions';
import { getLiquidDecisionModels, testProviderConnection } from '../utils/providers/models';
import { CloudProviderError } from '../utils/providers/errors';
import { useConfigStore } from '../store/useConfigStore';

describe('Liquid Cloud Decision Provider (LQ-06)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('registers d1.2 and d1.2-ultra and defaults config store cleanly', () => {
    expect(LIQUID_DECISION_MODELS).toEqual(['d1.2', 'd1.2-ultra']);
    expect(getLiquidDecisionModels()).toEqual(['d1.2', 'd1.2-ultra']);
    expect(isLiquidDecisionModel('d1.2')).toBe(true);
    expect(isLiquidDecisionModel('d1.2-ultra')).toBe(true);
    expect(isLiquidDecisionModel('lfm-d1')).toBe(false);

    const state = useConfigStore.getState();
    expect(state.liquidDecisionModel).toBe('d1.2');
    expect(state.liquidDecisionsBaseUrl).toBe(LIQUID_DECISIONS_BASE_URL);
  });

  it('derives /decisions base URL without colliding with /v1 chat URL', () => {
    expect(resolveLiquidDecisionsBaseUrl()).toBe('https://api.liquid.ai/decisions');
    expect(resolveLiquidDecisionsBaseUrl('https://api.liquid.ai/v1')).toBe(
      'https://api.liquid.ai/decisions'
    );
    expect(resolveLiquidDecisionsBaseUrl('https://api.liquid.ai/openai/v1/')).toBe(
      'https://api.liquid.ai/decisions'
    );
    expect(resolveLiquidDecisionsBaseUrl('https://proxy.example.com/decisions')).toBe(
      'https://proxy.example.com/decisions'
    );
  });

  it('enforces hard limits and rejects remote image/audio URLs before fetch', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch');

    await expect(
      runCloudLiquidDecision({
        apiKey: 'liquid_test',
        request: {
          model: 'd1.2',
          images: ['https://example.com/pic.png'],
          questions: { q: { type: 'noul' } },
        },
      })
    ).rejects.toThrow(LiquidDecisionLimitError);

    await expect(
      runCloudLiquidDecision({
        apiKey: 'liquid_test',
        request: {
          model: 'd1.2',
          images: Array(9).fill('data:image/png;base64,AAAA'),
          questions: { q: { type: 'noul' } },
        },
      })
    ).rejects.toThrow(/maximum is 8/i);

    await expect(
      runCloudLiquidDecision({
        apiKey: 'liquid_test',
        request: {
          model: 'd1.2',
          questions: { q: { type: 'box', instructions: 'find box' } },
        },
      })
    ).rejects.toThrow(/exactly 1 image/i);

    await expect(
      runCloudLiquidDecision({
        apiKey: 'liquid_test',
        request: {
          model: 'd1.2',
          audio: ['data:audio/wav;base64,AAAA'],
          questions: { q: { type: 'noul' } },
        },
        audioSpecs: [{ durationSeconds: 301 }],
      })
    ).rejects.toThrow(/300s limit/i);

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('estimates tokens, cost, and large-input warnings accurately', () => {
    const est = estimateDecisionInput({
      request: {
        model: 'd1.2-ultra',
        state: 'Short invoice',
        images: Array(4).fill('data:image/png;base64,AAAA'),
        questions: { q: { type: 'noul' } },
      },
      imageSpecs: Array(4).fill({ width: 1024, height: 1024 }),
    });

    expect(est.estimatedImageTokens).toBe(6144);
    expect(est.isLargeInput).toBe(true);
    expect(est.estimatedCostUsd).toBeGreaterThan(0);
    expect(est.warnings.some((w) => w.includes('Multiple images'))).toBe(true);

    // State image_url parts count as image tokens rather than text tokens
    const stateImgEst = estimateDecisionInput({
      request: {
        model: 'd1.2',
        state: [
          { type: 'text', text: 'Classify image' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,' + 'A'.repeat(4000) } },
        ],
        questions: { q: { type: 'noul' } },
      },
      imageSpecs: [{ width: 1024, height: 1024 }],
    });
    expect(stateImgEst.estimatedImageTokens).toBe(1536);
    expect(stateImgEst.estimatedTextTokens).toBeLessThan(100);
  });

  it('rejects malformed base64 payloads before fetch', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch');
    await expect(
      runCloudLiquidDecision({
        apiKey: 'liquid_test',
        request: {
          model: 'd1.2',
          images: ['data:image/png;base64,!!!'],
          questions: { q: { type: 'noul' } },
        },
      })
    ).rejects.toThrow(/Malformed base64/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('posts /v1/systemone and classifies 413/422 errors without leaking API key', async () => {
    const mockFetch = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          model: 'd1.2',
          answers: {
            ok: { type: 'noul', noul: 0.92 },
            cat: { type: 'choice', choice: 'billing', probabilities: { billing: 0.92, other: 0.08 }, confidence: 0.92 },
          },
          usage: { input_tokens: 120, output_tokens: 0, cost: 0.0000024 },
        }),
      } as any)
      .mockResolvedValueOnce({
        ok: false,
        status: 422,
        json: async () => ({
          error: {
            message: 'Unsupported question type for model',
            type: 'invalid_request_error',
            param: 'questions',
          },
        }),
      } as any);

    const res = await runCloudLiquidDecision({
      apiKey: 'Bearer liquid_secret123456',
      baseUrl: 'https://api.liquid.ai/v1',
      request: {
        model: 'd1.2',
        state: 'Invoice #42',
        questions: {
          ok: { type: 'noul', instructions: 'Is invoice?' },
          cat: { type: 'choice', criteria: { billing: 'yes', other: 'no' } },
        },
      },
    });

    expect(mockFetch).toHaveBeenCalledWith(
      'https://api.liquid.ai/decisions/v1/systemone',
      expect.objectContaining({
        method: 'POST',
        headers: {
          Authorization: 'Bearer liquid_secret123456',
          'Content-Type': 'application/json',
        },
      })
    );
    expect(res.usage.output_tokens).toBe(0);
    expect(res.answers.ok.type).toBe('noul');

    let caught: unknown;
    try {
      await runCloudLiquidDecision({
        apiKey: 'liquid_secret123456',
        request: { model: 'd1.2', state: 'x', questions: { q: { type: 'noul' } } },
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(CloudProviderError);
    expect((caught as CloudProviderError).kind).toBe('validation');
    expect((caught as CloudProviderError).message).toContain('param: questions');
    expect((caught as CloudProviderError).message).not.toContain('liquid_secret123456');
  });

  it('tests decision models via GET /decisions/v1/models and falls back cleanly', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        models: [
          { name: 'd1.2', input_modalities: ['text', 'image', 'audio'] },
          { name: 'd1.2-ultra', input_modalities: ['text', 'image', 'audio'] },
        ],
      }),
    } as any);

    const testRes = await testProviderConnection('liquid', 'liquid_key', 'd1.2', 'https://api.liquid.ai/v1');
    expect(testRes.ok).toBe(true);
    expect(testRes.message).toContain('d1.2');

    jest.spyOn(global, 'fetch').mockResolvedValueOnce({
      ok: false,
      status: 500,
    } as any);
    const models = await fetchLiquidDecisionModels('liquid_key');
    expect(models.map((m) => m.name)).toEqual(['d1.2', 'd1.2-ultra']);

    const missingKey = await testLiquidDecisionConnection('', 'd1.2');
    expect(missingKey.ok).toBe(false);
  });

  it('rejects malformed custom base URLs without falling back or calling fetch', async () => {
    const mockFetch = jest.spyOn(global, 'fetch');

    expect(() => resolveLiquidDecisionsBaseUrl('https://example.com:abc')).toThrow(CloudProviderError);
    expect(() => resolveLiquidDecisionsBaseUrl('ftp://example.com')).toThrow(CloudProviderError);
    expect(() => resolveLiquidDecisionsBaseUrl('foo bar')).toThrow(CloudProviderError);
    expect(() => resolveLiquidDecisionsBaseUrl('https://user:pass@example.com')).toThrow(CloudProviderError);

    await expect(
      runCloudLiquidDecision({
        apiKey: 'liquid_secret',
        baseUrl: 'https://example.com:abc',
        request: { model: 'd1.2', state: 'hello', questions: { q: { type: 'noul' } } },
      })
    ).rejects.toThrow(CloudProviderError);

    const testRes = await testLiquidDecisionConnection('liquid_secret', 'd1.2', 'https://[');
    expect(testRes.ok).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('fails fast on pre-aborted signals and validates provider answer payloads', async () => {
    const controller = new AbortController();
    controller.abort();
    const mockFetch = jest.spyOn(global, 'fetch');

    await expect(
      runCloudLiquidDecision({
        apiKey: 'liquid_secret',
        signal: controller.signal,
        request: { model: 'd1.2', state: 'hello', questions: { q: { type: 'noul' } } },
      })
    ).rejects.toThrow('Decision request cancelled');
    expect(mockFetch).not.toHaveBeenCalled();

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ model: 'd1.2', answers: { q: null } }),
    } as any);
    await expect(
      runCloudLiquidDecision({
        apiKey: 'liquid_secret',
        request: { model: 'd1.2', state: 'hello', questions: { q: { type: 'noul' } } },
      })
    ).rejects.toThrow('invalid answer for "q"');

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        model: 'd1.2',
        answers: { c: { type: 'choice', probabilities: { a: 1 }, choices: 'bad' } },
      }),
    } as any);
    await expect(
      runCloudLiquidDecision({
        apiKey: 'liquid_secret',
        request: {
          model: 'd1.2',
          state: 'hello',
          questions: { c: { type: 'choice', criteria: { a: '1', b: '2' } } },
        },
      })
    ).rejects.toThrow('Malformed choice selections');

    // Reject unknown future answer type and malformed type-specific required fields
    for (const badAnswers of [
      { x: { type: 'future_type' } },
      { x: { type: 'text' } },
      { x: { type: 'score', score: 2, probabilities: { '2': 1 } } },
      { x: { type: 'box', found: 1, confidence: 1 } },
      { x: { type: 'spans', spans: [], count: 0, at_least: false } },
    ]) {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ model: 'd1.2', answers: badAnswers }),
      } as any);
      await expect(
        runCloudLiquidDecision({
          apiKey: 'liquid_secret',
          request: { model: 'd1.2', state: 'hello', questions: { q: { type: 'noul' } } },
        })
      ).rejects.toThrow(CloudProviderError);
    }

    // Store setter validates and preserves prior valid URL
    useConfigStore.getState().setLiquidDecisionsBaseUrl('https://custom.liquid.local/v1');
    expect(useConfigStore.getState().liquidDecisionsBaseUrl).toBe('https://custom.liquid.local/decisions');
    expect(() => useConfigStore.getState().setLiquidDecisionsBaseUrl('ftp://bad.example.com')).toThrow();
    expect(useConfigStore.getState().liquidDecisionsBaseUrl).toBe('https://custom.liquid.local/decisions');
  });

  it('enforces backend preflight parity for missing instructions, step without range, and box state images', () => {
    expect(() =>
      validateAndPrepareDecisionRequest({
        request: { model: 'd1.2', state: 'x', questions: { t: { type: 'text', instructions: '   ' } } },
      })
    ).toThrow(LiquidDecisionLimitError);

    expect(() =>
      validateAndPrepareDecisionRequest({
        request: {
          model: 'd1.2',
          state: 'x',
          questions: { n: { type: 'number', instructions: 'pick', step: 1 } },
        },
      })
    ).toThrow(LiquidDecisionLimitError);

    expect(() =>
      validateAndPrepareDecisionRequest({
        request: {
          model: 'd1.2',
          state: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }],
          questions: { b: { type: 'box', instructions: 'find box' } },
        },
      })
    ).toThrow(LiquidDecisionLimitError);
  });
});
