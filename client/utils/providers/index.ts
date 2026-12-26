import '@stardazed/streams-text-encoding';
import type { LanguageModel } from 'ai';
import { ProviderSlug } from '../../store/useConfigStore';
import { classifyCloudError, CloudProviderError } from './errors';
import { getStreamingFetch } from './fetch';
import { counter, record } from '../metrics';
import { METRIC_NAMES } from '../metricsCatalog';
import { nowMs } from '../monotonicClock';
import type { TurnCapture } from '../chatTurnMetrics';

type ExtendedTurnCapture = TurnCapture & {
  markError?: (cls: string) => void;
};

export interface StreamCloudOptions {
  provider: ProviderSlug;
  apiKey: string;
  model: string;
  baseUrl?: string;
  systemPrompt?: string;
  temperature?: number;
  maxTokens?: number;
  messages: Array<{ role: 'user' | 'assistant' | 'system'; content: string }>;
  tools?: Record<string, any>;
  maxSteps?: number;
  onToken: (token: string) => void;
  onDone: () => void;
  onError: (error: Error) => void;
  signal?: AbortSignal;
  turn?: TurnCapture;
}

export async function getLanguageModel(
  provider: ProviderSlug,
  apiKey: string,
  modelName: string,
  baseUrl?: string
): Promise<LanguageModel> {
  const customFetch = getStreamingFetch();

  switch (provider) {
    case 'gemini': {
      const { createGoogleGenerativeAI } = await import('./cloudSdk');
      const google = createGoogleGenerativeAI({
        apiKey,
        fetch: customFetch,
      });
      return google(modelName);
    }
    case 'openai': {
      const { createOpenAI } = await import('./cloudSdk');
      const openai = createOpenAI({
        apiKey,
        fetch: customFetch,
      });
      return openai(modelName);
    }
    case 'anthropic': {
      const { createAnthropic } = await import('./cloudSdk');
      const anthropic = createAnthropic({
        apiKey,
        fetch: customFetch,
      });
      return anthropic(modelName);
    }
    case 'openrouter': {
      const { createOpenRouter } = await import('./cloudSdk');
      const openrouter = createOpenRouter({
        apiKey,
        fetch: customFetch,
      });
      return openrouter(modelName);
    }
    case 'groq': {
      const { createGroq } = await import('./cloudSdk');
      const groq = createGroq({
        apiKey,
        fetch: customFetch,
      });
      return groq(modelName);
    }
    case 'liquid': {
      const { createOpenAICompatible } = await import('./cloudSdk');
      let normalizedBaseUrl = (baseUrl || 'https://api.liquid.ai/v1').trim().replace(/\/+$/, '');
      if (!/^https?:\/\//i.test(normalizedBaseUrl)) {
        normalizedBaseUrl = `https://${normalizedBaseUrl}`;
      }
      const liquid = createOpenAICompatible({
        name: 'liquid',
        apiKey,
        baseURL: normalizedBaseUrl,
        fetch: customFetch,
      });
      return liquid(modelName);
    }
    case 'custom': {
      const { createOpenAICompatible } = await import('./cloudSdk');
      let normalizedBaseUrl = (baseUrl || '').trim().replace(/\/+$/, '');
      if (normalizedBaseUrl && !/^https?:\/\//i.test(normalizedBaseUrl)) {
        normalizedBaseUrl = `https://${normalizedBaseUrl}`;
      }
      const custom = createOpenAICompatible({
        name: 'custom',
        apiKey,
        baseURL: normalizedBaseUrl,
        fetch: customFetch,
      });
      return custom(modelName);
    }
    default:
      throw new CloudProviderError('unknown', `Unsupported cloud provider: ${provider}`, provider);
  }
}

