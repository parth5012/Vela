import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { useConfigStore } from '../store/useConfigStore';
import { useChatStore } from '../store/useChatStore';
import { useBrowserStore } from '../store/useBrowserStore';
import { useDeviceSessionStore } from '../store/useDeviceSessionStore';

const mockReplace = jest.fn();
let mockSegments: string[] = [];
let mockGlobalSearchParams: { replay?: string } = {};

jest.mock('@stardazed/streams-text-encoding', () => ({}));
jest.mock('expo-router', () => {
  const ReactLib = require('react');
  return {
    useRouter: () => ({ replace: mockReplace, push: jest.fn(), back: jest.fn() }),
    useSegments: () => mockSegments,
    useRootNavigationState: () => ({ key: 'root-ready' }),
    useGlobalSearchParams: () => mockGlobalSearchParams,
    Slot: () => ReactLib.createElement('View', { testID: 'slot-root' }),
  };
});

jest.mock('expo-router/drawer', () => {
  const ReactLib = require('react');
  const Drawer = ({ children }: { children?: React.ReactNode }) =>
    ReactLib.createElement('View', { testID: 'drawer-root' }, children);
  Drawer.Screen = ({ name }: { name: string }) =>
    ReactLib.createElement('View', { testID: `drawer-screen-${name}` });
  return { Drawer };
});

jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  addNotificationReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  addNotificationResponseReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  getLastNotificationResponseAsync: jest.fn(async () => null),
}));

jest.mock('react-native-webview', () => {
  const ReactLib = require('react');
  return ({ children }: any) => ReactLib.createElement('View', { testID: 'webview-stub' }, children);
});

jest.mock('react-native-gesture-handler', () => ({
  GestureHandlerRootView: ({ children }: any) => children,
}));

