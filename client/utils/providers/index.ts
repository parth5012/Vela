import '@stardazed/streams-text-encoding';
import type { LanguageModel } from 'ai';
import { ProviderSlug } from '../../store/useConfigStore';
import { classifyCloudError, CloudProviderError } from './errors';
import { getStreamingFetch } from './fetch';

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
  } = options;

  if (signal?.aborted) {
    return;
  }

  if (!apiKey || !apiKey.trim()) {
    const err = new CloudProviderError(
      'auth',
      `API key is missing for ${provider}. Please enter a key in Settings.`,
      provider
    );
    onError(err);
    return;
  }

  if (provider === 'custom' && (!baseUrl || !baseUrl.trim())) {
    const err = new CloudProviderError(
      'unknown',
      'Base URL is required for custom OpenAI-compatible provider.',
      provider
    );
    onError(err);
    return;
  }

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
      onToken(chunk);
    }

    if (!signal?.aborted) {
      onDone();
    }
  } catch (error: any) {
    if (signal?.aborted || error?.name === 'AbortError') {
      return;
    }
    const classified = classifyCloudError(error, provider);
    onError(classified);
  }
}
