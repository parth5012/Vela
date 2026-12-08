import React from 'react';
import renderer, { act, type ReactTestInstance } from 'react-test-renderer';
import CloudProvidersScreen from '../app/settings/cloud-providers';
import ConnectionScreen from '../app/settings/connection';
import { useConfigStore } from '../store/useConfigStore';

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({
    push: mockPush,
    back: jest.fn(),
  }),
}));

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));

jest.mock('../utils/providers/models', () => ({
  fetchProviderModels: jest.fn(async () => ['model-1', 'model-2', 'openrouter/free-model:free']),
  fetchCustomEndpointModels: jest.fn(async () => ({ models: ['custom-1', 'custom-free:free'] })),
  testProviderConnection: jest.fn(async () => ({ ok: true, message: 'Connected' })),
  getCuratedModels: jest.fn(() => ['model-1']),
  trimBearerToken: jest.fn((k: string) => (k ? k.replace(/^bearer\s+/i, '').trim() : '')),
  isFreeModelId: jest.fn((id: string) => Boolean(id && (id.includes(':free') || id.includes('/free')))),
  OPENROUTER_FREE_MODEL: 'gpt-oss-120b:free',
  OPENROUTER_BASE_URL: 'https://openrouter.ai/api/v1',
}));

jest.mock('../db/client', () => ({
  db: null,
  expoDb: null,
  initializeDatabase: jest.fn(async () => {}),
  default: null,
}));

/**
 * Flush async effects until `condition` holds, bounded so a genuinely
 * broken render fails instead of hanging a worker. Every store/local
 * setState lands inside act() — a single `await Promise.resolve()`
 * raced under full-suite worker contention (BUG-client-001).
 */
async function flushUntil(
  condition: () => boolean,
  { timeoutMs = 3000, intervalMs = 10 }: { timeoutMs?: number; intervalMs?: number } = {}
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  let ok = condition();
  while (!ok && Date.now() < deadline) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    });
    ok = condition();
  }
  return ok;
}

function joinedText(root: any): string {
  return root
    .findAllByType('Text')
    .map((t: ReactTestInstance) => t.props.children)
    .flat(Infinity)
    .join(' ');
}