jest.mock('react-native-safe-area-context', () => ({
  SafeAreaProvider: ({ children }: any) => children,
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

jest.mock('expo-status-bar', () => ({
  StatusBar: () => null,
}));

jest.mock('../utils/healthProbe', () => ({
  startHealthProbeService: jest.fn(() => jest.fn()),
}));

jest.mock('../utils/backgroundTasks', () => ({
  registerVelaBackgroundTask: jest.fn(async () => {}),
}));

jest.mock('../db/client', () => ({
  db: null,
  expoDb: null,
  initializeDatabase: jest.fn(async () => {}),
  default: null,
}));

jest.mock('../utils/offlineSync', () => ({
  wireOfflineSync: jest.fn(() => jest.fn()),
  flushPendingMessages: jest.fn(async () => {}),
  refreshPendingQueueCount: jest.fn(async () => {}),
}));

jest.mock('../utils/seedAgents', () => ({
  runAgentDataBootstrap: jest.fn(async () => {}),
}));

jest.mock('../utils/pushRegistration', () => ({
  registerAndPostToken: jest.fn(async () => null),
}));

jest.mock('../utils/permissionManager', () => ({
  checkPermission: jest.fn(async () => 'undetermined'),
}));

jest.mock('../components/ui/DrawerContent', () => () => null);
jest.mock('../components/ui/OfflineBanner', () => () => null);
jest.mock('../components/ui/SyncStatusIndicator', () => () => null);
jest.mock('../components/ui/QueueBadge', () => () => null);
jest.mock('../components/ui/SafetyDialog', () => ({ SafetyDialog: () => null }));
jest.mock('../components/ui/SyncConflictModal', () => ({ SyncConflictModal: () => null }));
jest.mock('../components/overlay/FloatingOverlayRoot', () => () => null);
jest.mock('../components/device/FloatingKillSwitch', () => {
  const ReactLib = require('react');
  return {
    FloatingKillSwitch: () => ReactLib.createElement('View', { testID: 'floating-kill-switch-stub' }),
  };
});
jest.mock('../components/device/AccessibilityPermissionModal', () => {
  const ReactLib = require('react');
  return {
    AccessibilityPermissionModal: () =>
      ReactLib.createElement('View', { testID: 'accessibility-modal-stub' }),
  };
});

describe('RootLayout onboarding and replay gate (#620 / #623)', () => {
  const mounted: renderer.ReactTestRenderer[] = [];

  const mountRoot = () => {
    const RootLayout = require('../app/_layout').default;
    let tree!: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(<RootLayout />);
    });
    mounted.push(tree);
    return tree;
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockSegments = [];
    mockGlobalSearchParams = {};
    act(() => {
      useConfigStore.getState().clearConfig();
      useConfigStore.getState().setHasHydrated(true);
      useChatStore.setState({ hasHydrated: true });
      useBrowserStore.setState({
        isVisible: false,
        pendingAction: null,
        pendingApproval: null,
      });
      useDeviceSessionStore.getState().resetSession();
    });
  });

  afterEach(() => {
    while (mounted.length > 0) {
      const tree = mounted.pop()!;
      act(() => {
        tree.unmount();
      });
    }
  });

  it('redirects configured users without completed onboarding from chat root to /setup', async () => {
    act(() => {
      useConfigStore.getState().setConnectionMode('server');
      useConfigStore.getState().setConfig('https://saved.vela.local', 'saved-key');
      useConfigStore.getState().setHasCompletedOnboarding(false);
    });
    mockSegments = ['index'];

    const tree = mountRoot();
    await act(async () => {});

    expect(mockReplace).toHaveBeenCalledWith('/setup');
    expect(tree.root.findAll((n) => n.props.testID === 'drawer-root').length).toBe(0);
  });

  it('redirects onboarded users away from /setup to / when not replaying', async () => {
    act(() => {
      useConfigStore.getState().setConnectionMode('server');
      useConfigStore.getState().setConfig('https://saved.vela.local', 'saved-key');
      useConfigStore.getState().setHasCompletedOnboarding(true);
    });
    mockSegments = ['setup'];

    const tree = mountRoot();
    await act(async () => {});

    expect(mockReplace).toHaveBeenCalledWith('/');
    expect(tree.root.findAll((n) => n.props.testID === 'drawer-root').length).toBe(0);
  });

  it('keeps Drawer mounted (with hidden setup screen) when replaying onboarding from Settings', async () => {
    act(() => {
      useConfigStore.getState().setConnectionMode('server');
      useConfigStore.getState().setConfig('https://saved.vela.local', 'saved-key');
      useConfigStore.getState().setHasCompletedOnboarding(true);
      useConfigStore.getState().setIsReplayingOnboarding(true);
    });
    mockSegments = ['setup'];
    mockGlobalSearchParams = { replay: 'true' };

    const tree = mountRoot();
    await act(async () => {});

    expect(mockReplace).not.toHaveBeenCalled();
    expect(tree.root.findAll((n) => n.props.testID === 'drawer-root').length).toBe(1);
    expect(tree.root.findAll((n) => n.props.testID === 'drawer-screen-setup').length).toBe(1);
    expect(tree.root.findAll((n) => n.props.testID === 'slot-root').length).toBe(0);
  });

  it('keeps Drawer mounted without remounting when transitioning from chat to replay onboarding', async () => {
    const RootLayout = require('../app/_layout').default;
    act(() => {
      useConfigStore.getState().setConnectionMode('server');
      useConfigStore.getState().setConfig('https://saved.vela.local', 'saved-key');
      useConfigStore.getState().setHasCompletedOnboarding(true);
    });
    mockSegments = ['index'];

    const tree = mountRoot();
    await act(async () => {});
    const initialDrawer = tree.root.find((n) => n.props.testID === 'drawer-root');

    act(() => {
      useConfigStore.getState().setIsReplayingOnboarding(true);
    });
    mockSegments = ['setup'];
    mockGlobalSearchParams = { replay: 'true' };
    act(() => {
      tree.update(<RootLayout />);
    });
    await act(async () => {});

    const updatedDrawer = tree.root.find((n) => n.props.testID === 'drawer-root');
    expect(updatedDrawer).toBe(initialDrawer);
    expect(tree.root.findAll((n) => n.props.testID === 'drawer-screen-setup').length).toBe(1);
    expect(tree.root.findAll((n) => n.props.testID === 'slot-root').length).toBe(0);
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('does not auto-register push notifications before onboarding completion', async () => {
    const { registerAndPostToken } = require('../utils/pushRegistration');
    act(() => {
      useConfigStore.getState().setConnectionMode('server');
      useConfigStore.getState().setConfig('https://saved.vela.local', 'saved-key');
      useConfigStore.getState().setHasCompletedOnboarding(false);
    });
    mockSegments = ['setup'];

    mountRoot();
    await act(async () => {});
    expect(registerAndPostToken).not.toHaveBeenCalled();
  });

  it('defers WebView, kill switch, and accessibility modal on idle native cold start and latches WebView on headless action', async () => {
    const Notifications = require('expo-notifications');
    const RootLayout = require('../app/_layout').default;
    act(() => {
      useConfigStore.getState().setConnectionMode('server');
      useConfigStore.getState().setConfig('https://saved.vela.local', 'saved-key');
      useConfigStore.getState().setHasCompletedOnboarding(true);
    });
    mockSegments = ['index'];

    const tree = mountRoot();
    await act(async () => {});

    expect(Notifications.setNotificationHandler).toHaveBeenCalledTimes(1);
    expect(tree.root.findAll((n) => n.props.testID === 'webview-stub')).toHaveLength(0);
    expect(tree.root.findAll((n) => n.props.testID === 'floating-kill-switch-stub')).toHaveLength(0);
    expect(tree.root.findAll((n) => n.props.testID === 'accessibility-modal-stub')).toHaveLength(0);

    act(() => {
      useBrowserStore.setState({
        pendingAction: { conversation_id: 'c1', action: 'extract_dom' },
      });
      useDeviceSessionStore.getState().startAgentRun();
      useDeviceSessionStore.getState().setAccessibilityModalVisible(true);
    });
    await act(async () => {});

    expect(tree.root.findAll((n) => n.props.testID === 'webview-stub')).toHaveLength(1);
    expect(tree.root.findAll((n) => n.props.testID === 'floating-kill-switch-stub')).toHaveLength(1);
    expect(tree.root.findAll((n) => n.props.testID === 'accessibility-modal-stub')).toHaveLength(1);

    act(() => {
      useBrowserStore.setState({ pendingAction: null, isVisible: false });
      useDeviceSessionStore.getState().triggerKillSwitch('floating_button');
      useDeviceSessionStore.getState().setAccessibilityModalVisible(false);
    });
    act(() => {
      tree.update(<RootLayout />);
    });
    await act(async () => {});

    expect(tree.root.findAll((n) => n.props.testID === 'webview-stub')).toHaveLength(1);
    expect(tree.root.findAll((n) => n.props.testID === 'floating-kill-switch-stub')).toHaveLength(1);
    expect(tree.root.findAll((n) => n.props.testID === 'accessibility-modal-stub')).toHaveLength(0);
  });

  it('skips notification handler on web while still mounting WebView on /browser and FloatingKillSwitch during active run', async () => {
    const { Platform } = require('react-native');
    const Notifications = require('expo-notifications');
    const originalOS = Platform.OS;
    Platform.OS = 'web';

    try {
      act(() => {
        useConfigStore.getState().setConnectionMode('server');
        useConfigStore.getState().setConfig('https://saved.vela.local', 'saved-key');
        useConfigStore.getState().setHasCompletedOnboarding(true);
        useBrowserStore.setState({ isVisible: true });
        useDeviceSessionStore.getState().startAgentRun();
      });
      mockSegments = ['browser'];

      const tree = mountRoot();
      await act(async () => {});

      expect(Notifications.setNotificationHandler).not.toHaveBeenCalled();
      expect(tree.root.findAll((n) => n.props.testID === 'webview-stub')).toHaveLength(1);
      expect(tree.root.findAll((n) => n.props.testID === 'floating-kill-switch-stub')).toHaveLength(1);
    } finally {
      Platform.OS = originalOS;
    }
  });
});
