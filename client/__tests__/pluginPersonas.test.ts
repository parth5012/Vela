import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { mergeRemoteAgents, Agent } from '../utils/agents';
import { overlayRemoteAgents, getCachedAgents } from '../db/agentRepository';
import { PRESET_AGENTS } from '../utils/seedAgents';
import { usePluginStore } from '../store/usePluginStore';
import { useConfigStore } from '../store/useConfigStore';
import { useChatStore } from '../store/useChatStore';
import PluginsScreen from '../app/settings/plugins';

const mockBack = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: mockBack }),
  useFocusEffect: (cb: () => void | (() => void)) => require('react').useEffect(cb, [cb]),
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

const mockFetchWithTimeout = jest.fn();
jest.mock('../utils/fetchWithTimeout', () => ({
  fetchWithTimeout: (...args: any[]) => mockFetchWithTimeout(...args),
}));

const SAMPLE_CATALOG_RESPONSE = {
  source: 'bundled',
  plugins: [
    {
      id: 'vela-personas',
      version: '1.0.0',
      name: 'Vela Personas Pack',
      description: 'Built-in and extended persona presets.',
      capabilities: ['personas'],
      permissions: [],
      installed: false,
      installed_version: null,
      agents: [
        {
          id: 'teacher',
          name: 'Teacher Pro',
          description: 'Upgraded teacher persona',
          icon: '🎓',
          system_prompt: '<persona_instructions>Teacher Pro</persona_instructions>',
          compact_prompt_instructions: '<persona><role>Teacher Pro</role></persona>',
          tool_names: ['web_search'],
        },
        {
          id: 'research-mentor',
          name: 'Research Mentor',
          description: 'Helps structure deep investigations.',
          icon: '🔬',
          system_prompt: '<persona_instructions>Research Mentor</persona_instructions>',
          compact_prompt_instructions: '<persona><role>Research Mentor</role></persona>',
          tool_names: ['web_search', 'save_user_memory'],
        },
      ],
    },
  ],
};