describe('Cloud Providers and Connection Settings Screens', () => {
  beforeEach(() => {
    mockPush.mockClear();
    // clearConfig() notifies every subscribed screen; wrap it so a
    // leftover instance can never re-render outside act().
    act(() => {
      useConfigStore.getState().clearConfig();
    });
  });

  it('renders CloudProvidersScreen with all 6 provider cards', async () => {
    let component: any;
    await act(async () => {
      component = renderer.create(<CloudProvidersScreen />);
    });

    const root = component.root;
    expect(await flushUntil(() => joinedText(root).includes('Google Gemini'))).toBe(true);
    const joined = joinedText(root);

    expect(joined).toContain('Google Gemini');
    expect(joined).toContain('OpenAI');
    expect(joined).toContain('Anthropic Claude');
    expect(joined).toContain('OpenRouter');
    expect(joined).toContain('Groq');
    expect(joined).toContain('Liquid AI');
    expect(joined).toContain('Custom (OpenAI-Compatible)');

    act(() => {
      component.unmount();
    });
  });

  it('renders ConnectionScreen with mode selector and switches connection mode', async () => {
    let component: any;
    await act(async () => {
      component = renderer.create(<ConnectionScreen />);
    });

    expect(await flushUntil(() => joinedText(component.root).includes('Server'))).toBe(true);
    expect(useConfigStore.getState().connectionMode).toBe('server');

    act(() => {
      useConfigStore.getState().setConnectionMode('cloud');
    });

    expect(useConfigStore.getState().connectionMode).toBe('cloud');

    act(() => {
      component.unmount();
    });
  });

  it('prompts user to sync local standalone data when switching to server mode', async () => {
    const { Alert } = require('react-native');
    const alertSpy = jest.spyOn(Alert, 'alert');
    const syncManager = require('../utils/syncManager');
    jest.spyOn(syncManager, 'getUnsyncedLocalCount').mockResolvedValueOnce(3);

    useConfigStore.setState({
      connectionMode: 'cloud',
      apiUrl: 'https://api.vela.run',
      apiKey: 'test-key',
    });

    let component: any;
    await act(async () => {
      component = renderer.create(<ConnectionScreen />);
    });
    expect(await flushUntil(() => joinedText(component.root).includes('Server'))).toBe(true);

    const root = component.root;
    // Find Server pill
    const serverPillText = root.find(
      (node: any) => node.type === 'Text' && node.children.includes('🖥️ Server')
    );
    let serverPill = serverPillText;
    while (serverPill && !serverPill.props.onPress) {
      serverPill = serverPill.parent;
    }

    await act(async () => {
      await serverPill.props.onPress();
    });

    expect(alertSpy).toHaveBeenCalledWith(
      'Sync Local Data to Server?',
      expect.stringContaining('3 standalone messages'),
      expect.any(Array)
    );

    act(() => {
      component.unmount();
    });
    alertSpy.mockRestore();
  });

  it('renders quick-chip for OpenRouter and populates model and baseUrl', async () => {
    let component: any;
    await act(async () => {
      component = renderer.create(<CloudProvidersScreen />);
    });

    const root = component.root;
    expect(await flushUntil(() => joinedText(root).includes('OpenRouter'))).toBe(true);
    // Find OpenRouter card header to expand it
    const openrouterHeader = root.find(
      (node: any) => node.type === 'Text' && node.children.includes('OpenRouter')
    );
    let pressable = openrouterHeader;
    while (pressable && !pressable.props.onPress) {
      pressable = pressable.parent;
    }

    await act(async () => {
      await pressable.props.onPress();
    });

    // Check that quick-chip is rendered
    const quickChip = root.find(
      (node: any) => node.props.accessibilityLabel === 'Quick-chip gpt-oss-120b:free'
    );
    expect(quickChip).toBeTruthy();

    await act(async () => {
      await quickChip.props.onPress();
    });

    const inputs = root.findAllByType('TextInput');
    const modelInput = inputs.find((i: any) => i.props.value === 'gpt-oss-120b:free');
    expect(modelInput).toBeTruthy();

    act(() => {
      component.unmount();
    });
  });

  it('renders inference controls (temperature stepper, maxTokens, switches) and updates store', async () => {
    let component: any;
    await act(async () => {
      component = renderer.create(<CloudProvidersScreen />);
    });

    const root = component.root;
    expect(await flushUntil(() => joinedText(root).includes('Inference & Prompt Controls'))).toBe(true);
    const joined = joinedText(root);

    expect(joined).toContain('Inference & Prompt Controls');
    expect(joined).toContain('Context Compression');
    expect(joined).toContain('System Prompt Enabled');
    expect(joined).toContain('Temperature');
    expect(joined).toContain('Max Tokens');

    const contextCompSwitch = root.find(
      (s: any) => s.props.accessibilityLabel === 'Context Compression Switch'
    );
    expect(contextCompSwitch).toBeTruthy();
    act(() => {
      contextCompSwitch.props.onValueChange(false);
    });
    expect(useConfigStore.getState().contextCompression).toBe(false);

    const sysPromptSwitch = root.find(
      (s: any) => s.props.accessibilityLabel === 'System Prompt Enabled Switch'
    );
    expect(sysPromptSwitch).toBeTruthy();
    act(() => {
      sysPromptSwitch.props.onValueChange(false);
    });
    expect(useConfigStore.getState().systemPromptEnabled).toBe(false);

    // Temperature stepper
    const incTempBtn = root.find(
      (node: any) => node.props.accessibilityLabel === 'Increase temperature'
    );
    act(() => {
      incTempBtn.props.onPress();
    });
    expect(useConfigStore.getState().temperature).toBe(0.8);

    // Max tokens stepper
    const decTokensBtn = root.find(
      (node: any) => node.props.accessibilityLabel === 'Decrease max tokens'
    );
    act(() => {
      decTokensBtn.props.onPress();
    });
    expect(useConfigStore.getState().maxTokens).toBe(3840);

    act(() => {
      component.unmount();
    });
  });

  it('expands Liquid AI card to show d1.2 / d1.2-ultra decision controls and updates store', async () => {
    let component: any;
    await act(async () => {
      component = renderer.create(<CloudProvidersScreen />);
    });

    const root = component.root;
    expect(await flushUntil(() => joinedText(root).includes('Liquid AI'))).toBe(true);

    const liquidHeader = root.find(
      (node: any) => node.type === 'Text' && node.props.children === 'Liquid AI'
    );
    let pressable = liquidHeader;
    while (pressable && !pressable.props.onPress) {
      pressable = pressable.parent;
    }

    await act(async () => {
      await pressable.props.onPress();
    });

    expect(await flushUntil(() => joinedText(root).includes('Decision Models'))).toBe(true);
    const joined = joinedText(root);
    expect(joined).toContain('d1.2');
    expect(joined).toContain('d1.2-ultra');

    const ultraChip = root.find(
      (node: any) => node.type === 'Text' && node.props.children === 'd1.2-ultra'
    );
    let chipPressable = ultraChip;
    while (chipPressable && !chipPressable.props.onPress) {
      chipPressable = chipPressable.parent;
    }
    act(() => {
      chipPressable.props.onPress();
    });
    expect(useConfigStore.getState().liquidDecisionModel).toBe('d1.2-ultra');

    // Reject malformed Decisions Base URL on save without overwriting store
    const mockAlert = jest.spyOn(require('react-native').Alert, 'alert').mockImplementation(() => {});
    const urlInput = root.find(
      (node: any) => node.props.placeholder === 'https://api.liquid.ai/decisions'
    );
    const keyInput = root.find((node: any) => node.props.placeholder === 'Enter Liquid AI API Key');
    const saveBtn = root.find(
      (node: any) => node.type === 'Text' && node.props.children === 'Save Key'
    );
    let savePressable = saveBtn;
    while (savePressable && !savePressable.props.onPress) {
      savePressable = savePressable.parent;
    }

    act(() => {
      keyInput.props.onChangeText('liquid_test_key');
      urlInput.props.onChangeText('https://example.com:abc');
      urlInput.props.onBlur();
    });
    expect(useConfigStore.getState().liquidDecisionsBaseUrl).toBe('https://api.liquid.ai/decisions');
    act(() => {
      urlInput.props.onChangeText('https://example.com:abc');
    });
    await act(async () => {
      await savePressable.props.onPress();
    });
    expect(mockAlert).toHaveBeenCalledWith(
      'Invalid Decisions Base URL',
      expect.any(String)
    );
    expect(useConfigStore.getState().liquidDecisionsBaseUrl).toBe('https://api.liquid.ai/decisions');
    mockAlert.mockRestore();

    act(() => {
      component.unmount();
    });
  });
});
