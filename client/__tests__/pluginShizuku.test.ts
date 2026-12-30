import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { SHIZUKU_TOOLS, ShizukuStatus } from '../utils/shizuku';
import { filterAvailable, getTool } from '../utils/toolRegistry';
import { classifyAction } from '../utils/safetyManager';
import { DEFAULT_DEVICE_AGENT_PERMISSIONS, useConfigStore } from '../store/useConfigStore';
import { usePluginStore } from '../store/usePluginStore';
import DeviceAgentNative from '../modules/device-agent';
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
    getShizukuStatus: jest.fn(),
  },
}));

const mockFetchWithTimeout = jest.fn();
jest.mock('../utils/fetchWithTimeout', () => ({
  fetchWithTimeout: (...args: any[]) => mockFetchWithTimeout(...args),
}));

const mockGetShizukuStatus = DeviceAgentNative.getShizukuStatus as jest.Mock;

function fakeShizukuCapability(ready: boolean): ShizukuStatus {
  return {
    installed: ready,
    serverRunning: ready,
    permissionGranted: ready,
    uid: ready ? 2000 : -1,
  };
}

const SAMPLE_SHIZUKU_CATALOG = {
  source: 'bundled',
  plugins: [
    {
      id: 'vela-shizuku',
      version: '1.0.0',
      name: 'Shizuku Privileged Ops',
      description: 'Allowlisted privileged Android operations gated by Shizuku.',
      capabilities: ['tools', 'shizuku'],
      permissions: ['device:shizuku'],
      tools: SHIZUKU_TOOLS.map((name) => ({
        name,
        description: getTool(name)?.description ?? '',
        capabilities: { needsShizuku: true },
      })),
      agents: [],
      skills: [],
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

describe('PLG-04 Shizuku privileged ops plugin client contract', () => {
  let mountedTree: renderer.ReactTestRenderer | null = null;

  beforeEach(() => {
    mountedTree = null;
    mockPush.mockReset();
    mockBack.mockReset();
    mockFetchWithTimeout.mockReset();
    mockGetShizukuStatus.mockReset();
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

  it('filterAvailable drops all eight Shizuku tools when hasShizuku is false and keeps them when true', () => {
    expect(SHIZUKU_TOOLS).toHaveLength(8);
    const withoutShizuku = new Set(
      filterAvailable('local', { hasShizuku: false }).map((tool) => tool.name)
    );
    const withShizuku = new Set(
      filterAvailable('local', { hasShizuku: true }).map((tool) => tool.name)
    );

    for (const toolName of SHIZUKU_TOOLS) {
      expect(getTool(toolName)?.needsShizuku).toBe(true);
      expect(withoutShizuku.has(toolName)).toBe(false);
      expect(withShizuku.has(toolName)).toBe(true);
    }
  });

  it('keeps consent gating active for all eight Shizuku tools', () => {
    const expectedCategories: Record<string, keyof typeof DEFAULT_DEVICE_AGENT_PERMISSIONS> = {
      device_app_permission_grant: 'permission_toggles',
      device_app_permission_revoke: 'permission_toggles',
      device_setting_put: 'settings_changes',
      device_app_force_stop: 'root_shizuku',
      device_app_set_state: 'root_shizuku',
      device_app_clear_data: 'deletions',
      device_app_install: 'sideloads',
      device_app_uninstall: 'sideloads',
    };
    expect(DEFAULT_DEVICE_AGENT_PERMISSIONS.root_shizuku).toBe('deny');
    expect(DEFAULT_DEVICE_AGENT_PERMISSIONS.permission_toggles).toBe('deny');
    expect(DEFAULT_DEVICE_AGENT_PERMISSIONS.sideloads).toBe('deny');

    for (const toolName of SHIZUKU_TOOLS) {
      const target =
        toolName === 'device_setting_put'
          ? 'system/font_scale'
          : toolName === 'device_app_install'
            ? '/sdcard/Download/app.apk'
            : 'com.example.app';
      const value =
        toolName === 'device_app_set_state'
          ? 'disabled'
          : toolName.includes('permission')
            ? 'android.permission.CAMERA'
            : '1.0';
      const category = classifyAction(toolName, target, value);
      expect(category).toBe(expectedCategories[toolName]);
      expect(DEFAULT_DEVICE_AGENT_PERMISSIONS[category]).not.toBe('auto');
    }
  });

  it('blocks Shizuku plugin install when hasShizuku is false and links to Shizuku setup', async () => {
    mockGetShizukuStatus.mockResolvedValue(fakeShizukuCapability(false));
    mockFetchWithTimeout.mockImplementation(async (url: string) => {
      if (url.includes('/api/plugins/installed')) return makeJsonResponse([]);
      return makeJsonResponse(SAMPLE_SHIZUKU_CATALOG);
    });

    let tree: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(React.createElement(PluginsScreen));
      mountedTree = tree;
    });
    await act(async () => {
      await Promise.resolve();
    });

    const badge = tree!.root.findByProps({ testID: 'plugin-shizuku-badge-vela-shizuku' });
    expect(collectText(badge)).toMatch(/Shizuku required/i);

    const actionButton = tree!.root.findByProps({ testID: 'plugin-action-vela-shizuku' });
    expect(actionButton.props.disabled).toBe(true);

    const row = tree!.root.findByProps({ testID: 'plugin-row-vela-shizuku' });
    await act(async () => {
      row.props.onPress();
    });

    for (const toolName of SHIZUKU_TOOLS) {
      const toolBadge = tree!.root.findByProps({ testID: `tool-capability-badge-${toolName}` });
      expect(collectText(toolBadge)).toMatch(/needsShizuku|Shizuku/i);
    }

    const setupLink = tree!.root.findByProps({ testID: 'plugin-shizuku-setup-vela-shizuku' });
    await act(async () => {
      setupLink.props.onPress();
    });
    expect(mockPush).toHaveBeenCalledWith('/settings/shizuku');

    const installCalls = mockFetchWithTimeout.mock.calls.filter(
      ([url, opts]) => url.includes('/api/plugins/installed') && opts?.method === 'POST'
    );
    expect(installCalls).toHaveLength(0);
  });

  it('allows Shizuku plugin install when hasShizuku is true and forwards capability flag', async () => {
    mockGetShizukuStatus.mockResolvedValue(fakeShizukuCapability(true));
    mockFetchWithTimeout.mockImplementation(async (url: string, opts?: RequestInit) => {
      if (url.includes('/api/plugins/installed') && opts?.method === 'POST') {
        return makeJsonResponse({
          plugin_id: 'vela-shizuku',
          version: '1.0.0',
          enabled: true,
          agents: [],
          skills: [],
          tools: SAMPLE_SHIZUKU_CATALOG.plugins[0].tools,
        });
      }
      if (url.includes('/api/plugins/installed')) return makeJsonResponse([]);
      return makeJsonResponse(SAMPLE_SHIZUKU_CATALOG);
    });

    let tree: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(React.createElement(PluginsScreen));
      mountedTree = tree;
    });
    await act(async () => {
      await Promise.resolve();
    });

    const badge = tree!.root.findByProps({ testID: 'plugin-shizuku-badge-vela-shizuku' });
    expect(collectText(badge)).toMatch(/Shizuku ready/i);

    const actionButton = tree!.root.findByProps({ testID: 'plugin-action-vela-shizuku' });
    expect(actionButton.props.disabled).toBe(false);

    await act(async () => {
      actionButton.props.onPress();
    });

    const installCalls = mockFetchWithTimeout.mock.calls.filter(
      ([url, opts]) => url.includes('/api/plugins/installed') && opts?.method === 'POST'
    );
    expect(installCalls).toHaveLength(1);
    const body = JSON.parse(installCalls[0][1].body as string);
    expect(body).toEqual({ plugin_id: 'vela-shizuku', has_shizuku: true });
    expect(
      usePluginStore.getState().catalog.find((p) => p.id === 'vela-shizuku')?.installed
    ).toBe(true);
  });

  it('fails closed when getShizukuStatus rejects', async () => {
    mockGetShizukuStatus.mockRejectedValue(new Error('binder dead'));
    mockFetchWithTimeout.mockImplementation(async (url: string) => {
      if (url.includes('/api/plugins/installed')) return makeJsonResponse([]);
      return makeJsonResponse(SAMPLE_SHIZUKU_CATALOG);
    });

    let tree: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(React.createElement(PluginsScreen));
      mountedTree = tree;
    });
    await act(async () => {
      await Promise.resolve();
    });

    const badge = tree!.root.findByProps({ testID: 'plugin-shizuku-badge-vela-shizuku' });
    expect(collectText(badge)).toMatch(/Shizuku required/i);
    const actionButton = tree!.root.findByProps({ testID: 'plugin-action-vela-shizuku' });
    expect(actionButton.props.disabled).toBe(true);
  });

  it('toolProxy forwards has_shizuku and device_agent for Shizuku tools only when ready', async () => {
    const { parseAndExecuteTools } = require('../utils/toolProxy');
    const origFetch = global.fetch;
    const mockFetch = jest.fn(async (_url: string, _init?: RequestInit) =>
      makeJsonResponse({ status: 'success', result: 'exit=0\nstopped' })
    );
    (global as any).fetch = mockFetch;
    try {
      mockGetShizukuStatus.mockResolvedValue(fakeShizukuCapability(true));
      await parseAndExecuteTools(
        '<call name="device_app_force_stop">{"package":"com.example.app"}</call>',
        'thread-1',
        'https://vela.example.test',
        'vela5012',
        'server'
      );
      const readyBody = JSON.parse(String(mockFetch.mock.calls[0]?.[1]?.body ?? '{}'));
      expect(readyBody.has_shizuku).toBe(true);
      expect(readyBody.agent_id).toBe('device_agent');

      mockGetShizukuStatus.mockResolvedValue(fakeShizukuCapability(false));
      await parseAndExecuteTools(
        '<call name="device_app_force_stop">{"package":"com.example.app"}</call>',
        'thread-1',
        'https://vela.example.test',
        'vela5012',
        'server'
      );
      const deniedBody = JSON.parse(String(mockFetch.mock.calls[1]?.[1]?.body ?? '{}'));
      expect(deniedBody.has_shizuku).toBe(false);
      expect(deniedBody.agent_id).toBe('device_agent');
    } finally {
      global.fetch = origFetch;
    }
  });
});