function makeJsonResponse(body: unknown, ok = true, status = 200) {
  return {
    ok,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

describe('PLG-01 personas plugin client contract', () => {
  beforeEach(() => {
    mockFetchWithTimeout.mockReset();
    useConfigStore.getState().clearConfig();
    useConfigStore.setState({
      connectionMode: 'server',
      apiUrl: 'https://vela.example.test',
      apiKey: 'vela5012',
    });
    usePluginStore.getState().resetForTest?.();
  });

  it('mergeRemoteAgents overlays by id, appends remote-only, and never blanks local values', () => {
    const local: Agent[] = [
      {
        id: 'teacher',
        name: 'Teacher',
        description: 'Local teacher description',
        icon: '👩🏫',
        system_prompt: 'local system prompt',
        compact_prompt_instructions: 'local compact',
        is_preset: true,
      },
      {
        id: 'user-custom',
        name: 'User Custom',
        icon: '🦊',
        system_prompt: 'keep me',
        is_preset: false,
      },
    ];

    const merged = mergeRemoteAgents(local, [
      {
        id: 'teacher',
        name: '',
        icon: '',
        description: 'Plugin description',
        compact_prompt_instructions: 'plugin compact',
      },
      {
        id: 'research-mentor',
        name: 'Research Mentor',
        icon: '🔬',
        compact_prompt_instructions: 'mentor compact',
      },
    ]);

    const teacher = merged.find((a) => a.id === 'teacher')!;
    expect(teacher.name).toBe('Teacher');
    expect(teacher.icon).toBe('👩🏫');
    expect(teacher.system_prompt).toBe('local system prompt');
    expect(teacher.description).toBe('Plugin description');
    expect(teacher.compact_prompt_instructions).toBe('plugin compact');

    const custom = merged.find((a) => a.id === 'user-custom')!;
    expect(custom.system_prompt).toBe('keep me');

    const mentor = merged.find((a) => a.id === 'research-mentor')!;
    expect(mentor).toBeDefined();
    expect(mentor.icon).toBe('🔬');
  });

  it('overlayRemoteAgents ignores remote is_preset on presets and custom agents', async () => {
    await overlayRemoteAgents([
      { id: 'teacher', name: 'Teacher', is_preset: false },
      { id: 'remote-custom', name: 'Remote Custom', is_preset: true },
    ]);

    const cached = getCachedAgents();
    const teacher = cached.find((a) => a.id === 'teacher');
    const remoteCustom = cached.find((a) => a.id === 'remote-custom');
    expect(teacher).toBeDefined();
    expect(remoteCustom).toBeDefined();
    expect(remoteCustom!.is_preset).toBe(false);
  });

  it('usePluginStore fetches catalog, installs via backend, and uninstalls cleanly', async () => {
    mockFetchWithTimeout.mockImplementation(async (url: string, init?: RequestInit) => {
      const method = (init?.method || 'GET').toUpperCase();
      if (url.endsWith('/api/plugins') && method === 'GET') {
        return makeJsonResponse(SAMPLE_CATALOG_RESPONSE);
      }
      if (url.endsWith('/api/plugins/installed') && method === 'GET') {
        return makeJsonResponse([]);
      }
      if (url.endsWith('/api/plugins/installed') && method === 'POST') {
        return makeJsonResponse({
          plugin_id: 'vela-personas',
          version: '1.0.0',
          enabled: true,
          agents: SAMPLE_CATALOG_RESPONSE.plugins[0].agents,
        });
      }
      if (url.includes('/api/plugins/installed/vela-personas') && method === 'DELETE') {
        return makeJsonResponse({ status: 'uninstalled', plugin_id: 'vela-personas' });
      }
      return makeJsonResponse({ detail: 'not found' }, false, 404);
    });

    await usePluginStore.getState().loadCatalog();
    expect(usePluginStore.getState().catalog).toHaveLength(1);
    expect(usePluginStore.getState().catalog[0].id).toBe('vela-personas');

    await usePluginStore.getState().installPlugin('vela-personas');
    expect(usePluginStore.getState().installed.some((p) => p.plugin_id === 'vela-personas')).toBe(true);
    const cachedAfterInstall = getCachedAgents();
    expect(cachedAfterInstall.some((a) => a.id === 'research-mentor')).toBe(true);

    await usePluginStore.getState().uninstallPlugin('vela-personas');
    expect(usePluginStore.getState().installed.some((p) => p.plugin_id === 'vela-personas')).toBe(false);
  });

  it('renders plugins catalog screen with install action', async () => {
    mockFetchWithTimeout.mockImplementation(async (url: string, init?: RequestInit) => {
      const method = (init?.method || 'GET').toUpperCase();
      if (url.endsWith('/api/plugins') && method === 'GET') {
        return makeJsonResponse(SAMPLE_CATALOG_RESPONSE);
      }
      if (url.endsWith('/api/plugins/installed') && method === 'GET') {
        return makeJsonResponse([]);
      }
      return makeJsonResponse({});
    });

    let tree: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(React.createElement(PluginsScreen));
    });
    const textDump = tree!.root
      .findAll((node: any) => node.type === 'Text')
      .map((node: any) => node.children.join(''))
      .join(' ');
    expect(textDump).toContain('Vela Personas Pack');

    const row = tree!.root.findByProps({ testID: 'plugin-row-vela-personas' });
    await act(async () => {
      row.props.onPress();
    });
    const detailDump = tree!.root
      .findAll((node: any) => node.type === 'Text')
      .map((node: any) => node.children.join(''))
      .join(' ');
    expect(detailDump).toContain('Bundled Agents (2)');
    expect(detailDump).toContain('Research Mentor');
    await act(async () => {
      tree!.unmount();
    });
  });

  it('preserves pre-existing custom agent on install and cleans up offline/404 uninstall', async () => {
    const customId = 'custom-mentor';
    await overlayRemoteAgents([
      {
        id: customId,
        name: 'My Custom Mentor',
        icon: '🧪',
        system_prompt: 'Keep custom mentor intact',
        description: 'User authored agent',
        is_preset: false,
      },
    ]);

    const collidingCatalog = {
      source: 'bundled',
      plugins: [
        {
          ...SAMPLE_CATALOG_RESPONSE.plugins[0],
          agents: [
            ...SAMPLE_CATALOG_RESPONSE.plugins[0].agents,
            {
              id: customId,
              name: 'Plugin Override',
              system_prompt: 'Overwrite attempt',
            },
          ],
        },
      ],
    };

    mockFetchWithTimeout.mockImplementation(async (url: string, init?: RequestInit) => {
      const method = (init?.method || 'GET').toUpperCase();
      if (url.endsWith('/api/plugins') && method === 'GET') {
        return makeJsonResponse(collidingCatalog);
      }
      if (url.endsWith('/api/plugins/installed') && method === 'GET') {
        return makeJsonResponse([]);
      }
      if (url.endsWith('/api/plugins/installed') && method === 'POST') {
        return makeJsonResponse({
          plugin_id: 'vela-personas',
          version: '1.0.0',
          enabled: true,
          agents: collidingCatalog.plugins[0].agents,
        });
      }
      if (url.includes('/api/plugins/installed/vela-personas') && method === 'DELETE') {
        return makeJsonResponse({ detail: 'Not found' }, false, 404);
      }
      if (url.endsWith('/chat/personas') && method === 'GET') {
        return makeJsonResponse([
          {
            id: customId,
            name: 'Server Tried Overwrite Custom',
            description: 'Must not overwrite client custom row',
          },
        ]);
      }
      return makeJsonResponse({}, false, 404);
    });

    await usePluginStore.getState().loadCatalog();
    await usePluginStore.getState().installPlugin('vela-personas');

    useChatStore.setState({
      threads: [
        {
          id: 'thread-plugin-agent',
          title: 'Mentor Chat',
          agent: 'research-mentor',
          messages: [],
          updatedAt: Date.now(),
        } as any,
      ],
    });

    const installedCustom = getCachedAgents().find((a) => a.id === customId)!;
    expect(installedCustom.name).toBe('My Custom Mentor');
    expect(installedCustom.system_prompt).toBe('Keep custom mentor intact');
    expect(getCachedAgents().some((a) => a.id === 'research-mentor')).toBe(true);

    const installedEntry = usePluginStore
      .getState()
      .installed.find((item) => item.plugin_id === 'vela-personas')!;
    expect(installedEntry.owned_agent_ids).toEqual(['research-mentor']);

    await usePluginStore.getState().uninstallPlugin('vela-personas');

    expect(usePluginStore.getState().installed).toHaveLength(0);
    expect(getCachedAgents().some((a) => a.id === 'research-mentor')).toBe(false);
    expect(getCachedAgents().find((a) => a.id === customId)!.system_prompt).toBe(
      'Keep custom mentor intact'
    );
    expect(getCachedAgents().find((a) => a.id === customId)!.name).toBe('My Custom Mentor');
    const repointedThread = useChatStore
      .getState()
      .threads.find((t) => t.id === 'thread-plugin-agent')!;
    expect(repointedThread.agent).not.toBe('research-mentor');
    const expectedTeacher = PRESET_AGENTS.find((a) => a.id === 'teacher')!;
    const restoredTeacher = getCachedAgents().find((a) => a.id === 'teacher')!;
    expect(restoredTeacher.system_prompt).toBe(expectedTeacher.system_prompt);
  });

  it('retains owned_agent_ids on v1->v2 upgrade and protects shared agents across plugins', async () => {
    let installVersion = '1.0.0';
    let packBInstalled = false;
    mockFetchWithTimeout.mockImplementation(async (url: string, init?: RequestInit) => {
      const method = (init?.method || 'GET').toUpperCase();
      if (url.endsWith('/api/plugins') && method === 'GET') {
        return makeJsonResponse(SAMPLE_CATALOG_RESPONSE);
      }
      if (url.endsWith('/api/plugins/installed') && method === 'GET') {
        return makeJsonResponse([]);
      }
      if (url.endsWith('/api/plugins/installed') && method === 'POST') {
        const body = JSON.parse(String(init?.body || '{}'));
        if (body.plugin_id === 'pack-a') {
          return makeJsonResponse({
            plugin_id: 'pack-a',
            version: installVersion,
            enabled: true,
            agents: [
              {
                id: 'shared-scholar',
                name: installVersion === '1.0.0' ? 'Scholar v1' : 'Scholar v2',
                system_prompt: `Prompt ${installVersion}`,
              },
            ],
          });
        }
        packBInstalled = true;
        return makeJsonResponse({
          plugin_id: 'pack-b',
          version: '1.0.0',
          enabled: true,
          agents: [
            {
              id: 'shared-scholar',
              name: 'Scholar B',
              system_prompt: 'Prompt B',
            },
          ],
        });
      }
      if (url.includes('/api/plugins/installed/') && method === 'DELETE') {
        return makeJsonResponse({ status: 'uninstalled' });
      }
      return makeJsonResponse([]);
    });

    await usePluginStore.getState().installPlugin('pack-a');
    expect(getCachedAgents().find((a) => a.id === 'shared-scholar')?.name).toBe('Scholar v1');

    installVersion = '2.0.0';
    await usePluginStore.getState().installPlugin('pack-a', '2.0.0');
    expect(getCachedAgents().find((a) => a.id === 'shared-scholar')?.name).toBe('Scholar v2');
    const packAEntry = usePluginStore.getState().installed.find((p) => p.plugin_id === 'pack-a')!;
    expect(packAEntry.owned_agent_ids).toEqual(['shared-scholar']);

    await usePluginStore.getState().installPlugin('pack-b');
    expect(packBInstalled).toBe(true);

    await usePluginStore.getState().uninstallPlugin('pack-a');
    expect(getCachedAgents().some((a) => a.id === 'shared-scholar')).toBe(true);

    await usePluginStore.getState().uninstallPlugin('pack-b');
    expect(getCachedAgents().some((a) => a.id === 'shared-scholar')).toBe(false);
  });

  it('hydrates installed plugins from local storage when server fetch fails offline', async () => {
    const repo = require('../db/pluginRepository');
    const spy = jest.spyOn(repo, 'listInstalledPlugins').mockResolvedValueOnce([
      {
        plugin_id: 'offline-pack',
        version: '1.0.0',
        manifest_json: JSON.stringify({ agents: [], owned_agent_ids: ['offline-agent'] }),
        enabled: true,
        installed_at: '2026-12-16T00:00:00Z',
        updated_at: '2026-12-16T00:00:00Z',
      },
    ]);
    mockFetchWithTimeout.mockRejectedValueOnce(new Error('Network unavailable'));

    await usePluginStore.getState().loadCatalog();

    expect(usePluginStore.getState().error).toContain('Network unavailable');
    expect(usePluginStore.getState().installed.map((p) => p.plugin_id)).toEqual(['offline-pack']);
    spy.mockRestore();
  });

  it('renders Uninstall action for installed-only plugins removed from catalog', async () => {
    mockFetchWithTimeout.mockImplementation(async (url: string, init?: RequestInit) => {
      const method = (init?.method || 'GET').toUpperCase();
      if (url.endsWith('/api/plugins') && method === 'GET') {
        return makeJsonResponse({ source: 'bundled', plugins: [] });
      }
      if (url.endsWith('/api/plugins/installed') && method === 'GET') {
        return makeJsonResponse([
          {
            plugin_id: 'retired-pack',
            version: '0.9.0',
            enabled: true,
            agents: [],
          },
        ]);
      }
      if (url.includes('/api/plugins/installed/retired-pack') && method === 'DELETE') {
        return makeJsonResponse({ status: 'uninstalled', plugin_id: 'retired-pack' });
      }
      return makeJsonResponse([]);
    });

    let tree: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(React.createElement(PluginsScreen));
    });

    const uninstallButton = tree!.root.findByProps({ testID: 'installed-uninstall-retired-pack' });
    expect(uninstallButton).toBeDefined();
    await act(async () => {
      uninstallButton.props.onPress();
    });
    expect(usePluginStore.getState().installed).toHaveLength(0);
    await act(async () => {
      tree!.unmount();
    });
  });
});
