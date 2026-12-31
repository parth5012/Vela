import React from 'react';
import renderer, { act } from 'react-test-renderer';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { DEFAULT_CHECKIN_SETTINGS, type CheckinSettings } from '../utils/checkIn';
import { useConfigStore } from '../store/useConfigStore';
import { usePluginStore } from '../store/usePluginStore';
import CheckinSettingsScreen from '../app/settings/checkin';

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

jest.mock('expo-notifications', () => ({
  AndroidImportance: { NONE: 0, DEFAULT: 3, HIGH: 4, MAX: 5 },
  SchedulableTriggerInputTypes: { CALENDAR: 'calendar' },
  setNotificationChannelAsync: jest.fn(async () => undefined),
  getPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
  scheduleNotificationAsync: jest.fn(async () => 'scheduled-id'),
  cancelScheduledNotificationAsync: jest.fn(async () => undefined),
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

const mockNotifications = Notifications as unknown as {
  cancelScheduledNotificationAsync: jest.Mock;
  scheduleNotificationAsync: jest.Mock;
  setNotificationChannelAsync: jest.Mock;
  getPermissionsAsync: jest.Mock;
};

const CHECKIN_PLUGIN_ID = 'vela-checkin';
const CHECKIN_SETTINGS_KEY = 'vela.checkin.settings';

function makeCheckinCatalog(installed: boolean, config: CheckinSettings = DEFAULT_CHECKIN_SETTINGS) {
  return {
    source: 'bundled',
    plugins: [
      {
        id: CHECKIN_PLUGIN_ID,
        version: '1.0.0',
        name: 'Daily Check-in',
        description: 'Gentle daily check-in guide with scheduled reminder config.',
        capabilities: ['personas', 'skills', 'tools', 'install_config'],
        permissions: ['notifications:schedule'],
        agents: [],
        agent: {
          id: 'check-in',
          name: 'Check-in',
          description: 'Gentle daily check-in guide.',
          tool_names: ['save_user_memory', 'send_status_message'],
        },
        skills: [
          {
            name: 'CheckInSkill',
            description: 'Daily check-in skill',
            prompt: '### Daily Check-in',
            enabled: installed,
          },
        ],
        tools: [
          { name: 'save_user_memory', description: 'Saves memory.' },
          { name: 'send_status_message', description: 'Sends status.' },
        ],
        install_config: config,
        installed,
        installed_version: installed ? '1.0.0' : null,
      },
    ],
  };
}

function makeJsonResponse(body: unknown, ok = true, status = 200) {
  return {
    ok,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

describe('PLG-05 Daily Check-in plugin client contract', () => {
  let mountedTree: renderer.ReactTestRenderer | null = null;

  beforeEach(async () => {
    mountedTree = null;
    jest.clearAllMocks();
    await AsyncStorage.clear();
    mockNotifications.getPermissionsAsync.mockResolvedValue({ status: 'granted' });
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
    }
  });

  it('maps DEFAULT_CHECKIN_SETTINGS into install_config during catalog load and install', async () => {
    mockFetchWithTimeout.mockImplementation(async (url: string, options?: RequestInit) => {
      if (url.endsWith('/api/plugins') && (!options?.method || options.method === 'GET')) {
        return makeJsonResponse(makeCheckinCatalog(false, DEFAULT_CHECKIN_SETTINGS));
      }
      if (url.endsWith('/api/plugins/installed') && (!options?.method || options.method === 'GET')) {
        return makeJsonResponse([]);
      }
      if (url.endsWith('/api/plugins/installed') && options?.method === 'POST') {
        return makeJsonResponse({
          plugin_id: CHECKIN_PLUGIN_ID,
          version: '1.0.0',
          enabled: true,
          agents: [],
          agent: makeCheckinCatalog(true).plugins[0].agent,
          skills: makeCheckinCatalog(true).plugins[0].skills,
          tools: makeCheckinCatalog(true).plugins[0].tools,
          install_config: DEFAULT_CHECKIN_SETTINGS,
        });
      }
      return makeJsonResponse({ detail: 'unexpected' }, false, 500);
    });

    await usePluginStore.getState().loadCatalog();
    const catalogEntry = usePluginStore.getState().catalog.find((p) => p.id === CHECKIN_PLUGIN_ID);
    expect(catalogEntry).toBeDefined();
    expect((catalogEntry as unknown as { install_config?: CheckinSettings }).install_config).toEqual(
      DEFAULT_CHECKIN_SETTINGS
    );

    await usePluginStore.getState().installPlugin(CHECKIN_PLUGIN_ID);
    const installedEntry = usePluginStore
      .getState()
      .installed.find((p) => p.plugin_id === CHECKIN_PLUGIN_ID);
    expect(installedEntry).toBeDefined();
    expect((installedEntry as unknown as { install_config?: CheckinSettings }).install_config).toEqual(
      DEFAULT_CHECKIN_SETTINGS
    );
    expect(mockNotifications.scheduleNotificationAsync).toHaveBeenCalledTimes(1);
    expect(await AsyncStorage.getItem(CHECKIN_SETTINGS_KEY)).toBe(
      JSON.stringify(DEFAULT_CHECKIN_SETTINGS)
    );
  });

  it('uninstall clears local check-in schedule state without throwing', async () => {
    await AsyncStorage.setItem(
      CHECKIN_SETTINGS_KEY,
      JSON.stringify({ hour: 8, minute: 15, weekdays: [2, 4], muted: false })
    );
    usePluginStore.setState({
      catalog: makeCheckinCatalog(true).plugins as any,
      installed: [
        {
          plugin_id: CHECKIN_PLUGIN_ID,
          version: '1.0.0',
          enabled: true,
          agents: [],
          agent: makeCheckinCatalog(true).plugins[0].agent,
          skills: makeCheckinCatalog(true).plugins[0].skills,
          tools: makeCheckinCatalog(true).plugins[0].tools,
        },
      ],
    });

    mockFetchWithTimeout.mockImplementation(async (url: string, options?: RequestInit) => {
      if (url.includes(`/api/plugins/installed/${CHECKIN_PLUGIN_ID}`) && options?.method === 'DELETE') {
        return makeJsonResponse({ status: 'uninstalled', plugin_id: CHECKIN_PLUGIN_ID });
      }
      if (url.endsWith('/chat/personas')) {
        return makeJsonResponse([]);
      }
      return makeJsonResponse({ detail: 'unexpected' }, false, 500);
    });

    await usePluginStore.getState().uninstallPlugin(CHECKIN_PLUGIN_ID);

    expect(mockNotifications.cancelScheduledNotificationAsync).toHaveBeenCalled();
    expect(await AsyncStorage.getItem(CHECKIN_SETTINGS_KEY)).toBeNull();
    expect(usePluginStore.getState().installed.some((p) => p.plugin_id === CHECKIN_PLUGIN_ID)).toBe(false);
  });

  it('disables check-in settings editing when plugin is not installed', async () => {
    usePluginStore.setState({
      catalog: makeCheckinCatalog(false).plugins as any,
      installed: [],
    });

    await act(async () => {
      mountedTree = renderer.create(React.createElement(CheckinSettingsScreen));
    });
    await act(async () => {
      await Promise.resolve();
    });

    const saveButton = mountedTree!.root.findByProps({ label: 'Save schedule' });
    expect(saveButton.props.disabled).toBe(true);
    const muteSwitch = mountedTree!.root.findByProps({
      accessibilityLabel: 'Mute check-in reminders',
    });
    expect(muteSwitch.props.disabled).toBe(true);
  });

  it('writes config changes back to the install-config endpoint when installed', async () => {
    const initialConfig: CheckinSettings = { hour: 21, minute: 0, weekdays: [], muted: false };
    const updatedConfig: CheckinSettings = { hour: 22, minute: 0, weekdays: [], muted: false };

    usePluginStore.setState({
      catalog: makeCheckinCatalog(true, initialConfig).plugins as any,
      installed: [
        {
          plugin_id: CHECKIN_PLUGIN_ID,
          version: '1.0.0',
          enabled: true,
          agents: [],
          agent: makeCheckinCatalog(true, initialConfig).plugins[0].agent,
          skills: makeCheckinCatalog(true, initialConfig).plugins[0].skills,
          tools: makeCheckinCatalog(true, initialConfig).plugins[0].tools,
          ...( { install_config: initialConfig } as any ),
        },
      ],
    });

    mockFetchWithTimeout.mockImplementation(async (url: string, options?: RequestInit) => {
      if (
        url.endsWith(`/api/plugins/installed/${CHECKIN_PLUGIN_ID}/install-config`) &&
        options?.method === 'PUT'
      ) {
        return makeJsonResponse({
          plugin_id: CHECKIN_PLUGIN_ID,
          install_config: JSON.parse(String(options.body)),
        });
      }
      return makeJsonResponse({ detail: 'unexpected' }, false, 500);
    });

    await act(async () => {
      mountedTree = renderer.create(React.createElement(CheckinSettingsScreen));
    });
    await act(async () => {
      await Promise.resolve();
    });

    const incHour = mountedTree!.root.findByProps({ accessibilityLabel: 'Increase Hour' });
    await act(async () => {
      incHour.props.onPress();
    });

    const saveButton = mountedTree!.root.findByProps({ label: 'Save schedule' });
    expect(saveButton.props.disabled).toBeFalsy();
    await act(async () => {
      await saveButton.props.onPress();
    });

    const putCall = mockFetchWithTimeout.mock.calls.find(
      ([url, opts]) =>
        String(url).endsWith(`/api/plugins/installed/${CHECKIN_PLUGIN_ID}/install-config`) &&
        opts?.method === 'PUT'
    );
    expect(putCall).toBeDefined();
    expect(JSON.parse(String(putCall![1].body))).toEqual(updatedConfig);
  });
});
