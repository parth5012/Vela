import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { TOOL_REGISTRY, getTool } from '../utils/toolRegistry';
import { classifyAction, evaluateSafety } from '../utils/safetyManager';
import { OnDeviceToolBridge } from '../utils/onDeviceToolBridge';
import { DEFAULT_DEVICE_AGENT_PERMISSIONS, useConfigStore } from '../store/useConfigStore';
import { useSafetyStore } from '../store/useSafetyStore';
import { usePluginStore } from '../store/usePluginStore';
import { SHIZUKU_TOOLS } from '../utils/shizuku';
import DeviceAgentPermissionsScreen from '../app/settings/device-agent';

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

const PLAIN_DEVICE_TOOL_NAMES = [
  'device_screen_read',
  'device_tap',
  'device_click',
  'device_type',
  'device_scroll',
  'device_swipe',
  'device_press_key',
  'device_open_app',
  'device_set_volume',
  'device_set_brightness',
  'device_set_alarm',
  'device_screenshot',
  'device_info',
  'device_call',
  'device_sms',
  'device_contact',
] as const;

const SAMPLE_DEVICE_AGENT_CATALOG = {
  source: 'bundled',
  plugins: [
    {
      id: 'vela-device-agent',
      version: '1.0.0',
      name: 'Device Agent',
      description: 'On-device Android automation tools and persona.',
      capabilities: ['tools', 'personas', 'permission_tier'],
      permissions: ['device:automation'],
      permission_tier: 'low',
      tools: PLAIN_DEVICE_TOOL_NAMES.slice(0, 10).map((name) => ({
        name,
        description: getTool(name)?.description ?? '',
        capabilities: { deviceAction: true },
        permission_tier: 'low',
      })),
      agents: [],
      skills: [],
      agent: {
        id: 'device_agent',
        name: 'Device Agent',
        tool_names: [...PLAIN_DEVICE_TOOL_NAMES.slice(0, 9), ...SHIZUKU_TOOLS],
      },
      installed: false,
      installed_version: null,
      permission_status: {
        permission_tier: 'low',
        transport: 'pending_tasks',
        shizuku_plugin_id: 'vela-shizuku',
      },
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

function findByTestID(tree: renderer.ReactTestRenderer, id: string): renderer.ReactTestInstance | null {
  try {
    return tree.root.findByProps({ testID: id });
  } catch {
    return null;
  }
}

describe('PLG-07 Device Agent plugin client contract', () => {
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
      deviceAgentPermissions: { ...DEFAULT_DEVICE_AGENT_PERMISSIONS },
    });
    usePluginStore.getState().resetForTest?.();
    useSafetyStore.getState().cancelPending('test reset');
  });

  afterEach(async () => {
    useSafetyStore.getState().cancelPending('test cleanup');
    if (mountedTree) {
      await act(async () => {
        mountedTree?.unmount();
      });
    }
  });

  it('registers all 16 plain device() entries without Shizuku flag and classifies every one', () => {
    const plainDeviceTools = TOOL_REGISTRY.filter(
      (tool) =>
        tool.name.startsWith('device_') &&
        !tool.needsShizuku
    );
    expect(plainDeviceTools.map((tool) => tool.name)).toEqual([...PLAIN_DEVICE_TOOL_NAMES]);
    expect(plainDeviceTools).toHaveLength(16);

    for (const tool of plainDeviceTools) {
      expect(tool.availableInLocal).toBe(true);
      expect(tool.availableInCloud).toBe(true);
      expect(tool.needsShizuku).toBeUndefined();
      const category = classifyAction(tool.name);
      expect(category in DEFAULT_DEVICE_AGENT_PERMISSIONS).toBe(true);
    }
  });

  it('enforces permission tiers, consent dialogs, and 3-executions-per-turn cap', async () => {
    useConfigStore.getState().setDeviceAgentPermission('screen_read', 'deny');
    const denied = await evaluateSafety('device_screen_read', undefined, undefined, undefined, 'conv-1');
    expect(denied.status).toBe('error');
    expect(denied.result).toContain('Blocked by Owner policy');

    useConfigStore.getState().setDeviceAgentPermission('tap', 'auto');
    const requestApprovalSpy = jest
      .spyOn(useSafetyStore.getState(), 'requestApproval')
      .mockResolvedValue({ status: 'success', result: 'approved' });

    const escalated = await evaluateSafety('device_tap', 'delete account', undefined, undefined, 'conv-1');
    expect(escalated.status).toBe('success');
    expect(requestApprovalSpy).toHaveBeenCalledTimes(1);
    requestApprovalSpy.mockRestore();

    const deniedBridge = new OnDeviceToolBridge({
      executors: { set_alarm: async () => 'should-not-run' },
      maxCallsPerTurn: 3,
    });
    const denyNoGate = await deniedBridge.executeToolCall({
      name: 'set_alarm',
      arguments: { hour: 7, minute: 30 },
    });
    expect(denyNoGate.status).toBe('denied');

    const executed: string[] = [];
    const bridge = new OnDeviceToolBridge({
      consentGate: async () => ({ approved: true }),
      executors: {
        set_alarm: async () => {
          executed.push('alarm');
          return 'set';
        },
      },
      maxCallsPerTurn: 3,
    });
    bridge.startNewTurn();
    for (let i = 0; i < 3; i += 1) {
      const res = await bridge.executeToolCall({
        name: 'set_alarm',
        arguments: { hour: 7, minute: 30 },
      });
      expect(res.status).toBe('success');
    }
    const fourth = await bridge.executeToolCall({
      name: 'set_alarm',
      arguments: { hour: 7, minute: 30 },
    });
    expect(fourth.status).toBe('limit_exceeded');
    expect(executed).toHaveLength(3);
  });

  it('renders plugin install state, tier badge, 16 plain tool cards, and PLG-04 Shizuku link', async () => {
    mockFetchWithTimeout.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/api/plugins') && (!init?.method || init.method === 'GET')) {
        return makeJsonResponse(SAMPLE_DEVICE_AGENT_CATALOG);
      }
      if (url.endsWith('/api/plugins/installed') && (!init?.method || init.method === 'GET')) {
        return makeJsonResponse([]);
      }
      if (url.endsWith('/api/plugins/installed') && init?.method === 'POST') {
        return makeJsonResponse({
          plugin_id: 'vela-device-agent',
          version: '1.0.0',
          enabled: true,
          agents: [],
          skills: [],
          tools: SAMPLE_DEVICE_AGENT_CATALOG.plugins[0].tools,
          agent: SAMPLE_DEVICE_AGENT_CATALOG.plugins[0].agent,
        });
      }
      return makeJsonResponse({});
    });

    await act(async () => {
      mountedTree = renderer.create(React.createElement(DeviceAgentPermissionsScreen));
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const pluginCard = findByTestID(mountedTree!, 'device-agent-plugin-card');
    expect(pluginCard).not.toBeNull();
    expect(collectText(pluginCard!)).toContain('Not installed');
    expect(findByTestID(mountedTree!, 'device-agent-plugin-tier-badge')).not.toBeNull();

    for (const toolName of PLAIN_DEVICE_TOOL_NAMES) {
      const card = findByTestID(mountedTree!, `device-tool-card-${toolName}`);
      expect(card).not.toBeNull();
      expect(findByTestID(mountedTree!, `device-tool-badge-${toolName}`)).not.toBeNull();
    }

    for (const shizukuName of SHIZUKU_TOOLS) {
      expect(findByTestID(mountedTree!, `device-tool-card-${shizukuName}`)).toBeNull();
    }

    const actionButton = findByTestID(mountedTree!, 'device-agent-plugin-action');
    expect(actionButton).not.toBeNull();
    await act(async () => {
      await actionButton!.props.onPress();
    });

    expect(
      mockFetchWithTimeout.mock.calls.some(
        ([url, init]) =>
          String(url).endsWith('/api/plugins/installed') &&
          init?.method === 'POST' &&
          String(init?.body ?? '').includes('vela-device-agent')
      )
    ).toBe(true);
    expect(collectText(findByTestID(mountedTree!, 'device-agent-plugin-card')!)).toContain(
      'Installed'
    );
  });
});
