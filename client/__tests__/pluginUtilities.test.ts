import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { getTool } from '../utils/toolRegistry';
import { useConfigStore } from '../store/useConfigStore';
import { usePluginStore } from '../store/usePluginStore';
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

jest.mock('../modules/device-agent', () => ({
  __esModule: true,
  default: {
    getShizukuStatus: jest.fn(async () => ({
      installed: false,
      serverRunning: false,
      permissionGranted: false,
      uid: -1,
    })),
  },
}));

const mockFetchWithTimeout = jest.fn();
jest.mock('../utils/fetchWithTimeout', () => ({
  fetchWithTimeout: (...args: any[]) => mockFetchWithTimeout(...args),
}));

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

function makeUtilitiesCatalog(missingKeys: string[]) {
  const tavilyOk = !missingKeys.includes('TAVILY_API_KEY');
  const e2bOk = !missingKeys.includes('E2B_API_KEY');
  return {
    source: 'bundled',
    plugins: [
      {
        id: 'vela-utilities',
        version: '1.0.0',
        name: 'Web + Code Utilities',
        description: 'Web search and sandboxed Python code execution tools gated by API keys.',
        capabilities: ['tools', 'env_requirements'],
        permissions: [],
        tools: [
          {
            name: 'web_search',
            description: 'backend web search placeholder',
            capabilities: { needsApiKey: true },
          },
          {
            name: 'run_python_code',
            description: 'backend code exec placeholder',
            capabilities: { needsApiKey: true },
          },
        ],
        env_requirements: [
          {
            key: 'TAVILY_API_KEY',
            tool: 'web_search',
            description: 'Required for Tavily web search; falls back to DuckDuckGo when missing.',
            fallback: 'duckduckgo',
            optional: true,
            settings_route: '/settings/cloud-providers',
          },
          {
            key: 'E2B_API_KEY',
            tool: 'run_python_code',
            description: 'Required for E2B Python sandbox execution; falls back to mock output when missing.',
            fallback: 'mock',
            optional: true,
            settings_route: '/settings/cloud-providers',
          },
        ],
        env_status: {
          all_satisfied: missingKeys.length === 0,
          missing_keys: missingKeys,
          satisfied_keys: [
            ...(tavilyOk ? ['TAVILY_API_KEY'] : []),
            ...(e2bOk ? ['E2B_API_KEY'] : []),
          ],
          tools: {
            web_search: {
              available: tavilyOk,
              enabled: tavilyOk,
              missing_keys: tavilyOk ? [] : ['TAVILY_API_KEY'],
              required_keys: ['TAVILY_API_KEY'],
              fallback_available: true,
              fallback_active: !tavilyOk,
              fallback: 'duckduckgo',
            },
            run_python_code: {
              available: e2bOk,
              enabled: e2bOk,
              missing_keys: e2bOk ? [] : ['E2B_API_KEY'],
              required_keys: ['E2B_API_KEY'],
              fallback_available: true,
              fallback_active: !e2bOk,
              fallback: 'mock',
            },
          },
        },
        agents: [],
        skills: [],
        installed: false,
        installed_version: null,
      },
    ],
  };
}

describe('PLG-06 Web + Code Utilities plugin client contract', () => {
  let mountedTree: renderer.ReactTestRenderer | null = null;

  beforeEach(() => {
    mountedTree = null;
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

  afterEach(async () => {
    if (mountedTree) {
      await act(async () => {
        mountedTree?.unmount();
      });
      mountedTree = null;
    }
  });

  it('marks both web_search and run_python_code as needsApiKey in toolRegistry', () => {
    expect(getTool('web_search')?.needsApiKey).toBe(true);
    expect(getTool('run_python_code')?.needsApiKey).toBe(true);
    expect(getTool('run_python_code')?.requiresServer).toBe(true);
  });

  it('shows key-required badges for missing keys, keeps install enabled, links to cloud-providers, and uses toolRegistry descriptions', async () => {
    mockFetchWithTimeout.mockImplementation(async (url: string) => {
      if (url.includes('/api/plugins/installed')) return makeJsonResponse([]);
      return makeJsonResponse(makeUtilitiesCatalog(['TAVILY_API_KEY']));
    });

    let tree: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(React.createElement(PluginsScreen));
      mountedTree = tree;
    });
    await act(async () => {
      await Promise.resolve();
    });

    const rowBadge = tree!.root.findByProps({ testID: 'plugin-apikey-badge-vela-utilities' });
    expect(collectText(rowBadge)).toMatch(/key required/i);

    const actionButton = tree!.root.findByProps({ testID: 'plugin-action-vela-utilities' });
    expect(actionButton.props.disabled).toBeFalsy();

    const row = tree!.root.findByProps({ testID: 'plugin-row-vela-utilities' });
    await act(async () => {
      row.props.onPress();
    });

    const webBadge = tree!.root.findByProps({ testID: 'tool-apikey-badge-web_search' });
    expect(collectText(webBadge)).toMatch(/key required/i);
    expect(collectText(webBadge)).toMatch(/fallback: duckduckgo/i);

    const codeBadge = tree!.root.findByProps({ testID: 'tool-apikey-badge-run_python_code' });
    expect(collectText(codeBadge)).toMatch(/key ready/i);

    const fullText = collectText(tree!.root);
    expect(fullText).toContain(getTool('web_search')!.description);
    expect(fullText).toContain(getTool('run_python_code')!.description);
    expect(fullText).toContain('TAVILY_API_KEY in your Vela backend server environment');
    expect(fullText).not.toContain('backend web search placeholder');
    expect(fullText).not.toContain('backend code exec placeholder');

    const link = tree!.root.findByProps({ testID: 'plugin-apikey-settings-vela-utilities' });
    await act(async () => {
      link.props.onPress();
    });
    expect(mockPush).toHaveBeenCalledWith('/settings/cloud-providers');
  });

  it('shows configured badge when all required keys are present', async () => {
    mockFetchWithTimeout.mockImplementation(async (url: string) => {
      if (url.includes('/api/plugins/installed')) return makeJsonResponse([]);
      return makeJsonResponse(makeUtilitiesCatalog([]));
    });

    let tree: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(React.createElement(PluginsScreen));
      mountedTree = tree;
    });
    await act(async () => {
      await Promise.resolve();
    });

    const rowBadge = tree!.root.findByProps({ testID: 'plugin-apikey-badge-vela-utilities' });
    expect(collectText(rowBadge)).toMatch(/keys configured/i);
  });
});
