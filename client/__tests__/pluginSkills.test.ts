import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { mergeRemoteAgents, Agent } from '../utils/agents';
import { usePluginStore } from '../store/usePluginStore';
import { useConfigStore } from '../store/useConfigStore';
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

const SAMPLE_SKILLS_CATALOG = {
  source: 'bundled',
  plugins: [
    {
      id: 'vela-skills',
      version: '1.0.0',
      name: 'Vela Skills Pack',
      description: 'Declarative prompt-only workflow skills.',
      capabilities: ['skills'],
      permissions: [],
      installed: false,
      installed_version: null,
      agents: [],
      skills: [
        {
          name: 'BrainstormingSkill',
          description: 'Explore intent and alternatives before implementation.',
          prompt: '### Brainstorming Ideas Into Designs\nAsk one question at a time.',
          enabled: false,
        },
        {
          name: 'MermaidGraphSkill',
          description: 'Generate Mermaid diagrams for architectures and workflows.',
          prompt: '### Mermaid Graph Generation\nWrap every diagram in a mermaid fence.',
          enabled: false,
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

function collectText(node: renderer.ReactTestInstance): string {
  const parts: string[] = [];
  for (const child of node.children) {
    if (typeof child === 'string') {
      parts.push(child);
    } else {
      parts.push(collectText(child));
    }
  }
  return parts.join(' ');
}

describe('PLG-02 skills plugin client contract', () => {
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

  it('loads skills pack catalog, toggles skill state, and persists across mergeRemoteAgents', async () => {
    mockFetchWithTimeout.mockImplementation(async (url: string, init?: RequestInit) => {
      const method = (init?.method || 'GET').toUpperCase();
      if (url.endsWith('/api/plugins') && method === 'GET') {
        return makeJsonResponse(SAMPLE_SKILLS_CATALOG);
      }
      if (url.endsWith('/api/plugins/installed') && method === 'GET') {
        return makeJsonResponse([]);
      }
      if (url.endsWith('/api/plugins/skills/BrainstormingSkill') && method === 'PUT') {
        const body = JSON.parse(String(init?.body || '{}'));
        return makeJsonResponse({
          name: 'BrainstormingSkill',
          description: 'Explore intent and alternatives before implementation.',
          prompt: '### Brainstorming Ideas Into Designs\nAsk one question at a time.',
          enabled: Boolean(body.enabled),
        });
      }
      return makeJsonResponse([]);
    });

    await usePluginStore.getState().loadCatalog();
    const loadedPack = usePluginStore.getState().catalog.find((p) => p.id === 'vela-skills');
    expect(loadedPack).toBeDefined();
    expect(loadedPack?.skills).toHaveLength(2);
    expect(loadedPack?.skills?.[0].enabled).toBe(false);

    await (usePluginStore.getState() as any).toggleSkill('BrainstormingSkill', true);

    const afterTogglePack = usePluginStore.getState().catalog.find((p) => p.id === 'vela-skills');
    const brainstormAfter = afterTogglePack?.skills?.find((s: any) => s.name === 'BrainstormingSkill');
    expect(brainstormAfter?.enabled).toBe(true);

    const localAgents: Agent[] = [
      {
        id: 'teacher',
        name: 'Teacher',
        icon: '👩🏫',
        system_prompt: 'local prompt',
        is_preset: true,
      },
    ];
    const merged = mergeRemoteAgents(localAgents, [
      { id: 'teacher', name: 'Teacher Remote', system_prompt: 'remote prompt' },
    ]);
    expect(merged).toHaveLength(1);

    const stillEnabled = usePluginStore
      .getState()
      .catalog.find((p) => p.id === 'vela-skills')
      ?.skills?.find((s: any) => s.name === 'BrainstormingSkill')?.enabled;
    expect(stillEnabled).toBe(true);
  });

  it('renders skills detail view with read-only prompt preview and per-skill toggle', async () => {
    let brainstormEnabled = true;
    mockFetchWithTimeout.mockImplementation(async (url: string, init?: RequestInit) => {
      const method = (init?.method || 'GET').toUpperCase();
      if (url.endsWith('/api/plugins') && method === 'GET') {
        return makeJsonResponse({
          ...SAMPLE_SKILLS_CATALOG,
          plugins: [
            {
              ...SAMPLE_SKILLS_CATALOG.plugins[0],
              installed: true,
              installed_version: '1.0.0',
              skills: SAMPLE_SKILLS_CATALOG.plugins[0].skills.map((skill) =>
                skill.name === 'BrainstormingSkill'
                  ? { ...skill, enabled: brainstormEnabled }
                  : skill
              ),
            },
          ],
        });
      }
      if (url.endsWith('/api/plugins/installed') && method === 'GET') {
        return makeJsonResponse([
          {
            plugin_id: 'vela-skills',
            version: '1.0.0',
            enabled: true,
            agents: [],
          },
        ]);
      }
      if (url.endsWith('/api/plugins/skills/BrainstormingSkill') && method === 'PUT') {
        const body = JSON.parse(String(init?.body || '{}'));
        brainstormEnabled = Boolean(body.enabled);
        return makeJsonResponse({
          name: 'BrainstormingSkill',
          description: 'Explore intent and alternatives before implementation.',
          prompt: '### Brainstorming Ideas Into Designs\nAsk one question at a time.',
          enabled: brainstormEnabled,
        });
      }
      return makeJsonResponse([]);
    });

    let tree: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(React.createElement(PluginsScreen));
    });

    const skillsRow = tree!.root.findByProps({ testID: 'plugin-row-vela-skills' });
    expect(skillsRow).toBeDefined();

    await act(async () => {
      skillsRow.props.onPress();
    });

    const promptPreview = tree!.root.findByProps({
      testID: 'skill-prompt-preview-BrainstormingSkill',
    });
    expect(collectText(promptPreview)).toContain('### Brainstorming Ideas Into Designs');
    expect(promptPreview.props.editable).not.toBe(true);

    const toggleButton = tree!.root.findByProps({
      testID: 'skill-toggle-BrainstormingSkill',
    });
    await act(async () => {
      toggleButton.props.onPress();
    });

    expect(brainstormEnabled).toBe(false);
    const updatedSkill = usePluginStore
      .getState()
      .catalog.find((p) => p.id === 'vela-skills')
      ?.skills?.find((s: any) => s.name === 'BrainstormingSkill');
    expect(updatedSkill?.enabled).toBe(false);

    await act(async () => {
      tree!.unmount();
    });
  });

  it('blocks install and uninstall while a skill toggle is in flight', async () => {
    usePluginStore.setState({ busySkillName: 'BrainstormingSkill' });
    await usePluginStore.getState().installPlugin('vela-skills');
    await usePluginStore.getState().uninstallPlugin('vela-skills');
    expect(mockFetchWithTimeout).not.toHaveBeenCalled();
  });

  it('restores presets on uninstall when plugin modifies only preset agents', async () => {
    const repo = require('../db/agentRepository');
    const restoreSpy = jest.spyOn(repo, 'restoreAgentsAfterPluginUninstall').mockResolvedValue(undefined);
    usePluginStore.setState({
      installed: [
        {
          plugin_id: 'preset-override-pack',
          version: '1.0.0',
          enabled: true,
          agents: [{ id: 'teacher', name: 'Teacher Override' }],
          owned_agent_ids: [],
        },
      ],
      catalog: [],
    });
    mockFetchWithTimeout.mockImplementation(async (url: string, init?: RequestInit) => {
      const method = (init?.method || 'GET').toUpperCase();
      if (url.includes('/api/plugins/installed/preset-override-pack') && method === 'DELETE') {
        return makeJsonResponse({ status: 'uninstalled' });
      }
      if (url.endsWith('/chat/personas') && method === 'GET') {
        return makeJsonResponse([]);
      }
      return makeJsonResponse([]);
    });

    await usePluginStore.getState().uninstallPlugin('preset-override-pack');
    expect(restoreSpy).toHaveBeenCalledWith([], []);
    restoreSpy.mockRestore();
  });

  it('normalizes missing agents array on skills-only catalog entries', async () => {
    mockFetchWithTimeout.mockImplementation(async (url: string, init?: RequestInit) => {
      const method = (init?.method || 'GET').toUpperCase();
      if (url.endsWith('/api/plugins') && method === 'GET') {
        return makeJsonResponse({
          source: 'bundled',
          plugins: [
            {
              id: 'skills-only',
              version: '1.0.0',
              name: 'Skills Only',
              description: 'No agents field.',
              capabilities: ['skills'],
              permissions: [],
              installed: false,
              installed_version: null,
              skills: [],
            },
          ],
        });
      }
      return makeJsonResponse([]);
    });

    await usePluginStore.getState().loadCatalog();
    const pack = usePluginStore.getState().catalog.find((p) => p.id === 'skills-only');
    expect(pack?.agents).toEqual([]);
  });
});
