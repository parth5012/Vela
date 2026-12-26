import { useConfigStore, DEFAULT_CLOUD_PROVIDERS } from '../store/useConfigStore';
import type { ConnectionMode } from '../types/connection';
import {
  streamLocalLlmResponse,
  initializeLocalModel,
  isLocalModelLoaded,
  isUsingMockFallback,
  getLocalLlmFallbackReason,
} from './localLlm';
import { streamCloudResponse } from './providers';
import { counter, record } from './metrics';
import { nowMs } from './monotonicClock';
import { METRIC_NAMES } from './metricsCatalog';

export interface TaskRunInput {
  id: string;
  title: string;
  task_prompt: string;
  linked_agent?: string | null;
  connection_mode?: 'server' | 'local' | 'cloud' | null;
}

export function resolveTaskMode(
  task?: { connection_mode?: 'server' | 'local' | 'cloud' | null } | null,
  taskMode?: string | null
): ConnectionMode {
  const mode = taskMode ?? task?.connection_mode;
  if (mode === 'server' || mode === 'local' || mode === 'cloud') {
    return mode;
  }
  const configMode = useConfigStore.getState().connectionMode;
  if (configMode === 'server' || configMode === 'local' || configMode === 'cloud') {
    return configMode;
  }
  return 'server';
}

export async function runTask(
  task: TaskRunInput,
  taskMode?: string | null
): Promise<string> {
  const startedAt = nowMs();
  counter(METRIC_NAMES.TASK_RUN_COUNT).inc();
  try {
    return await executeTask(task, taskMode);
  } finally {
    record(METRIC_NAMES.TASK_RUN_DURATION_MS, Math.max(0, nowMs() - startedAt));
  }
}

async function executeServerTask(task: TaskRunInput): Promise<string> {
  const { apiUrl, apiKey } = useConfigStore.getState();
  if (!apiUrl || !apiKey) {
    throw new Error('Mode "server" not configured: no apiUrl or apiKey');
  }

  let response: Response;
  try {
    response = await fetch(`${apiUrl}/api/tasks/run`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        task_id: task.id,
        title: task.title,
        prompt: task.task_prompt,
        agent: task.linked_agent || 'personal assistant',
      }),
    });
  } catch (err) {
    counter(METRIC_NAMES.NET_TASKS_ERRORS).inc();
    throw err;
  }

  if (!response.ok) {
    counter(METRIC_NAMES.NET_TASKS_ERRORS).inc();
    throw new Error(`HTTP Error: ${response.status}`);
  }

  const data = (await response.json()) as { status?: string; output?: string };
  if (data.status === 'success') {
    return data.output ?? '';
  }
  throw new Error(data.output || 'Unknown backend error');
}

async function executeLocalTask(task: TaskRunInput): Promise<string> {
  const { localModelName } = useConfigStore.getState();
  if (!localModelName) {
    throw new Error('Mode "local" not configured: no local model configured');
  }

  const rejectMockFallback = () => {
    if (isUsingMockFallback()) {
      throw new Error(
        `Mode "local" unavailable: ${getLocalLlmFallbackReason() || 'local model is using mock fallback'}`
      );
    }
  };

  rejectMockFallback();

  if (!isLocalModelLoaded) {
    try {
      await initializeLocalModel(true);
    } catch (initErr: unknown) {
      const msg = initErr instanceof Error ? initErr.message : '';
      throw new Error(`Mode "local" not configured: ${msg || 'failed to initialize local model'}`);
    }
  }

  rejectMockFallback();

  const generator = streamLocalLlmResponse(task.task_prompt);
  let output = '';
  for await (const chunk of generator) {
    output += chunk;
  }

  rejectMockFallback();
  return output;
}

function assertCustomCloudConfig(
  provider: string,
  providerConfig: { baseUrl?: string; model?: string } | undefined
): void {
  if (provider !== 'custom') return;
  if (!providerConfig?.baseUrl?.trim()) {
    throw new Error('Mode "cloud" not configured: custom provider requires baseUrl');
  }
  if (!providerConfig?.model?.trim()) {
    throw new Error('Mode "cloud" not configured: custom provider requires a model');
  }
}

function resolveCloudExecutionParams() {
  const config = useConfigStore.getState();
  const provider = config.activeCloudProvider || 'gemini';
  const providerConfig = config.cloudProviders?.[provider];
  const rawKey = config.cloudApiKeys?.[provider];

  if (!rawKey || !rawKey.trim()) {
    throw new Error('Mode "cloud" not configured: no cloud provider key');
  }
  assertCustomCloudConfig(provider, providerConfig);

  const configuredModel = providerConfig?.model?.trim();
  const defaultModel = DEFAULT_CLOUD_PROVIDERS[provider]?.model;

  return {
    provider,
    apiKey: rawKey.trim(),
    model: configuredModel || defaultModel || 'gemini-1.5-flash',
    baseUrl: providerConfig?.baseUrl,
    temperature: typeof config.temperature === 'number' ? config.temperature : 0.7,
  };
}

async function executeCloudTask(task: TaskRunInput): Promise<string> {
  const cloudParams = resolveCloudExecutionParams();
  let output = '';

  try {
    await new Promise<void>((resolve, reject) => {
      streamCloudResponse({
        ...cloudParams,
        messages: [{ role: 'user', content: task.task_prompt }],
        onToken: (token) => {
          output += token;
        },
        onDone: () => {
          resolve();
        },
        onError: (err) => {
          reject(err);
        },
      }).catch(reject);
    });
  } catch (err) {
    if (!(err instanceof SyntaxError)) {
      counter(METRIC_NAMES.NET_TASKS_ERRORS).inc();
    }
    throw err;
  }

  return output;
}

async function executeTask(
  task: TaskRunInput,
  taskMode?: string | null
): Promise<string> {
  const mode = resolveTaskMode(task, taskMode);
  if (mode === 'server') {
    return executeServerTask(task);
  }
  if (mode === 'local') {
    return executeLocalTask(task);
  }
  if (mode === 'cloud') {
    return executeCloudTask(task);
  }
  throw new Error(`Unsupported mode: ${mode}`);
}
