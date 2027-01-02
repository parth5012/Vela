import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { mergeRemoteAgents, type Agent } from '../utils/agents';
import { useConfigStore } from '../store/useConfigStore';
import { usePluginStore } from '../store/usePluginStore';
import AgentScreen from '../app/settings/agent';

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
}));

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));

jest.mock('../db/client', () => ({
  db: null,
  expoDb: null,
  initializeDatabase: jest.fn(async () => {}),
  default: null,
}));

jest.mock('../db/pluginRepository', () => ({
  listInstalledPlugins: jest.fn(async () => []),
  upsertInstalledPlugin: jest.fn(async () => {}),
  removeInstalledPlugin: jest.fn(async () => {}),
}));

const mockAgents: Agent[] = [
  {
    id: 'configurable_tester',
    name: 'Configurable Tester',
    description: 'Persona for tool configurator tests.',
    icon: '🧪',
    is_preset: false,
    system_prompt: 'Test prompt.',
    allowed_tools: ['save_user_memory', 'web_search', 'device_app_install'],
    default_tools: ['save_user_memory'],
    selected_tools: ['save_user_memory', 'web_search'],
    disabled_tools: ['run_python_code'],
  },
];

jest.mock('../db/agentRepository', () => ({
  getCachedAgents: () => mockAgents,
  subscribeAgents: () => () => {},
  refreshAgents: jest.fn(async () => mockAgents),
  insertAgent: jest.fn(async () => null),
  updateAgent: jest.fn(async () => null),
  deleteAgent: jest.fn(async () => true),
  duplicateAgent: jest.fn(async () => null),
  installPluginAgents: jest.fn(async () => []),
  overlayRemoteAgents: jest.fn(async () => {}),
  restoreAgentsAfterPluginUninstall: jest.fn(async () => {}),
}));

function pressRow(root: any, id: string) {
  const row = root.findAllByProps({ testID: `agent-row-${id}` })[0];
  act(() => {
    row.props.onPress();
  });
}

function collectText(root: any): string {
  return root
    .findAllByType('Text')
    .map((t: any) => t.props.children)
    .flat(Infinity)
    .join(' ');
}

