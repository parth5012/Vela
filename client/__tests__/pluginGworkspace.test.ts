import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { mergeRemoteAgents, Agent } from '../utils/agents';
import { getTool } from '../utils/toolRegistry';
import { usePluginStore } from '../store/usePluginStore';
import { useConfigStore } from '../store/useConfigStore';
import PluginsScreen from '../app/settings/plugins';

const mockPush = jest.fn();
const mockBack = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: mockBack }),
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

const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.modify';
const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.events';

const GWORKSPACE_TOOLS = [
  'gmail_send_email',
  'gmail_read_emails',
  'calendar_list_events',
  'calendar_create_event',
].map((name) => ({
  name,
  description: getTool(name)?.description ?? '',
  oauth_scopes: name.startsWith('gmail_') ? [GMAIL_SCOPE] : [CALENDAR_SCOPE],
}));

const SAMPLE_GWORKSPACE_CATALOG = {
  source: 'bundled',
  plugins: [
    {
      id: 'vela-google-workspace',
      version: '1.0.0',
      name: 'Google Workspace',
      description: 'Gmail and Calendar automation tools gated by Google OAuth.',
      capabilities: ['tools', 'oauth', 'personas'],
      permissions: ['oauth:google'],
      oauth_scopes: [GMAIL_SCOPE, CALENDAR_SCOPE],
      tools: GWORKSPACE_TOOLS,
      agent: {
        id: 'google_workspace',
        name: 'Google Workspace',
        description: 'Gmail, Calendar, and Drive automation specialist.',
        icon: '🔑',
        tool_names: GWORKSPACE_TOOLS.map((t) => t.name),
      },
      agents: [],
      skills: [],
      grant_status: {
        granted: false,
        connected: false,
        required_scopes: [GMAIL_SCOPE, CALENDAR_SCOPE],
        missing_scopes: [GMAIL_SCOPE, CALENDAR_SCOPE],
      },
      installed: false,
      installed_version: null,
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

describe('PLG-03 Google Workspace plugin client contract', () => {
  beforeEach(() => {
    mockPush.mockReset();
    mockBack.mockReset();
    mockFetchWithTimeout.mockReset();
    useConfigStore.getState().clearConfig();
    useConfigStore.setState({
      connectionMode: 'server',
      apiUrl: 'https://vela.example.test',
      apiKey: 'vela5012',
    });
    usePluginStore.getState().resetForTest?.();
  });

  it('loads workspace catalog entry with OAuth metadata and preserves install state across mergeRemoteAgents', async () => {
    mockFetchWithTimeout.mockImplementation(async (url: string, init?: RequestInit) => {
      const method = (init?.method || 'GET').toUpperCase();
      if (url.endsWith('/api/plugins') && method === 'GET') {
        return makeJsonResponse(SAMPLE_GWORKSPACE_CATALOG);
      }
      if (url.endsWith('/api/plugins/installed') && method === 'GET') {
        return makeJsonResponse([]);
      }
      if (url.endsWith('/api/plugins/installed') && method === 'POST') {
        return makeJsonResponse({
          plugin_id: 'vela-google-workspace',
          version: '1.0.0',
          enabled: true,
          agents: [SAMPLE_GWORKSPACE_CATALOG.plugins[0].agent],
          skills: [],
        });
      }
      return makeJsonResponse([]);
    });

    await usePluginStore.getState().loadCatalog();
    const pack = usePluginStore.getState().catalog.find((p) => p.id === 'vela-google-workspace');
    expect(pack).toBeDefined();
    expect(pack?.oauth_scopes).toEqual([GMAIL_SCOPE, CALENDAR_SCOPE]);
    expect(pack?.tools).toHaveLength(4);
    for (const tool of pack?.tools ?? []) {
      expect(tool.description).toBe(getTool(tool.name)?.description);
    }

    await usePluginStore.getState().installPlugin('vela-google-workspace');
    const afterInstall = usePluginStore
      .getState()
      .catalog.find((p) => p.id === 'vela-google-workspace');
    expect(afterInstall?.installed).toBe(true);

    const localAgents: Agent[] = [
      {
        id: 'google_workspace',
        name: 'Google Workspace',
        icon: '🔑',
        system_prompt: 'local workspace prompt',
        is_preset: true,
      },
    ];
    const merged = mergeRemoteAgents(localAgents, [
      { id: 'google_workspace', name: 'Google Workspace Remote', is_preset: false },
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].is_preset).toBe(true);

    const stillInstalled = usePluginStore
      .getState()
      .catalog.find((p) => p.id === 'vela-google-workspace')?.installed;
    expect(stillInstalled).toBe(true);
  });

  it('shows OAuth requirement badge, scope chips, and settings connection link when not granted', async () => {
    mockFetchWithTimeout.mockImplementation(async (url: string, init?: RequestInit) => {
      const method = (init?.method || 'GET').toUpperCase();
      if (url.endsWith('/api/plugins') && method === 'GET') {
        return makeJsonResponse(SAMPLE_GWORKSPACE_CATALOG);
      }
      if (url.endsWith('/api/plugins/installed') && method === 'GET') {
        return makeJsonResponse([]);
      }
      return makeJsonResponse([]);
    });

    let tree: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(React.createElement(PluginsScreen));
    });

    const badge = tree!.root.findByProps({ testID: 'plugin-oauth-badge-vela-google-workspace' });
    expect(collectText(badge)).toContain('OAuth');

    const row = tree!.root.findByProps({ testID: 'plugin-row-vela-google-workspace' });
    await act(async () => {
      row.props.onPress();
    });

    const gmailChip = tree!.root.findByProps({ testID: 'oauth-scope-chip-gmail.modify' });
    expect(collectText(gmailChip)).toContain('gmail.modify');
    const calendarChip = tree!.root.findByProps({ testID: 'oauth-scope-chip-calendar.events' });
    expect(collectText(calendarChip)).toContain('calendar.events');

    const connectLink = tree!.root.findByProps({ testID: 'plugin-oauth-connect-vela-google-workspace' });
    await act(async () => {
      connectLink.props.onPress();
    });
    expect(mockPush).toHaveBeenCalledWith('/settings/connection');

    await act(async () => {
      tree!.unmount();
    });
  });

  it('hides the connect link when OAuth scopes are already granted', async () => {
    mockFetchWithTimeout.mockImplementation(async (url: string, init?: RequestInit) => {
      const method = (init?.method || 'GET').toUpperCase();
      if (url.endsWith('/api/plugins') && method === 'GET') {
        return makeJsonResponse({
          ...SAMPLE_GWORKSPACE_CATALOG,
          plugins: [
            {
              ...SAMPLE_GWORKSPACE_CATALOG.plugins[0],
              grant_status: {
                granted: true,
                connected: true,
                required_scopes: [GMAIL_SCOPE, CALENDAR_SCOPE],
                missing_scopes: [],
              },
            },
          ],
        });
      }
      if (url.endsWith('/api/plugins/installed') && method === 'GET') {
        return makeJsonResponse([]);
      }
      return makeJsonResponse([]);
    });

    let tree: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(React.createElement(PluginsScreen));
    });

    const row = tree!.root.findByProps({ testID: 'plugin-row-vela-google-workspace' });
    await act(async () => {
      row.props.onPress();
    });

    expect(
      tree!.root.findAllByProps({ testID: 'plugin-oauth-connect-vela-google-workspace' })
    ).toHaveLength(0);

    const grantedBadge = tree!.root.findByProps({ testID: 'plugin-oauth-badge-vela-google-workspace' });
    expect(collectText(grantedBadge)).toContain('OAuth connected');

    await act(async () => {
      tree!.unmount();
    });
  });

  it('never claims or deletes shared built-in google_workspace agent on install/uninstall', async () => {
    const {
      installPluginAgents,
      restoreAgentsAfterPluginUninstall,
    } = require('../db/agentRepository');

    const owned = await installPluginAgents(
      [
        {
          id: 'google_workspace',
          name: 'Google Workspace',
          description: 'Workspace specialist',
          icon: '🔑',
        },
      ],
      [],
      []
    );
    expect(owned).not.toContain('google_workspace');

    const restoreSpy = jest
      .spyOn(require('../db/agentRepository'), 'restoreAgentsAfterPluginUninstall')
      .mockResolvedValue(undefined);
    usePluginStore.setState({
      installed: [
        {
          plugin_id: 'vela-google-workspace',
          version: '1.0.0',
          enabled: true,
          agents: [],
          agent: { id: 'google_workspace', name: 'Google Workspace' },
        },
      ],
      catalog: [],
    });
    mockFetchWithTimeout.mockImplementation(async (url: string, init?: RequestInit) => {
      const method = (init?.method || 'GET').toUpperCase();
      if (url.includes('/api/plugins/installed/vela-google-workspace') && method === 'DELETE') {
        return makeJsonResponse({ status: 'uninstalled' });
      }
      if (url.endsWith('/chat/personas') && method === 'GET') {
        return makeJsonResponse([]);
      }
      return makeJsonResponse([]);
    });

    await usePluginStore.getState().uninstallPlugin('vela-google-workspace');
    expect(restoreSpy).toHaveBeenCalledWith(['google_workspace'], []);
    restoreSpy.mockRestore();

    await restoreAgentsAfterPluginUninstall(['google_workspace'], []);
  });
});