export async function streamCloudResponse(options: StreamCloudOptions): Promise<void> {
  const {
    provider,
    apiKey,
    model,
    baseUrl,
    systemPrompt,
    temperature,
    maxTokens,
    messages,
    onToken,
    onDone,
    onError,
    signal,
    turn,
  } = options;

  if (signal?.aborted) {
    if (!turn) {
      counter(METRIC_NAMES.CLOUD_ABORT_COUNT).inc();
    }
    return;
  }

  if (!apiKey || !apiKey.trim()) {
    const err = new CloudProviderError(
      'auth',
      `API key is missing for ${provider}. Please enter a key in Settings.`,
      provider
    );
    (turn as ExtendedTurnCapture | undefined)?.markError?.(err.kind);
    turn?.setErrorClass(err.kind);
    onError(err);
    return;
  }

  if (provider === 'custom' && (!baseUrl || !baseUrl.trim())) {
    const err = new CloudProviderError(
      'unknown',
      'Base URL is required for custom OpenAI-compatible provider.',
      provider
    );
    (turn as ExtendedTurnCapture | undefined)?.markError?.(err.kind);
    turn?.setErrorClass(err.kind);
    onError(err);
    return;
  }

  const startedAt = nowMs();
  turn?.markRequestStart();
  let firstTokenAt: number | null = null;
  let stepsCount = 0;
  let toolCount = 0;
  let toolDurationMs = 0;

  try {
    const languageModel = await getLanguageModel(provider, apiKey, model, baseUrl);

    if (signal?.aborted) {
      return;
    }

    const { streamText, stepCountIs } = await import('./cloudSdk');

    const streamOptions: any = {
      model: languageModel,
      system: systemPrompt,
      messages: messages as any,
      temperature: typeof temperature === 'number' ? temperature : 0.7,
      maxOutputTokens: typeof maxTokens === 'number' ? maxTokens : undefined,
      abortSignal: signal,
      onStepFinish: () => {
        stepsCount += 1;
      },
      onToolExecutionEnd: (event: { toolExecutionMs?: number }) => {
        const dur =
          typeof event?.toolExecutionMs === 'number' && Number.isFinite(event.toolExecutionMs)
            ? Math.max(0, event.toolExecutionMs)
            : 0;
        toolCount += 1;
        toolDurationMs += dur;
        turn?.markTool(dur);
      },
    };

    if (options.tools && Object.keys(options.tools).length > 0) {
      streamOptions.tools = options.tools;
      streamOptions.stopWhen = stepCountIs(typeof options.maxSteps === 'number' ? options.maxSteps : 5);
    }

    const result = streamText(streamOptions);

    for await (const chunk of result.textStream) {
      if (signal?.aborted) {
        break;
      }
      if (chunk.length > 0) {
        if (firstTokenAt === null) {
          firstTokenAt = nowMs();
          turn?.markFirstToken();
        }
        turn?.addChars(chunk.length);
      }
      onToken(chunk);
    }

    if (signal?.aborted) {
      if (!turn) {
        counter(METRIC_NAMES.CLOUD_ABORT_COUNT).inc();
        record(METRIC_NAMES.CLOUD_TOTAL_MS, Math.max(0, nowMs() - startedAt));
      }
      if (stepsCount > 0) {
        record(METRIC_NAMES.CLOUD_STEPS, stepsCount);
      }
      return;
    }

    let promptTokens: number | null = null;
    let completionTokens: number | null = null;
    const rawResult = result as any;
    if (rawResult?.usage) {
      try {
        const usage = await Promise.resolve(rawResult.usage);
        const rawIn = usage?.inputTokens ?? usage?.promptTokens;
        const rawOut = usage?.outputTokens ?? usage?.completionTokens;
        if (typeof rawIn === 'number' && Number.isFinite(rawIn) && rawIn >= 0) {
          promptTokens = Math.round(rawIn);
        }
        if (typeof rawOut === 'number' && Number.isFinite(rawOut) && rawOut >= 0) {
          completionTokens = Math.round(rawOut);
        }
      } catch {
        /* ignore usage resolution failure on mocked/partial stream results */
      }
    }
    if (stepsCount === 0 && rawResult?.steps) {
      try {
        const steps = await Promise.resolve(rawResult.steps);
        if (Array.isArray(steps) && steps.length > 0) {
          stepsCount = steps.length;
        }
      } catch {
        /* ignore steps resolution failure on mocked/partial stream results */
      }
    }

    turn?.setTokens(promptTokens, completionTokens);
    if (stepsCount > 0) {
      record(METRIC_NAMES.CLOUD_STEPS, stepsCount);
    }

    if (!turn) {
      const finishedAt = nowMs();
      record(METRIC_NAMES.CLOUD_TOTAL_MS, Math.max(0, finishedAt - startedAt));
      if (firstTokenAt !== null) {
        record(METRIC_NAMES.CLOUD_TTFT_MS, Math.max(0, firstTokenAt - startedAt));
      }
      if (promptTokens !== null) {
        record(METRIC_NAMES.CLOUD_TOKENS_IN, promptTokens);
      }
      if (completionTokens !== null) {
        record(METRIC_NAMES.CLOUD_TOKENS_OUT, completionTokens);
      }
      if (firstTokenAt !== null && completionTokens !== null) {
        const genMs = Math.max(0, finishedAt - firstTokenAt);
        if (genMs > 0) {
          record(
            METRIC_NAMES.CLOUD_TOKENS_PER_SEC,
            Number(((completionTokens * 1000) / genMs).toFixed(2))
          );
        }
      }
      if (toolCount > 0) {
        record(METRIC_NAMES.CLOUD_TOOL_COUNT, toolCount);
        record(METRIC_NAMES.CLOUD_TOOL_DURATION_MS, toolDurationMs);
      }
    }

    onDone();
  } catch (error: any) {
    if (signal?.aborted || error?.name === 'AbortError') {
      if (!turn) {
        counter(METRIC_NAMES.CLOUD_ABORT_COUNT).inc();
        record(METRIC_NAMES.CLOUD_TOTAL_MS, Math.max(0, nowMs() - startedAt));
      }
      return;
    }
    const classified = classifyCloudError(error, provider);
    (turn as ExtendedTurnCapture | undefined)?.markError?.(classified.kind);
    turn?.setErrorClass(classified.kind);
    if (!turn) {
      record(METRIC_NAMES.CLOUD_TOTAL_MS, Math.max(0, nowMs() - startedAt));
    }
    onError(classified);
  }
}