describe('PLG-09 persona tool configurator contracts', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    useConfigStore.getState().clearConfig();
    useConfigStore.setState({
      connectionMode: 'server',
      apiUrl: 'http://localhost:8000',
      apiKey: 'vela5012',
    });
    usePluginStore.getState().resetForTest();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('preserves local selected_tools across mergeRemoteAgents when remote omits selected_tools', () => {
    const local: Agent[] = [
      {
        id: 'configurable_tester',
        name: 'Configurable Tester',
        icon: '🧪',
        allowed_tools: ['save_user_memory', 'web_search', 'run_python_code'],
        default_tools: ['save_user_memory'],
        selected_tools: ['save_user_memory', 'web_search'],
      },
    ];
    const remote = [
      {
        id: 'configurable_tester',
        name: 'Configurable Tester v1.1',
        allowed_tools: ['save_user_memory', 'web_search', 'run_python_code'],
        default_tools: ['save_user_memory'],
      },
    ];
    const merged = mergeRemoteAgents(local, remote);
    expect(merged[0].name).toBe('Configurable Tester v1.1');
    expect(merged[0].selected_tools).toEqual(['save_user_memory', 'web_search']);
  });

  it('revalidates selected_tools and marks removed tools disabled when remote narrows allowed_tools', () => {
    const local: Agent[] = [
      {
        id: 'configurable_tester',
        name: 'Configurable Tester',
        icon: '🧪',
        allowed_tools: ['save_user_memory', 'web_search', 'run_python_code'],
        selected_tools: ['save_user_memory', 'run_python_code'],
      },
    ];
    const remote = [
      {
        id: 'configurable_tester',
        name: 'Configurable Tester v2',
        allowed_tools: ['save_user_memory', 'web_search'],
        default_tools: ['save_user_memory'],
      },
    ];
    const merged = mergeRemoteAgents(local, remote);
    expect(merged[0].selected_tools).toEqual(['save_user_memory']);
    expect(merged[0].disabled_tools).toEqual(['run_python_code']);
  });

  it('syncs persona tool selection with GET/PUT /api/personas/{id}/tools via usePluginStore', async () => {
    const calls: Array<{ url: string; method: string; body?: string; auth?: string }> = [];
    global.fetch = jest.fn(async (url: any, init: any = {}) => {
      const urlStr = String(url);
      calls.push({
        url: urlStr,
        method: init.method ?? 'GET',
        body: init.body,
        auth: init.headers?.Authorization,
      });
      if ((init.method ?? 'GET') === 'GET') {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              persona_id: 'configurable_tester',
              user_id: 'owner',
              allowed_tools: ['save_user_memory', 'web_search', 'run_python_code'],
              default_tools: ['save_user_memory'],
              selected_tools: ['save_user_memory', 'web_search'],
              disabled_tools: [],
              effective_tools: ['save_user_memory', 'web_search'],
              gated_tools: {
                device_app_install: { reason: 'shizuku_required', label: 'Shizuku' },
              },
            }),
        } as any;
      }
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            persona_id: 'configurable_tester',
            user_id: 'owner',
            allowed_tools: ['save_user_memory', 'web_search', 'run_python_code'],
            default_tools: ['save_user_memory'],
            selected_tools: ['save_user_memory'],
            disabled_tools: [],
            effective_tools: ['save_user_memory'],
            gated_tools: {},
          }),
      } as any;
    });

    const loaded = await usePluginStore.getState().loadPersonaTools('configurable_tester');
    expect(loaded?.selected_tools).toEqual(['save_user_memory', 'web_search']);
    expect(calls[0].method).toBe('GET');
    expect(calls[0].url).toContain('/api/personas/configurable_tester/tools');
    expect(calls[0].auth).toBe('Bearer vela5012');

    const saved = await usePluginStore
      .getState()
      .savePersonaTools('configurable_tester', ['save_user_memory']);
    expect(saved?.selected_tools).toEqual(['save_user_memory']);
    expect(calls[1].method).toBe('PUT');
    expect(calls[1].url).toContain('/api/personas/configurable_tester/tools');
    expect(JSON.parse(calls[1].body || '{}')).toEqual(
      expect.objectContaining({
        selected_tools: ['save_user_memory'],
        has_shizuku: false,
      })
    );
  });

  it('renders allowed, default, disabled, and gated tool states with lock state in AgentScreen', async () => {
    const mockFetch = jest.fn(async (url: any, init: any = {}) => {
      if ((init.method ?? 'GET') === 'GET') {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              persona_id: 'configurable_tester',
              user_id: 'owner',
              allowed_tools: ['save_user_memory', 'web_search', 'device_app_install'],
              default_tools: ['save_user_memory'],
              selected_tools: ['save_user_memory', 'web_search'],
              disabled_tools: ['run_python_code'],
              effective_tools: ['save_user_memory', 'web_search'],
              gated_tools: {
                device_app_install: { reason: 'shizuku_required', label: 'Shizuku' },
              },
            }),
        } as any;
      }
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            persona_id: 'configurable_tester',
            user_id: 'owner',
            allowed_tools: ['save_user_memory', 'web_search', 'device_app_install'],
            default_tools: ['save_user_memory'],
            selected_tools: ['save_user_memory'],
            disabled_tools: ['run_python_code'],
            effective_tools: ['save_user_memory'],
            gated_tools: {
              device_app_install: { reason: 'shizuku_required', label: 'Shizuku' },
            },
          }),
      } as any;
    });
    global.fetch = mockFetch;

    let component: any;
    await act(async () => {
      component = renderer.create(React.createElement(AgentScreen));
      await Promise.resolve();
    });

    pressRow(component.root, 'configurable_tester');
    await act(async () => {
      await Promise.resolve();
    });

    const text = collectText(component.root);
    expect(text).toContain('save_user_memory');
    expect(text).toContain('web_search');
    expect(text).toContain('device_app_install');
    expect(text).toContain('run_python_code');
    expect(text).toContain('Default');
    expect(text).toContain('Gated');
    expect(text).toContain('Disabled');
    expect(text).toContain('Shizuku');
    expect(text).toContain('🔒');

    // Gated toggle is disabled and does not fire PUT
    const gatedToggle = component.root.findByProps({
      testID: 'tool-toggle-configurable_tester-device_app_install',
    });
    expect(gatedToggle.props.accessibilityState?.disabled).toBe(true);
    const callsBeforeGated = mockFetch.mock.calls.filter(
      (c) => (c[1]?.method ?? 'GET') === 'PUT'
    ).length;
    await act(async () => {
      gatedToggle.props.onPress?.();
      await Promise.resolve();
    });
    const callsAfterGated = mockFetch.mock.calls.filter(
      (c) => (c[1]?.method ?? 'GET') === 'PUT'
    ).length;
    expect(callsAfterGated).toBe(callsBeforeGated);

    // Allowed ungated toggle sends PUT with updated selection
    const webSearchToggle = component.root.findByProps({
      testID: 'tool-toggle-configurable_tester-web_search',
    });
    await act(async () => {
      webSearchToggle.props.onPress();
      await Promise.resolve();
    });
    const putCall = mockFetch.mock.calls.find((c) => (c[1]?.method ?? 'GET') === 'PUT');
    expect(putCall).toBeTruthy();
    expect(JSON.parse(putCall![1].body)).toEqual(
      expect.objectContaining({
        selected_tools: ['save_user_memory'],
        has_shizuku: false,
      })
    );

    act(() => component.unmount());
  });

  it('serializes rapid toggles and ignores superseded GET responses without raising false errors', async () => {
    const { Alert } = require('react-native');
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});

    let resolveGet!: (v: any) => void;
    let markGetStarted!: () => void;
    const getStarted = new Promise<void>((resolve) => {
      markGetStarted = resolve;
    });
    const putBodies: Array<string[]> = [];
    global.fetch = jest.fn((url: any, init: any = {}) => {
      if ((init.method ?? 'GET') === 'GET') {
        markGetStarted();
        return new Promise((resolve) => {
          resolveGet = resolve;
        });
      }
      const parsed = JSON.parse(init.body || '{}');
      putBodies.push(parsed.selected_tools);
      return Promise.resolve({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            persona_id: 'configurable_tester',
            user_id: 'owner',
            allowed_tools: ['save_user_memory', 'web_search', 'device_app_install'],
            default_tools: ['save_user_memory'],
            selected_tools: parsed.selected_tools,
            disabled_tools: [],
            effective_tools: parsed.selected_tools,
            gated_tools: {},
          }),
      } as any);
    });

    usePluginStore.setState({
      personaTools: {
        configurable_tester: {
          persona_id: 'configurable_tester',
          user_id: 'owner',
          allowed_tools: ['save_user_memory', 'web_search', 'device_app_install'],
          default_tools: ['save_user_memory'],
          selected_tools: ['save_user_memory', 'web_search'],
          disabled_tools: [],
          effective_tools: ['save_user_memory', 'web_search'],
          gated_tools: {},
        },
      },
    });

    const staleGetPromise = usePluginStore.getState().loadPersonaTools('configurable_tester');
    await getStarted;
    const save1 = usePluginStore
      .getState()
      .savePersonaTools('configurable_tester', ['save_user_memory']);
    const save2 = usePluginStore.getState().savePersonaTools('configurable_tester', []);

    resolveGet({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          persona_id: 'configurable_tester',
          user_id: 'owner',
          allowed_tools: ['save_user_memory', 'web_search', 'device_app_install'],
          default_tools: ['save_user_memory'],
          selected_tools: ['save_user_memory', 'web_search'],
          disabled_tools: [],
          effective_tools: ['save_user_memory', 'web_search'],
          gated_tools: {},
        }),
    });

    await Promise.all([staleGetPromise, save1, save2]);
    expect(putBodies).toEqual([['save_user_memory'], []]);
    expect(usePluginStore.getState().personaTools.configurable_tester.selected_tools).toEqual([]);
    expect(usePluginStore.getState().error).toBeNull();
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('fetches device_agent permission_tier on cold open when catalog is empty', async () => {
    const requestedUrls: string[] = [];
    global.fetch = jest.fn(async (url: any) => {
      const urlStr = String(url);
      requestedUrls.push(urlStr);
      if (urlStr.includes('/permission-status')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ permission_tier: 'medium' }),
        } as any;
      }
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            persona_id: 'device_agent',
            user_id: 'owner',
            allowed_tools: ['device_screen_read'],
            default_tools: ['device_screen_read'],
            selected_tools: ['device_screen_read'],
            disabled_tools: [],
            effective_tools: ['device_screen_read'],
            gated_tools: {},
          }),
      } as any;
    });

    await usePluginStore.getState().loadPersonaTools('device_agent');
    expect(requestedUrls.some((u) => u.includes('/api/plugins/vela-device-agent/permission-status'))).toBe(true);
    expect(requestedUrls.some((u) => u.includes('permission_tier=medium'))).toBe(true);
  });

  it('rolls back consecutive failed rapid saves to the last server-confirmed selection', async () => {
    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 500,
      text: async () => 'server error',
    })) as any;

    usePluginStore.setState({
      personaTools: {
        configurable_tester: {
          persona_id: 'configurable_tester',
          user_id: 'owner',
          allowed_tools: ['save_user_memory', 'web_search'],
          default_tools: ['save_user_memory', 'web_search'],
          selected_tools: ['save_user_memory', 'web_search'],
          disabled_tools: [],
          effective_tools: ['save_user_memory', 'web_search'],
          gated_tools: {},
          has_overlay: true,
        },
      },
    });

    const save1 = usePluginStore
      .getState()
      .savePersonaTools('configurable_tester', ['save_user_memory']);
    const save2 = usePluginStore.getState().savePersonaTools('configurable_tester', []);
    await Promise.all([save1, save2]);

    expect(usePluginStore.getState().personaTools.configurable_tester.selected_tools).toEqual([
      'save_user_memory',
      'web_search',
    ]);
    expect(usePluginStore.getState().error).toBeTruthy();
  });

  it('updates lastConfirmedPersonaTools when save1 succeeds before save2 fails', async () => {
    let putCount = 0;
    global.fetch = jest.fn(async () => {
      putCount += 1;
      if (putCount === 1) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              persona_id: 'configurable_tester',
              user_id: 'owner',
              allowed_tools: ['save_user_memory', 'web_search', 'run_python_code'],
              default_tools: ['save_user_memory', 'web_search'],
              selected_tools: ['save_user_memory'],
              disabled_tools: [],
              effective_tools: ['save_user_memory'],
              gated_tools: {},
              has_overlay: true,
            }),
        } as any;
      }
      return {
        ok: false,
        status: 500,
        text: async () => 'server error',
      } as any;
    });

    usePluginStore.setState({
      personaTools: {
        configurable_tester: {
          persona_id: 'configurable_tester',
          user_id: 'owner',
          allowed_tools: ['save_user_memory', 'web_search', 'run_python_code'],
          default_tools: ['save_user_memory', 'web_search'],
          selected_tools: ['save_user_memory', 'web_search'],
          disabled_tools: [],
          effective_tools: ['save_user_memory', 'web_search'],
          gated_tools: {},
          has_overlay: true,
        },
      },
    });

    const save1 = usePluginStore
      .getState()
      .savePersonaTools('configurable_tester', ['save_user_memory']);
    const save2 = usePluginStore
      .getState()
      .savePersonaTools('configurable_tester', ['save_user_memory', 'run_python_code']);
    await Promise.all([save1, save2]);

    expect(usePluginStore.getState().personaTools.configurable_tester.selected_tools).toEqual([
      'save_user_memory',
    ]);
  });
});
