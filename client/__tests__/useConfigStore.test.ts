jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

let mockSecureStore: Record<string, string> = {};

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key) => mockSecureStore[key] || null),
  setItemAsync: jest.fn(async (key, value) => {
    mockSecureStore[key] = value;
  }),
  deleteItemAsync: jest.fn(async (key) => {
    delete mockSecureStore[key];
  }),
}));

import { Platform } from 'react-native';
import { getCloudKeyStorageKey, useConfigStore } from '../store/useConfigStore';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  LITERT_GPU_CRASH_FLAG_KEY,
  LITERT_GPU_INIT_SESSION_KEY,
  isGpuCrashFlagSet,
} from '../utils/liteRtCrashFlag';

describe('useConfigStore', () => {
  beforeEach(() => {
    mockSecureStore = {};
    useConfigStore.getState().clearConfig();
  });

  it('should initialize with blank values and allow setting config', () => {
    const state = useConfigStore.getState();
    expect(state.apiUrl).toBe('');
    expect(state.apiKey).toBe('');
    expect(state.isConfigured).toBe(false);

    state.setConfig('https://api.vela.local', 'my-secret-key');

    const updatedState = useConfigStore.getState();
    expect(updatedState.apiUrl).toBe('https://api.vela.local');
    expect(updatedState.apiKey).toBe('my-secret-key');
    expect(updatedState.isConfigured).toBe(true);

    // Test clearConfig
    updatedState.clearConfig();
    const clearedState = useConfigStore.getState();
    expect(clearedState.apiUrl).toBe('');
    expect(clearedState.apiKey).toBe('');
    expect(clearedState.isConfigured).toBe(false);
  });

  it('should initialize with default values for UI customizations and agent parameters', () => {
    const state = useConfigStore.getState();
    expect(state.theme).toBe('berry');
    expect(state.fontSize).toBe('medium');
    expect(state.accentColor).toBe('berry');
    expect(state.systemPrompt).toBe('You are an autonomous research agent.');
    expect(state.temperature).toBe(0.7);
    expect(state.maxTokens).toBe(4096);
    expect(state.contextCompression).toBe(true);
    expect(state.systemPromptEnabled).toBe(true);
    expect(state.modelName).toBe('gemini-1.5-pro');
    expect(state.maxSteps).toBe(15);
    expect(state.maxStepsEnabled).toBe(true);
    expect(state.gpuBackendPreference).toBe('auto');
    expect(state.gpuQuantPreference).toBe('auto');
  });

  it('should initialize, update, and reset persisted toggles (temperature, maxTokens, contextCompression, systemPromptEnabled)', () => {
    const state = useConfigStore.getState();
    expect(state.temperature).toBe(0.7);
    expect(state.maxTokens).toBe(4096);
    expect(state.contextCompression).toBe(true);
    expect(state.systemPromptEnabled).toBe(true);

    state.setTemperature(0.2);
    state.setMaxTokens(8192);
    state.setContextCompression(false);
    state.setSystemPromptEnabled(false);

    let updated = useConfigStore.getState();
    expect(updated.temperature).toBe(0.2);
    expect(updated.maxTokens).toBe(8192);
    expect(updated.contextCompression).toBe(false);
    expect(updated.systemPromptEnabled).toBe(false);

    updated.clearConfig();
    let cleared = useConfigStore.getState();
    expect(cleared.temperature).toBe(0.7);
    expect(cleared.maxTokens).toBe(4096);
    expect(cleared.contextCompression).toBe(true);
    expect(cleared.systemPromptEnabled).toBe(true);
  });

  it('should allow updating maxSteps and maxStepsEnabled via setters', () => {
    const state = useConfigStore.getState();
    state.setMaxSteps(25);
    state.setMaxStepsEnabled(false);

    const updatedState = useConfigStore.getState();
    expect(updatedState.maxSteps).toBe(25);
    expect(updatedState.maxStepsEnabled).toBe(false);

    updatedState.clearConfig();
    const clearedState = useConfigStore.getState();
    expect(clearedState.maxSteps).toBe(15);
    expect(clearedState.maxStepsEnabled).toBe(true);
  });

  it('should allow updating gpuBackendPreference and gpuQuantPreference via setters and reset via clearConfig', () => {
    const state = useConfigStore.getState();
    expect(state.gpuBackendPreference).toBe('auto');
    expect(state.gpuQuantPreference).toBe('auto');

    state.setGpuBackendPreference('vulkan');
    state.setGpuQuantPreference('q4_0');

    let updated = useConfigStore.getState();
    expect(updated.gpuBackendPreference).toBe('vulkan');
    expect(updated.gpuQuantPreference).toBe('q4_0');

    updated.clearConfig();
    let cleared = useConfigStore.getState();
    expect(cleared.gpuBackendPreference).toBe('auto');
    expect(cleared.gpuQuantPreference).toBe('auto');
  });

  it('should allow updating UI customizations and agent parameters via setters', () => {
    const state = useConfigStore.getState();
    
    state.setTheme('aquatic');
    state.setFontSize('large');
    state.setAccentColor('rose');
    state.setSystemPrompt('Hello world');
    state.setTemperature(0.9);
    state.setModelName('gemini-1.5-flash');

    const updatedState = useConfigStore.getState();
    expect(updatedState.theme).toBe('aquatic');
    expect(updatedState.fontSize).toBe('large');
    expect(updatedState.accentColor).toBe('rose');
    expect(updatedState.systemPrompt).toBe('Hello world');
    expect(updatedState.temperature).toBe(0.9);
    expect(updatedState.modelName).toBe('gemini-1.5-flash');
  });

  it('should initialize default values for connection mode and cloud providers', () => {
    const state = useConfigStore.getState();
    expect(state.connectionMode).toBe('server');
    expect(state.activeCloudProvider).toBe('gemini');
    expect(state.cloudProviders.gemini).toBeDefined();
    expect(state.cloudProviders.gemini.model).toBe('gemini-1.5-flash');
    expect(state.cloudProviders.openai.model).toBe('gpt-4o-mini');
  });

  it('should allow updating connection mode and cloud provider settings', async () => {
    const state = useConfigStore.getState();
    state.setConnectionMode('cloud');
    state.setActiveCloudProvider('anthropic');
    state.setCloudProviderConfig('anthropic', { model: 'claude-3-7-sonnet' });
    await state.setCloudApiKey('anthropic', 'sk-ant-test');

    const updatedState = useConfigStore.getState();
    expect(updatedState.connectionMode).toBe('cloud');
    expect(updatedState.activeCloudProvider).toBe('anthropic');
    expect(updatedState.cloudProviders.anthropic.model).toBe('claude-3-7-sonnet');
    expect(updatedState.cloudApiKeys.anthropic).toBe('sk-ant-test');
    expect(mockSecureStore['vela-key-anthropic']).toBe('sk-ant-test');

    await state.deleteCloudApiKey('anthropic');
    expect(useConfigStore.getState().cloudApiKeys.anthropic).toBeUndefined();
    expect(mockSecureStore['vela-key-anthropic']).toBeUndefined();
  });

  it('migrates legacy isLocalMode === true to connectionMode local in v3 migrate', async () => {
    const AsyncStorage = require('@react-native-async-storage/async-storage');
    const { connectionMode, ...legacyState } = useConfigStore.getState();

    await AsyncStorage.setItem(
      'vela-config-storage',
      JSON.stringify({
        state: {
          ...legacyState,
          isLocalMode: true,
        },
        version: 2,
      })
    );

    await useConfigStore.persist.rehydrate();
    expect(useConfigStore.getState().connectionMode).toBe('local');

    await AsyncStorage.removeItem('vela-config-storage');
    useConfigStore.getState().clearConfig();
  });

  it('migrates legacy isLocalMode === false to connectionMode server in v3 migrate', async () => {
    const AsyncStorage = require('@react-native-async-storage/async-storage');
    const { connectionMode, ...legacyState } = useConfigStore.getState();

    await AsyncStorage.setItem(
      'vela-config-storage',
      JSON.stringify({
        state: {
          ...legacyState,
          isLocalMode: false,
        },
        version: 2,
      })
    );

    await useConfigStore.persist.rehydrate();
    expect(useConfigStore.getState().connectionMode).toBe('server');

    await AsyncStorage.removeItem('vela-config-storage');
    useConfigStore.getState().clearConfig();
  });

  it('evaluates isConfigured correctly for each connection mode', async () => {
    const state = useConfigStore.getState();

    // server mode: requires apiUrl and apiKey
    state.setConnectionMode('server');
    expect(useConfigStore.getState().isConfigured).toBe(false);
    state.setConfig('https://example.com', 'server-key');
    expect(useConfigStore.getState().isConfigured).toBe(true);

    // local mode: requires localModelName
    state.setConnectionMode('local');
    expect(useConfigStore.getState().isConfigured).toBe(true);
    state.setLocalModelName('');
    expect(useConfigStore.getState().isConfigured).toBe(false);
    state.setLocalModelName('DeepSeek-R1 1.5B (GGUF)');
    expect(useConfigStore.getState().isConfigured).toBe(true);

    // cloud mode: requires active provider model and apiKey
    state.setConnectionMode('cloud');
    state.setActiveCloudProvider('gemini');
    expect(useConfigStore.getState().isConfigured).toBe(false);
    await state.setCloudApiKey('gemini', 'gemini-key');
    expect(useConfigStore.getState().isConfigured).toBe(true);

    // custom provider: requires baseUrl in addition to model and apiKey
    state.setActiveCloudProvider('custom');
    state.setCloudProviderConfig('custom', { model: 'llama-3' });
    await state.setCloudApiKey('custom', 'custom-key');
    expect(useConfigStore.getState().isConfigured).toBe(false); // missing baseUrl
    state.setCloudProviderConfig('custom', { baseUrl: 'https://custom.llm/v1' });
    expect(useConfigStore.getState().isConfigured).toBe(true);
  });

  it('should initialize default values for local mode config', () => {
    const state = useConfigStore.getState();
    expect(state.localModelName).toBe('DeepSeek-R1 1.5B (GGUF)');
    expect(state.connectionMode).toBe('server');
    expect(state.localModelDownloadProgress).toBeNull();
    expect(state.wifiOnlyDownload).toBe(true);
    expect(state.localContextSize).toBe(2048);
    expect(state.localMaxTokens).toBe(512);
    expect(state.localConfigAutoApplied).toBe(false);
    expect(state.detectedRamBytes).toBeNull();
  });

  it('should allow updating local mode config via setters', () => {
    const state = useConfigStore.getState();
    state.setLocalModelName('Phi-3 Mini');
    state.setConnectionMode('local');
    state.setLocalModelDownloadProgress(50);
    state.setWifiOnlyDownload(false);
    state.setLocalContextSize(1024);
    state.setLocalMaxTokens(256);
    state.setLocalConfigAutoApplied(true);
    state.setDetectedRamBytes(4000000000);

    const updatedState = useConfigStore.getState();
    expect(updatedState.localModelName).toBe('Phi-3 Mini');
    expect(updatedState.connectionMode).toBe('local');
    expect(updatedState.localModelDownloadProgress).toBe(50);
    expect(updatedState.wifiOnlyDownload).toBe(false);
    expect(updatedState.localContextSize).toBe(1024);
    expect(updatedState.localMaxTokens).toBe(256);
    expect(updatedState.localConfigAutoApplied).toBe(true);
    expect(updatedState.detectedRamBytes).toBe(4000000000);
  });

  // #294 — 'Cactus Needle 45M' was hard-migrated to the live Cactus-Compute
  // needle2/needle3 entries (its old HF URL is dead, HTTP 401). A
  // persisted v1 selection of the removed name must fall back to the default,
  // never crash or leave local mode pointing at a model that no longer exists.
  it('resets a persisted stale "Cactus Needle 45M" selection on rehydrate (v1 → v2 migrate)', async () => {
    const AsyncStorage = require('@react-native-async-storage/async-storage');
    await AsyncStorage.setItem(
      'vela-config-storage',
      JSON.stringify({
        state: {
          ...useConfigStore.getState(),
          localModelName: 'Cactus Needle 45M',
          isLocalMode: true,
        },
        version: 1,
      })
    );

    await useConfigStore.persist.rehydrate();

    expect(useConfigStore.getState().localModelName).toBe('DeepSeek-R1 1.5B (GGUF)');
    expect(useConfigStore.getState().connectionMode).toBe('server');

    // Cleanup: drop the seeded payload and restore defaults for later tests.
    await AsyncStorage.removeItem('vela-config-storage');
    useConfigStore.setState({
      localModelName: 'DeepSeek-R1 1.5B (GGUF)',
      connectionMode: 'server',
    });
  });

  it('initializes modelOverrides to {} and clears legacy detectedRamBytes on v9 -> v10 migration while preserving execution params', async () => {
    const AsyncStorage = require('@react-native-async-storage/async-storage');
    useConfigStore.setState({ detectedRamBytes: null });
    await AsyncStorage.setItem(
      'vela-config-storage',
      JSON.stringify({
        state: {
          ...useConfigStore.getState(),
          localModelName: 'Qwen2.5 1.5B (GGUF)',
          localContextSize: 4096,
          localMaxTokens: 1024,
          gpuBackendPreference: 'vulkan',
          detectedRamBytes: 0,
          modelOverrides: undefined,
        },
        version: 9,
      })
    );

    await useConfigStore.persist.rehydrate();

    const migrated = useConfigStore.getState();
    expect(migrated.modelOverrides).toEqual({});
    expect(migrated.detectedRamBytes).toBeNull();
    expect(migrated.localContextSize).toBe(4096);
    expect(migrated.localMaxTokens).toBe(1024);
    expect(migrated.gpuBackendPreference).toBe('vulkan');

    await AsyncStorage.removeItem('vela-config-storage');
    useConfigStore.getState().clearConfig();
  });

  it('should default tap/type/swipe device permissions to confirm (audit fix regression guard)', () => {
    const perms = useConfigStore.getState().deviceAgentPermissions;
    // These three were downgraded from 'auto' to 'confirm' in the audit fix:
    expect(perms.tap).toBe('confirm');
    expect(perms.type).toBe('confirm');
    expect(perms.swipe).toBe('confirm');
    // Negative contrast: read-only actions stay automatic, destructive stay denied.
    expect(perms.screenshot).toBe('auto');
    expect(perms.passwords_otps).toBe('deny');
  });

  it('should update a single device agent permission without touching others', () => {
    useConfigStore.getState().setDeviceAgentPermission('tap', 'deny');
    const perms = useConfigStore.getState().deviceAgentPermissions;
    expect(perms.tap).toBe('deny');
    expect(perms.type).toBe('confirm'); // untouched
    expect(perms.contacts).toBe('auto'); // contacts initialized with auto
    expect(Object.keys(perms).length).toBe(21); // no categories lost (21 categories including contacts)
  });

  it('should reset deviceAgentPermissions to defaults on clearConfig', () => {
    useConfigStore.getState().setDeviceAgentPermission('contacts', 'deny');
    useConfigStore.getState().setDeviceAgentPermission('tap', 'auto');
    expect(useConfigStore.getState().deviceAgentPermissions.contacts).toBe('deny');
    expect(useConfigStore.getState().deviceAgentPermissions.tap).toBe('auto');

    useConfigStore.getState().clearConfig();
    const perms = useConfigStore.getState().deviceAgentPermissions;
    expect(perms.contacts).toBe('auto');
    expect(perms.tap).toBe('confirm');
    expect(Object.keys(perms).length).toBe(21);
  });

  it('should have default suggestion starters', () => {
    const state = useConfigStore.getState();
    expect(state.suggestionStarters.length).toBe(3);
    expect(state.suggestionStarters[0].label).toBe('👩🏫 Teach Concept');
  });

  it('should update suggestion starters correctly', () => {
    useConfigStore.getState().setSuggestionStarters([
      { label: 'Test Label', text: 'Test text', agent: 'teacher' }
    ]);
    expect(useConfigStore.getState().suggestionStarters.length).toBe(1);
    expect(useConfigStore.getState().suggestionStarters[0].label).toBe('Test Label');
  });

  it('should store apiKey securely in SecureStore and strip it from AsyncStorage', async () => {
    const state = useConfigStore.getState();
    state.setConfig('https://api.vela.local', 'my-secret-key');

    // Allow async persistence storage calls to complete
    await new Promise((resolve) => setTimeout(resolve, 50));

    // Verify SecureStore has the token
    expect(mockSecureStore['vela-api-key']).toBe('my-secret-key');

    // Verify AsyncStorage has the structure but key is stripped
    const AsyncStorage = require('@react-native-async-storage/async-storage');
    const asyncStorageVal = await AsyncStorage.getItem('vela-config-storage');
    expect(asyncStorageVal).not.toBeNull();
    const parsed = JSON.parse(asyncStorageVal);
    expect(parsed.state.apiKey).toBe('');
    expect(parsed.state.apiUrl).toBe('https://api.vela.local');
  });

  it('hydrates persisted toggles correctly on rehydrate', async () => {
    const AsyncStorage = require('@react-native-async-storage/async-storage');
    await AsyncStorage.setItem(
      'vela-config-storage',
      JSON.stringify({
        state: {
          ...useConfigStore.getState(),
          temperature: 0.3,
          maxTokens: 2048,
          contextCompression: false,
          systemPromptEnabled: false,
        },
        version: 5,
      })
    );

    await useConfigStore.persist.rehydrate();

    const hydrated = useConfigStore.getState();
    expect(hydrated.temperature).toBe(0.3);
    expect(hydrated.maxTokens).toBe(2048);
    expect(hydrated.contextCompression).toBe(false);
    expect(hydrated.systemPromptEnabled).toBe(false);

    await AsyncStorage.removeItem('vela-config-storage');
    useConfigStore.getState().clearConfig();
  });

  it('migrates a removed `.task` Qwen2.5 selection to its GGUF twin (v7)', async () => {
    const AsyncStorage = require('@react-native-async-storage/async-storage');
    await AsyncStorage.setItem(
      'vela-config-storage',
      JSON.stringify({
        state: { ...useConfigStore.getState(), localModelName: 'Qwen2.5 1.5B' },
        version: 6,
      })
    );

    await useConfigStore.persist.rehydrate();
    expect(useConfigStore.getState().localModelName).toBe('Qwen2.5 1.5B (GGUF)');

    await AsyncStorage.removeItem('vela-config-storage');
    useConfigStore.getState().clearConfig();
  });

  it('migrates a removed `.task` DeepSeek-R1 selection to its GGUF twin (v7)', async () => {
    const AsyncStorage = require('@react-native-async-storage/async-storage');
    await AsyncStorage.setItem(
      'vela-config-storage',
      JSON.stringify({
        state: {
          ...useConfigStore.getState(),
          localModelName: 'DeepSeek-R1 1.5B',
          temperature: 0.2,
        },
        version: 6,
      })
    );

    await useConfigStore.persist.rehydrate();
    expect(useConfigStore.getState().localModelName).toBe('DeepSeek-R1 1.5B (GGUF)');
    expect(useConfigStore.getState().temperature).toBe(0.2);

    await AsyncStorage.removeItem('vela-config-storage');
    useConfigStore.getState().clearConfig();
  });

  it('leaves same-name model selections untouched in v7', async () => {
    const AsyncStorage = require('@react-native-async-storage/async-storage');
    await AsyncStorage.setItem(
      'vela-config-storage',
      JSON.stringify({
        state: { ...useConfigStore.getState(), localModelName: 'Qwen2.5 0.5B' },
        version: 6,
      })
    );

    await useConfigStore.persist.rehydrate();
    expect(useConfigStore.getState().localModelName).toBe('Qwen2.5 0.5B');

    await AsyncStorage.removeItem('vela-config-storage');
    useConfigStore.getState().clearConfig();
  });

  it('clears the LiteRT crash keys on clearConfig', async () => {
    await AsyncStorage.setItem(
      LITERT_GPU_CRASH_FLAG_KEY,
      JSON.stringify({ backend: 'opencl', modelName: 'm', timestamp: 1, consumed: false })
    );
    await AsyncStorage.setItem(
      LITERT_GPU_INIT_SESSION_KEY,
      JSON.stringify({ backend: 'opencl', modelName: 'm', timestamp: 1 })
    );

    useConfigStore.getState().clearConfig();

    expect(await isGpuCrashFlagSet()).toBe(false);
    expect(await AsyncStorage.getItem(LITERT_GPU_INIT_SESSION_KEY)).toBeNull();
  });

  describe('floatingOverlay configuration (#596, #599)', () => {
    it('initializes with default overlay config and resets on clearConfig', () => {
      const state = useConfigStore.getState();
      expect(state.floatingOverlay).toEqual({
        enabled: false,
        dockSide: 'right',
        dockY: 200,
        enableVoice: true,
        enableImages: true,
      });

      state.setFloatingOverlayEnabled(true);
      state.setFloatingOverlayPosition('left', 350);
      state.setFloatingOverlay({ enableVoice: false });

      expect(useConfigStore.getState().floatingOverlay).toEqual({
        enabled: true,
        dockSide: 'left',
        dockY: 350,
        enableVoice: false,
        enableImages: true,
      });

      useConfigStore.getState().clearConfig();
      expect(useConfigStore.getState().floatingOverlay.enabled).toBe(false);
      expect(useConfigStore.getState().floatingOverlay.dockSide).toBe('right');
    });
  });

  describe('v11 onboarding hydration reconciliation (persist.rehydrate)', () => {
    it('reconciles configured and unconfigured v10 snapshots across native SecureStore and web', async () => {
      const originalPlatform = Platform.OS;

      try {
        // Native configured v10 snapshot (apiKey resides in SecureStore)
        Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
        mockSecureStore['vela-api-key'] = 'restored-native-key';
        await AsyncStorage.setItem(
          'vela-config-storage',
          JSON.stringify({
            state: {
              ...useConfigStore.getState(),
              hasCompletedOnboarding: undefined,
              connectionMode: 'server',
              apiUrl: 'https://native.vela.local',
              apiKey: '',
              isConfigured: false,
            },
            version: 10,
          })
        );
        await useConfigStore.persist.rehydrate();
        await new Promise((r) => setTimeout(r, 20));
        expect(useConfigStore.getState().isConfigured).toBe(true);
        expect(useConfigStore.getState().hasCompletedOnboarding).toBe(true);
        expect(useConfigStore.getState()._v11ReconcileOnboarding).toBeUndefined();

        // Native unconfigured snapshot
        mockSecureStore = {};
        useConfigStore.getState().clearConfig();
        await AsyncStorage.setItem(
          'vela-config-storage',
          JSON.stringify({
            state: {
              ...useConfigStore.getState(),
              hasCompletedOnboarding: undefined,
              connectionMode: 'server',
              apiUrl: '',
              apiKey: '',
              isConfigured: false,
            },
            version: 10,
          })
        );
        await useConfigStore.persist.rehydrate();
        await new Promise((r) => setTimeout(r, 20));
        expect(useConfigStore.getState().isConfigured).toBe(false);
        expect(useConfigStore.getState().hasCompletedOnboarding).toBe(false);
        expect(useConfigStore.getState()._v11ReconcileOnboarding).toBeUndefined();

        // Web configured and unconfigured snapshots
        Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
        await AsyncStorage.setItem(
          'vela-config-storage',
          JSON.stringify({
            state: {
              ...useConfigStore.getState(),
              hasCompletedOnboarding: undefined,
              _v11ReconcileOnboarding: true,
              connectionMode: 'server',
              apiUrl: 'https://web.vela.local',
              apiKey: 'web-key',
              isConfigured: false,
            },
            version: 11,
          })
        );
        await useConfigStore.persist.rehydrate();
        expect(useConfigStore.getState().isConfigured).toBe(true);
        expect(useConfigStore.getState().hasCompletedOnboarding).toBe(true);
        expect(useConfigStore.getState()._v11ReconcileOnboarding).toBeUndefined();

        useConfigStore.getState().clearConfig();
        await AsyncStorage.setItem(
          'vela-config-storage',
          JSON.stringify({
            state: {
              ...useConfigStore.getState(),
              hasCompletedOnboarding: undefined,
              _v11ReconcileOnboarding: true,
              connectionMode: 'server',
              apiUrl: '',
              apiKey: '',
              isConfigured: false,
            },
            version: 11,
          })
        );
        await useConfigStore.persist.rehydrate();
        expect(useConfigStore.getState().isConfigured).toBe(false);
        expect(useConfigStore.getState().hasCompletedOnboarding).toBe(false);
        expect(useConfigStore.getState()._v11ReconcileOnboarding).toBeUndefined();

        // Native SecureStore read failure preserves pending _v11ReconcileOnboarding until next successful read
        Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
        const SecureStore = require('expo-secure-store');
        SecureStore.getItemAsync.mockRejectedValueOnce(new Error('Keystore locked'));
        await AsyncStorage.setItem(
          'vela-config-storage',
          JSON.stringify({
            state: {
              ...useConfigStore.getState(),
              hasCompletedOnboarding: undefined,
              connectionMode: 'server',
              apiUrl: 'https://native.vela.local',
              apiKey: '',
              isConfigured: false,
            },
            version: 10,
          })
        );
        await useConfigStore.persist.rehydrate();
        await new Promise((r) => setTimeout(r, 20));
        expect(useConfigStore.getState().isConfigured).toBe(false);
        expect(useConfigStore.getState().hasCompletedOnboarding).toBe(false);
        expect(useConfigStore.getState()._v11ReconcileOnboarding).toBe(true);

        const snapshotAfterFailure = await AsyncStorage.getItem('vela-config-storage');
        expect(snapshotAfterFailure).toBeTruthy();
        const parsedAfterFailure = JSON.parse(snapshotAfterFailure!);
        expect(parsedAfterFailure.version).toBe(13);
        expect(parsedAfterFailure.state._v11ReconcileOnboarding).toBe(true);

        // Simulate a cold app restart: clear in-memory state while keeping the persisted v11 snapshot
        useConfigStore.setState({
          apiUrl: '',
          apiKey: '',
          isConfigured: false,
          hasCompletedOnboarding: false,
          _v11ReconcileOnboarding: undefined,
        } as any);
        await new Promise((r) => setTimeout(r, 10));
        await AsyncStorage.setItem('vela-config-storage', snapshotAfterFailure!);

        mockSecureStore['vela-api-key'] = 'recovered-after-unlock';
        await useConfigStore.persist.rehydrate();
        await new Promise((r) => setTimeout(r, 20));
        expect(useConfigStore.getState().isConfigured).toBe(true);
        expect(useConfigStore.getState().hasCompletedOnboarding).toBe(true);
        expect(useConfigStore.getState()._v11ReconcileOnboarding).toBeUndefined();

        const snapshotAfterRecover = await AsyncStorage.getItem('vela-config-storage');
        expect(snapshotAfterRecover).toBeTruthy();
        const parsedAfterRecover = JSON.parse(snapshotAfterRecover!);
        expect(parsedAfterRecover.state._v11ReconcileOnboarding).toBeUndefined();
      } finally {
        await AsyncStorage.removeItem('vela-config-storage');
        mockSecureStore = {};
        useConfigStore.getState().clearConfig();
        Object.defineProperty(Platform, 'OS', { value: originalPlatform, configurable: true });
      }
    });

    it('clears pending _v11ReconcileOnboarding when user saves or resets a replacement connection', async () => {
      const originalPlatform = Platform.OS;
      try {
        Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
        const SecureStore = require('expo-secure-store');
        SecureStore.getItemAsync.mockRejectedValueOnce(new Error('Keystore locked'));
        await AsyncStorage.setItem(
          'vela-config-storage',
          JSON.stringify({
            state: {
              ...useConfigStore.getState(),
              hasCompletedOnboarding: undefined,
              connectionMode: 'server',
              apiUrl: 'https://old.vela.local',
              apiKey: '',
              isConfigured: false,
            },
            version: 10,
          })
        );
        await useConfigStore.persist.rehydrate();
        await new Promise((r) => setTimeout(r, 20));
        expect(useConfigStore.getState()._v11ReconcileOnboarding).toBe(true);
        expect(useConfigStore.getState().hasCompletedOnboarding).toBe(false);

        // User configures a brand-new server before finishing Stage 3/Finish
        await useConfigStore.getState().saveServerConfig('https://replacement.vela.local', 'new-key');
        useConfigStore.getState().setConnectionMode('server');
        expect(useConfigStore.getState()._v11ReconcileOnboarding).toBeUndefined();
        await new Promise((r) => setTimeout(r, 10));

        // Simulate app restart during Stage 3 -> must NOT auto-complete onboarding
        await useConfigStore.persist.rehydrate();
        await new Promise((r) => setTimeout(r, 20));
        expect(useConfigStore.getState().isConfigured).toBe(true);
        expect(useConfigStore.getState().hasCompletedOnboarding).toBe(false);
        expect(useConfigStore.getState()._v11ReconcileOnboarding).toBeUndefined();
      } finally {
        await AsyncStorage.removeItem('vela-config-storage');
        mockSecureStore = {};
        useConfigStore.getState().clearConfig();
        Object.defineProperty(Platform, 'OS', { value: originalPlatform, configurable: true });
      }
    });

    it('serializes overlapping setCloudApiKey writes for the same provider so stale saves cannot overwrite newer keys', async () => {
      const originalPlatform = Platform.OS;
      const SecureStore = require('expo-secure-store');
      const origSetImpl = SecureStore.setItemAsync.getMockImplementation();
      try {
        Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
        let resolveFirstSave!: () => void;
        SecureStore.setItemAsync.mockImplementationOnce(
          (key: string, val: string) =>
            new Promise<void>((resolve) => {
              resolveFirstSave = () => {
                mockSecureStore[key] = val;
                resolve();
              };
            })
        );

        const firstSave = useConfigStore.getState().setCloudApiKey('gemini', 'stale-key-1');
        await Promise.resolve();
        const secondSave = useConfigStore.getState().setCloudApiKey('gemini', 'fresh-key-2');

        // Newer write stays queued behind first SecureStore write without racing
        const storageKey = getCloudKeyStorageKey('gemini');
        expect(mockSecureStore[storageKey]).toBeUndefined();

        resolveFirstSave();
        await Promise.all([firstSave, secondSave]);

        expect(mockSecureStore[storageKey]).toBe('fresh-key-2');
        expect(useConfigStore.getState().cloudApiKeys.gemini).toBe('fresh-key-2');
      } finally {
        if (origSetImpl) {
          SecureStore.setItemAsync.mockImplementation(origSetImpl);
        }
        mockSecureStore = {};
        useConfigStore.getState().clearConfig();
        Object.defineProperty(Platform, 'OS', { value: originalPlatform, configurable: true });
      }
    });

    it('migrates retired HTTP-401 Liquid LFM localModelName entries via persist.rehydrate() and populates localDecisionModelName', async () => {
      await AsyncStorage.setItem(
        'vela-config-storage',
        JSON.stringify({
          state: {
            localModelName: 'Liquid LFM 1.7B (GGUF)',
          },
          version: 11,
        })
      );
      await useConfigStore.persist.rehydrate();
      expect(useConfigStore.getState().localModelName).toBe('DeepSeek-R1 1.5B (GGUF)');
      expect(useConfigStore.getState().localDecisionModelName).toBe('Liquid d1-omni 600M (GGUF)');

      const migrate = (useConfigStore as any).persist.getOptions().migrate;
      const migratedD1 = migrate({ localModelName: 'Liquid LFM-D1 (GGUF)' }, 11);
      expect(migratedD1.localModelName).toBe('DeepSeek-R1 1.5B (GGUF)');
    });

    it('migrates v12 -> v13 with default performance UI preferences (chip off, HUD off, basic detail)', async () => {
      await AsyncStorage.setItem(
        'vela-config-storage',
        JSON.stringify({
          state: {
            connectionMode: 'server',
            apiUrl: 'https://api.vela.local',
            apiKey: 'secret',
            showMessagePerfChip: undefined,
            perfHudMode: 'invalid-mode',
            perfDetailLevel: 'invalid-level',
          },
          version: 12,
        })
      );
      await useConfigStore.persist.rehydrate();
      const state = useConfigStore.getState();
      expect(state.showMessagePerfChip).toBe(false);
      expect(state.perfHudMode).toBe('off');
      expect(state.perfDetailLevel).toBe('basic');

      state.setShowMessagePerfChip(true);
      state.setPerfHudMode('compact');
      state.setPerfDetailLevel('detailed');
      expect(useConfigStore.getState().showMessagePerfChip).toBe(true);
      expect(useConfigStore.getState().perfHudMode).toBe('compact');
      expect(useConfigStore.getState().perfDetailLevel).toBe('detailed');

      state.clearConfig();
      expect(useConfigStore.getState().showMessagePerfChip).toBe(false);
      expect(useConfigStore.getState().perfHudMode).toBe('off');
      expect(useConfigStore.getState().perfDetailLevel).toBe('basic');
    });
  });
});
