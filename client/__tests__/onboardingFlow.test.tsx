import React from 'react';
import renderer, { act } from 'react-test-renderer';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import * as FileSystem from 'expo-file-system/legacy';
import { Platform, ScrollView } from 'react-native';
import { useConfigStore } from '../store/useConfigStore';
import { LOCAL_MODELS, localModelStorageKey } from '../utils/localLlm';

const mockSyncHistoryWithBackend = jest.fn();
jest.setTimeout(15_000);
jest.mock('../utils/history', () => ({
  syncHistoryWithBackend: (...args: any[]) => mockSyncHistoryWithBackend(...args),
}));

const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockBack = jest.fn();
const mockCanGoBack = jest.fn(() => true);
let mockSearchParams: { replay?: string } = {};
let mockFocusCleanups: Array<() => void> = [];

const runMockBlurCleanups = () => {
  const cleanups = mockFocusCleanups.splice(0);
  cleanups.forEach((fn) => fn());
};

jest.mock('expo-router', () => ({
  useRouter: () => ({
    push: mockPush,
    replace: mockReplace,
    back: mockBack,
    canGoBack: mockCanGoBack,
  }),
  useLocalSearchParams: () => mockSearchParams,
  useFocusEffect: (effect: () => void | (() => void)) => {
    const ReactLib = require('react');
    ReactLib.useEffect(() => {
      const cleanup = effect();
      if (typeof cleanup === 'function') {
        mockFocusCleanups.push(cleanup);
        return () => {
          mockFocusCleanups = mockFocusCleanups.filter((c) => c !== cleanup);
          cleanup();
        };
      }
      return undefined;
    }, [effect]);
  },
}));

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));

jest.mock('expo-web-browser', () => ({
  openAuthSessionAsync: jest.fn(async () => ({ type: 'cancel' })),
}));

jest.mock('../utils/pushRegistration', () => ({
  registerAndPostToken: jest.fn(async () => 'ExponentPushToken[test-token]'),
}));

jest.mock('../modules/device-agent', () => ({
  __esModule: true,
  default: {
    getShizukuStatus: jest.fn(async () => null),
    requestShizukuPermission: jest.fn(async () => 'denied'),
  },
}));

jest.mock('../db/client', () => ({
  db: null,
  expoDb: null,
  initializeDatabase: jest.fn(async () => {}),
  default: null,
}));

jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: 'file:///mock-doc-dir/',
  getInfoAsync: jest.fn(async () => ({ exists: false, size: 0 })),
  makeDirectoryAsync: jest.fn(async () => {}),
  deleteAsync: jest.fn(async () => {}),
  getFreeDiskStorageAsync: jest.fn(async () => 20 * 1024 * 1024 * 1024),
  createDownloadResumable: jest.fn(),
}));

jest.mock('../modules/needle', () => ({
  hasNativeLibrary: jest.fn(() => false),
}));

jest.mock('../utils/sha256', () => ({
  hashLocalFileSha256: jest.fn(async () => '4e5042ffdf8aa6edb75f2b13177c124a01f411bc7289f9aa14be16b47acac5bb'),
}));

jest.mock('../utils/ramDetection', () => {
  const actual = jest.requireActual('../utils/ramDetection');
  return {
    ...actual,
    detectRamBytes: jest.fn(async () => 6 * 1024 * 1024 * 1024),
    detectGpuVendor: jest.fn(async () => 'unknown'),
  };
});

describe('Onboarding walkthrough (#620 / #623)', () => {
  const mounted: renderer.ReactTestRenderer[] = [];

  const mount = (el: React.ReactElement) => {
    let tree!: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(el);
    });
    mounted.push(tree);
    return tree;
  };

  const pressText = async (root: renderer.ReactTestInstance, text: string) => {
    const node = root.find(
      (n) => (n.type as unknown) === 'Text' && n.children.includes(text)
    );
    let btn: renderer.ReactTestInstance | null = node;
    while (btn && !btn.props.onPress) {
      btn = btn.parent;
    }
    expect(btn).toBeTruthy();
    await act(async () => {
      await btn!.props.onPress();
    });
  };

  const pressA11y = async (root: renderer.ReactTestInstance, label: string) => {
    const node = root.find((n) => n.props.accessibilityLabel === label);
    let btn: renderer.ReactTestInstance | null = node;
    while (btn && !btn.props.onPress) {
      btn = btn.parent;
    }
    expect(btn).toBeTruthy();
    await act(async () => {
      await btn!.props.onPress();
    });
  };

  const hasText = (root: renderer.ReactTestInstance, text: string): boolean => {
    try {
      root.find(
        (n) =>
          (n.type as unknown) === 'Text' &&
          n.children.some((c) => typeof c === 'string' && c.includes(text))
      );
      return true;
    } catch {
      return false;
    }
  };

  beforeAll(() => {
    require('../app/setup');
    require('../components/onboarding/StepDots');
    require('../components/onboarding/FeatureTour');
    require('../app/settings/index');
    require('../app/settings/about');
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    mockFocusCleanups = [];
    mockSearchParams = {};
    await AsyncStorage.clear();
    act(() => {
      useConfigStore.getState().clearConfig();
    });
    (globalThis as any).fetch = jest.fn();
  });

  afterEach(() => {
    while (mounted.length > 0) {
      const tree = mounted.pop()!;
      act(() => {
        tree.unmount();
      });
    }
  });

  describe('useConfigStore onboarding state & v11 migration', () => {
    it('tracks hasCompletedOnboarding, defaults false, and resets in clearConfig', () => {
      expect(useConfigStore.getState().hasCompletedOnboarding).toBe(false);
      act(() => {
        useConfigStore.getState().setHasCompletedOnboarding(true);
      });
      expect(useConfigStore.getState().hasCompletedOnboarding).toBe(true);
      act(() => {
        useConfigStore.getState().clearConfig();
      });
      expect(useConfigStore.getState().hasCompletedOnboarding).toBe(false);
    });

    it('migrates v10 configured users to hasCompletedOnboarding: true', () => {
      const persistApi = (useConfigStore as any).persist;
      expect(persistApi.getOptions().version).toBe(13);
      const migrate = persistApi.getOptions().migrate;
      const migratedConfigured = migrate({ isConfigured: true, theme: 'berry' }, 10);
      expect(migratedConfigured.hasCompletedOnboarding).toBe(true);

      const migratedFresh = migrate({ isConfigured: false, theme: 'berry' }, 10);
      expect(migratedFresh.hasCompletedOnboarding).toBe(false);

      // v2 -> v11 migration derives connectionMode/isConfigured BEFORE v11 check
      const migratedV2Server = migrate({ isLocalMode: false, apiUrl: 'https://x', apiKey: 'k' }, 2);
      expect(migratedV2Server.hasCompletedOnboarding).toBe(true);
    });

    it('persists pending _v11ReconcileOnboarding until settled and reconciles native SecureStore hydration', async () => {
      const persistApi = (useConfigStore as any).persist;
      const partialize = persistApi.getOptions().partialize;
      const onRehydrateStorage = persistApi.getOptions().onRehydrateStorage;
      const migrate = persistApi.getOptions().migrate;

      const migratedServer = migrate(
        { connectionMode: 'server', apiUrl: 'https://saved.vela.local', apiKey: '' },
        10
      );
      expect(migratedServer._v11ReconcileOnboarding).toBe(true);
      expect(migratedServer.hasCompletedOnboarding).toBe(false);

      const serializedPending = partialize({
        ...useConfigStore.getState(),
        _v11ReconcileOnboarding: true,
      });
      expect(serializedPending._v11ReconcileOnboarding).toBe(true);

      const serializedSettled = partialize({
        ...useConfigStore.getState(),
        _v11ReconcileOnboarding: undefined,
      });
      expect('_v11ReconcileOnboarding' in serializedSettled).toBe(false);

      const originalPlatform = Platform.OS;
      Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
      const secureMock = SecureStore as unknown as { getItemAsync: jest.Mock };
      secureMock.getItemAsync.mockImplementation(async (key: string) =>
        key === 'vela-api-key' ? 'restored-secret-key' : null
      );

      try {
        act(() => {
          useConfigStore.setState({
            apiUrl: 'https://saved.vela.local',
            apiKey: '',
            connectionMode: 'server',
            isConfigured: false,
            hasCompletedOnboarding: false,
            _v11ReconcileOnboarding: true,
          } as any);
        });

        const postRehydrate = onRehydrateStorage();
        await act(async () => {
          postRehydrate(useConfigStore.getState(), undefined);
          await new Promise((r) => setTimeout(r, 20));
        });

        const state = useConfigStore.getState() as any;
        expect(state.isConfigured).toBe(true);
        expect(state.hasCompletedOnboarding).toBe(true);
        expect(state._v11ReconcileOnboarding).toBeUndefined();
      } finally {
        Object.defineProperty(Platform, 'OS', { value: originalPlatform, configurable: true });
      }
    });
  });

  describe('StepDots component', () => {
    it('renders 5 step dots and Step X of 5 accessibility progressbar', () => {
      const { StepDots } = require('../components/onboarding/StepDots');
      const tree = mount(<StepDots currentStep={2} totalSteps={5} />);
      const bar = tree.root.find((n) => n.props.accessibilityRole === 'progressbar');
      expect(bar.props.accessibilityLabel).toBe('Step 2 of 5');
      expect(bar.props.accessibilityValue).toEqual({ min: 1, max: 5, now: 2 });
      expect(hasText(tree.root, 'Step 2 of 5')).toBe(true);
    });
  });

  describe('FeatureTour component', () => {
    it('supports individual card Skip and Skip tour to Done', async () => {
      const { FeatureTour, TOUR_CARDS } = require('../components/onboarding/FeatureTour');
      const onComplete = jest.fn();
      const tree = mount(<FeatureTour onCompleteTour={onComplete} />);

      expect(TOUR_CARDS.length).toBeGreaterThanOrEqual(3);
      expect(hasText(tree.root, TOUR_CARDS[0].title)).toBe(true);
      expect(hasText(tree.root, 'Skip tour')).toBe(true);

      // Skip card 0 individually -> removes card 0 and shows card 1 without completing tour
      await pressA11y(tree.root, `Skip ${TOUR_CARDS[0].title}`);
      expect(onComplete).not.toHaveBeenCalled();
      expect(hasText(tree.root, TOUR_CARDS[1].title)).toBe(true);
      expect(hasText(tree.root, `Card 1 of ${TOUR_CARDS.length - 1}`)).toBe(true);

      // Next advances to card 2
      await pressA11y(tree.root, 'Next feature card');
      expect(hasText(tree.root, `Card 2 of ${TOUR_CARDS.length - 1}`)).toBe(true);

      // Skip tour jumps straight to completion
      await pressText(tree.root, 'Skip tour');
      expect(onComplete).toHaveBeenCalledTimes(1);
    });

    it('syncs card index from web/drag scroll events, completes on Got it or final Skip, and realigns on width change', async () => {
      const { FeatureTour, TOUR_CARDS } = require('../components/onboarding/FeatureTour');
      const onComplete = jest.fn();
      const scrollToSpy = jest
        .spyOn(ScrollView.prototype as unknown as { scrollTo: (...args: any[]) => void }, 'scrollTo')
        .mockImplementation(() => {});

      try {
        const tree = mount(<FeatureTour onCompleteTour={onComplete} />);
        const scrollView = tree.root.find((n) => n.props.horizontal === true);

        act(() => {
          scrollView.props.onScroll?.({ nativeEvent: { contentOffset: { x: 2 * 312 } } });
        });
        expect(hasText(tree.root, `Card 3 of ${TOUR_CARDS.length}`)).toBe(true);

        // Viewport width resize keeps card 3 aligned after slide widths commit
        const viewport = tree.root.find((n) => typeof n.props.onLayout === 'function');
        scrollToSpy.mockClear();
        act(() => {
          viewport.props.onLayout({ nativeEvent: { layout: { width: 360 } } });
        });
        expect(hasText(tree.root, `Card 3 of ${TOUR_CARDS.length}`)).toBe(true);
        expect(scrollToSpy).toHaveBeenCalledWith({ x: 720, y: 0, animated: false });

        // Advance to final card and tap Got it
        await pressA11y(tree.root, 'Next feature card');
        expect(hasText(tree.root, 'Got it')).toBe(true);
        await pressA11y(tree.root, 'Got it');
        expect(onComplete).toHaveBeenCalledTimes(1);

        // Skipping on the final card also completes the tour
        const onCompleteLastSkip = jest.fn();
        const tree2 = mount(<FeatureTour onCompleteTour={onCompleteLastSkip} />);
        const sv2 = tree2.root.find((n) => n.props.horizontal === true);
        act(() => {
          sv2.props.onScrollEndDrag?.({
            nativeEvent: { contentOffset: { x: (TOUR_CARDS.length - 1) * 312 } },
          });
        });
        await pressA11y(tree2.root, `Skip ${TOUR_CARDS[TOUR_CARDS.length - 1].title}`);
        expect(onCompleteLastSkip).toHaveBeenCalledTimes(1);
      } finally {
        scrollToSpy.mockRestore();
      }
    });
  });

  describe('SetupScreen full 5-stage walkthrough & compulsory gates', () => {
    it('runs Welcome -> Connect Server (required) -> Download Local Model (required) -> Feature Tour -> Done', async () => {
      const SetupScreen = require('../app/setup').default;
      const originalPlatform = Platform.OS;
      Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });

      const fsMock = FileSystem as unknown as {
        getInfoAsync: jest.Mock;
        createDownloadResumable: jest.Mock;
      };
      const targetModel = LOCAL_MODELS[1]; // SmolLM 135M
      fsMock.getInfoAsync.mockResolvedValue({ exists: true, size: LOCAL_MODELS[1].sizeBytes ?? 105453984 });
      fsMock.createDownloadResumable.mockImplementation((_url, _uri, _opts, cb) => ({
        downloadAsync: jest.fn(async () => {
          cb?.({ totalBytesWritten: 100, totalBytesExpectedToWrite: 100 });
          return { status: 200 };
        }),
        pauseAsync: jest.fn(async () => {}),
      }));

      try {
        const tree = mount(<SetupScreen />);

        // Stage 1: Welcome
        expect(hasText(tree.root, 'Welcome to Vela')).toBe(true);
        expect(hasText(tree.root, 'Step 1 of 5')).toBe(true);
        await pressText(tree.root, 'Get started');

        // Stage 2: Connect Server (no Skip button)
        expect(hasText(tree.root, 'Step 2 of 5')).toBe(true);
        expect(hasText(tree.root, 'Skip this step')).toBe(false);
        await pressText(tree.root, 'Connect to Server');
        const inputs = tree.root.findAllByType('TextInput' as any);
        act(() => {
          inputs[0].props.onChangeText('https://api.vela.local');
          inputs[1].props.onChangeText('test-key');
        });
        (globalThis as any).fetch = jest.fn().mockResolvedValue({
          ok: true,
          status: 200,
          json: jest.fn().mockResolvedValue([]),
        });
        await pressText(tree.root, 'Connect & Save');
        // Permissions -> Integrations -> Stage 3
        await pressText(tree.root, 'Continue');
        await act(async () => {});
        await pressText(tree.root, 'Continue');
        await act(async () => {});

        // Stage 3: Download Local Model (compulsory on first launch)
        expect(hasText(tree.root, 'Step 3 of 5')).toBe(true);
        const continueBeforeDownload = tree.root.find(
          (n) => n.props.accessibilityLabel === 'Continue to feature tour'
        );
        expect(continueBeforeDownload.props.disabled).toBe(true);

        // Select a compact model and download it
        await pressA11y(tree.root, `Select ${targetModel.name}`);
        await pressA11y(tree.root, `Download ${targetModel.name}`);
        await pressA11y(tree.root, 'Confirm cellular model download');

        const storedFlag = await AsyncStorage.getItem(localModelStorageKey(targetModel.name));
        expect(storedFlag).toBe('true');

        const continueAfterDownload = tree.root.find(
          (n) => n.props.accessibilityLabel === 'Continue to feature tour'
        );
        expect(continueAfterDownload.props.disabled).toBe(false);
        await pressA11y(tree.root, 'Continue to feature tour');

        // Stage 4: Feature Tour
        expect(hasText(tree.root, 'Step 4 of 5')).toBe(true);
        await pressText(tree.root, 'Skip tour');

      // Stage 5: Done
      expect(hasText(tree.root, 'Step 5 of 5')).toBe(true);
      expect(useConfigStore.getState().hasCompletedOnboarding).toBe(false);
      await pressText(tree.root, 'Open Vela Chat');

      expect(useConfigStore.getState().isConfigured).toBe(true);
      expect(useConfigStore.getState().hasCompletedOnboarding).toBe(true);
    } finally {
      Object.defineProperty(Platform, 'OS', { value: originalPlatform, configurable: true });
    }
  }, 15000);

    it('replays from Settings without clearing saved config and allows continuing satisfied steps', async () => {
      const SetupScreen = require('../app/setup').default;
      mockSearchParams = { replay: 'true' };

      act(() => {
        useConfigStore.getState().setConnectionMode('server');
        useConfigStore.getState().setConfig('https://saved.vela.local', 'saved-key');
        useConfigStore.getState().setHasCompletedOnboarding(true);
      });

      const tree = mount(<SetupScreen />);
      expect(hasText(tree.root, 'Welcome to Vela')).toBe(true);
      expect(hasText(tree.root, 'Close')).toBe(true);

      await pressText(tree.root, 'Get started');
      // Satisfied connection step shows current connection and Continue
      expect(hasText(tree.root, 'Current connection')).toBe(true);
      await pressA11y(tree.root, 'Keep current connection and continue');

      // Stage 3 in replay allows Continue without trapping an existing server user
      expect(hasText(tree.root, 'Step 3 of 5')).toBe(true);
      await pressA11y(tree.root, 'Continue to feature tour');

      // Stage 4 -> Done
      await pressText(tree.root, 'Skip tour');
      await pressText(tree.root, 'Finish replay');

      expect(useConfigStore.getState().apiUrl).toBe('https://saved.vela.local');
      expect(useConfigStore.getState().apiKey).toBe('saved-key');
      expect(useConfigStore.getState().hasCompletedOnboarding).toBe(true);
      expect(mockReplace).toHaveBeenCalledWith('/');
    });

    it('keeps localModelName untouched if replay is closed before Continue', async () => {
      const SetupScreen = require('../app/setup').default;
      mockSearchParams = { replay: 'true' };

      act(() => {
        useConfigStore.getState().setConnectionMode('server');
        useConfigStore.getState().setConfig('https://saved.vela.local', 'saved-key');
        useConfigStore.getState().setLocalModelName('DeepSeek-R1 1.5B (GGUF)');
        useConfigStore.getState().setHasCompletedOnboarding(true);
      });

      const tree = mount(<SetupScreen />);
      await pressText(tree.root, 'Get started');
      await pressA11y(tree.root, 'Keep current connection and continue');

      // Select another model in Stage 3, download it in replay, then hit Close instead of Continue
      const fsMock = FileSystem as unknown as {
        getInfoAsync: jest.Mock;
        createDownloadResumable: jest.Mock;
      };
      fsMock.getInfoAsync.mockResolvedValue({ exists: true, size: LOCAL_MODELS[1].sizeBytes ?? 105453984 });
      fsMock.createDownloadResumable.mockImplementation((_url, _uri, _opts, cb) => ({
        downloadAsync: jest.fn(async () => {
          cb?.({ totalBytesWritten: 100, totalBytesExpectedToWrite: 100 });
          return { status: 200 };
        }),
        pauseAsync: jest.fn(async () => {}),
      }));

      await pressA11y(tree.root, `Select ${LOCAL_MODELS[1].name}`);
      await pressA11y(tree.root, `Download ${LOCAL_MODELS[1].name}`);
      await pressA11y(tree.root, 'Confirm cellular model download');
      expect(fsMock.createDownloadResumable).toHaveBeenCalledWith(
        LOCAL_MODELS[1].downloadUrl,
        expect.stringContaining(LOCAL_MODELS[1].filename),
        expect.anything(),
        expect.any(Function)
      );
      expect(useConfigStore.getState().localModelName).toBe('DeepSeek-R1 1.5B (GGUF)');

      await pressA11y(tree.root, 'Close onboarding replay');

      expect(useConfigStore.getState().localModelName).toBe('DeepSeek-R1 1.5B (GGUF)');
    });

    it('enforces selected-model download gating, cellular confirmation, a11y selected state, and Drawer blur cleanup', async () => {
      const SetupScreen = require('../app/setup').default;
      const originalPlatform = Platform.OS;
      Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });

      const fsMock = FileSystem as unknown as {
        getInfoAsync: jest.Mock;
        createDownloadResumable: jest.Mock;
        deleteAsync: jest.Mock;
      };
      const pauseMock = jest.fn(async () => {});
      let resolveDownload!: (v: { status: number }) => void;

      try {
        // First launch: model 0 (Needle .cact) is selected & downloaded on disk, model 1 is NOT
        act(() => {
          useConfigStore.getState().setLocalModelName(LOCAL_MODELS[0].name);
        });
        await AsyncStorage.setItem(localModelStorageKey(LOCAL_MODELS[0].name), 'true');
        await AsyncStorage.setItem(localModelStorageKey(LOCAL_MODELS[0].name) + '_path', 'file:///m0.cact');
        fsMock.getInfoAsync.mockImplementation(async (p: string) =>
          p.includes('m0.cact') || p.includes(LOCAL_MODELS[0].filename)
            ? { exists: true, size: 120 * 1024 * 1024 }
            : { exists: false, size: 0 }
        );
        fsMock.createDownloadResumable.mockImplementation(() => ({
          downloadAsync: jest.fn(
            () =>
              new Promise<{ status: number }>((resolve) => {
                resolveDownload = resolve;
              })
          ),
          pauseAsync: pauseMock,
        }));

        const tree = mount(<SetupScreen />);
        expect(hasText(tree.root, 'Skip to setup')).toBe(false);

        await pressText(tree.root, 'Get started');
        await pressText(tree.root, 'Run Standalone');
        await pressText(tree.root, 'On-Device Local AI');
        await pressText(tree.root, 'Start with Local AI');
        // Still false at permissions (#556 invariant)
        expect(useConfigStore.getState().isConfigured).toBe(false);
        await pressText(tree.root, 'Continue');
        await act(async () => {});
        // Advancing past integrations commits first-launch connection config
        await pressText(tree.root, 'Continue');
        await act(async () => {});
        expect(useConfigStore.getState().isConfigured).toBe(true);
        expect(useConfigStore.getState().hasCompletedOnboarding).toBe(false);

        // Confirm Needle-3 (LOCAL_MODELS[0]) is recognized as downloaded BEFORE selecting undownloaded SmolLM
        const continueWithNeedle = tree.root.find(
          (n) => n.props.accessibilityLabel === 'Continue to feature tour'
        );
        expect(continueWithNeedle.props.disabled).toBe(false);

        // Select non-downloaded model 1 even though model 0 exists on disk -> Continue must be disabled!
        await pressA11y(tree.root, `Select ${LOCAL_MODELS[1].name}`);
        const row1 = tree.root.find((n) => n.props.accessibilityLabel === `Select ${LOCAL_MODELS[1].name}`);
        expect(row1.props.accessibilityState).toEqual({ selected: true, disabled: false });

        const continueWithUndownloaded = tree.root.find(
          (n) => n.props.accessibilityLabel === 'Continue to feature tour'
        );
        expect(continueWithUndownloaded.props.disabled).toBe(true);

        // Default wifiOnlyDownload === true gates Download behind cellular/metered confirmation
        expect(useConfigStore.getState().wifiOnlyDownload).toBe(true);
        await pressA11y(tree.root, `Download ${LOCAL_MODELS[1].name}`);
        expect(fsMock.createDownloadResumable).not.toHaveBeenCalled();
        await pressA11y(tree.root, 'Confirm cellular model download');
        expect(fsMock.createDownloadResumable).toHaveBeenCalledTimes(1);
        expect(useConfigStore.getState().localModelDownloadProgress).toBe(0);

        // "Accept Recommended" must be disabled while a download is active so progress/Cancel stay accurate
        const acceptRecLabel = tree.root.find(
          (n) => n.type === ('Text' as any) && n.children?.includes('Accept Recommended')
        );
        let acceptRecBtn = acceptRecLabel.parent;
        while (acceptRecBtn && acceptRecBtn.props?.disabled === undefined && acceptRecBtn.parent) {
          acceptRecBtn = acceptRecBtn.parent;
        }
        expect(acceptRecBtn?.props.disabled).toBe(true);
        await pressText(tree.root, 'Accept Recommended');
        expect(useConfigStore.getState().localModelName).toBe(LOCAL_MODELS[1].name);

        // Simulate Drawer blur without unmount -> cancels active download, clears progress, resets stage
        await act(async () => {
          runMockBlurCleanups();
          await Promise.resolve();
        });
        expect(pauseMock).toHaveBeenCalledTimes(1);
        expect(useConfigStore.getState().localModelDownloadProgress).toBeNull();
        expect(useConfigStore.getState().isReplayingOnboarding).toBe(false);
        expect(hasText(tree.root, 'Welcome to Vela')).toBe(true);

        resolveDownload?.({ status: 200 });
      } finally {
        Object.defineProperty(Platform, 'OS', { value: originalPlatform, configurable: true });
      }
    });

    it('buffers RecommendationBanner in Replay Stage 2 without mutating store on Close', async () => {
      const SetupScreen = require('../app/setup').default;
      mockSearchParams = { replay: 'true' };
      act(() => {
        useConfigStore.getState().setConnectionMode('server');
        useConfigStore.getState().setConfig('https://saved.vela.local', 'saved-key');
        useConfigStore.getState().setLocalModelName('DeepSeek-R1 1.5B (GGUF)');
        useConfigStore.getState().setHasCompletedOnboarding(true);
      });

      const tree = mount(<SetupScreen />);
      await pressText(tree.root, 'Get started');
      await pressText(tree.root, 'Run Standalone');
      await pressText(tree.root, 'On-Device Local AI');

      // Apply Recommended in Replay Stage 2 -> must NOT mutate useConfigStore before completion
      await pressText(tree.root, 'Accept Recommended');
      expect(useConfigStore.getState().localModelName).toBe('DeepSeek-R1 1.5B (GGUF)');

      await pressA11y(tree.root, 'Close onboarding replay');
      expect(useConfigStore.getState().localModelName).toBe('DeepSeek-R1 1.5B (GGUF)');
    });

    it('requires completed onboarding before enabling replay even if ?replay=true is passed', async () => {
      const SetupScreen = require('../app/setup').default;
      mockSearchParams = { replay: 'true' };
      const originalPlatform = Platform.OS;
      Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });

      try {
        act(() => {
          useConfigStore.getState().setConnectionMode('server');
          useConfigStore.getState().setConfig('https://saved.vela.local', 'saved-key');
          useConfigStore.getState().setHasCompletedOnboarding(false);
        });

        const tree = mount(<SetupScreen />);
        expect(hasText(tree.root, 'Close')).toBe(false);

        await pressText(tree.root, 'Get started');
        await pressA11y(tree.root, 'Keep current connection and continue');
        const continueBtn = tree.root.find(
          (n) => n.props.accessibilityLabel === 'Continue to local model download' || n.props.accessibilityLabel === 'Continue to feature tour'
        );
        expect(continueBtn.props.disabled).toBe(true);
      } finally {
        Object.defineProperty(Platform, 'OS', { value: originalPlatform, configurable: true });
      }
    });

    it('defers server history sync until Finish and invalidates pending Finish on Close', async () => {
      const SetupScreen = require('../app/setup').default;
      const permissionManager = require('../utils/permissionManager');
      const originalPlatform = Platform.OS;
      Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });

      try {
        const tree1 = mount(<SetupScreen />);
        await pressText(tree1.root, 'Get started');
        await pressText(tree1.root, 'Connect to Server');
        const inputs = tree1.root.findAllByType('TextInput' as any);
        act(() => {
          inputs[0].props.onChangeText('https://server-a.local');
          inputs[1].props.onChangeText('key-a');
        });
        (globalThis as any).fetch = jest.fn().mockResolvedValue({
          ok: true,
          status: 200,
          json: jest.fn().mockResolvedValue([]),
        });
        await pressText(tree1.root, 'Connect & Save');
        await pressText(tree1.root, 'Continue');
        await act(async () => {});
        await pressText(tree1.root, 'Continue');
        await act(async () => {});

        // Entering Stage 3 must persist server credentials WITHOUT calling syncHistoryWithBackend yet
        expect(useConfigStore.getState().isConfigured).toBe(true);
        expect(mockSyncHistoryWithBackend).not.toHaveBeenCalled();

        await pressA11y(tree1.root, 'Confirm web runtime');
        await pressA11y(tree1.root, 'Continue to feature tour');
        await pressText(tree1.root, 'Skip tour');
        await pressText(tree1.root, 'Open Vela Chat');
        expect(mockSyncHistoryWithBackend).toHaveBeenCalledTimes(1);

        // Now test pending Finish invalidated when user hits Close in Replay before checkPermission settles
        mockReplace.mockClear();
        mockSearchParams = { replay: 'true' };
        let resolveAccess!: (val: 'granted') => void;
        const accessSpy = jest.spyOn(permissionManager, 'checkPermission').mockImplementation(
          () =>
            new Promise((resolve) => {
              resolveAccess = resolve as any;
            })
        );

        try {
          const tree2 = mount(<SetupScreen />);
          await pressText(tree2.root, 'Get started');
          await pressA11y(tree2.root, 'Keep current connection and continue');
          await pressA11y(tree2.root, 'Continue to feature tour');
          await pressText(tree2.root, 'Skip tour');

          await act(async () => {
            void pressText(tree2.root, 'Finish replay');
            await Promise.resolve();
          });
          await pressA11y(tree2.root, 'Close onboarding replay');
          await act(async () => {
            resolveAccess?.('granted');
            await Promise.resolve();
          });
          expect(mockReplace).not.toHaveBeenCalledWith('/');
        } finally {
          accessSpy.mockRestore();
        }
      } finally {
        Object.defineProperty(Platform, 'OS', { value: originalPlatform, configurable: true });
      }
    });

    it('prevents a delayed cloud SecureStore write from overriding a newer choice after Back', async () => {
      const SetupScreen = require('../app/setup').default;
      const providerModels = require('../utils/providers/models');
      const originalPlatform = Platform.OS;
      Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
      const testConnSpy = jest
        .spyOn(providerModels, 'testProviderConnection')
        .mockResolvedValue({ ok: true, message: 'ok' });
      const secureMock = SecureStore as unknown as { setItemAsync: jest.Mock };
      const origSetItemAsync = secureMock.setItemAsync.getMockImplementation();

      try {
        const tree = mount(<SetupScreen />);
        await pressText(tree.root, 'Get started');
        await pressText(tree.root, 'Run Standalone');

        const apiKeyInput = tree.root.find(
          (n) => n.type === ('TextInput' as any) && String(n.props.placeholder || '').includes('API Key')
        );
        act(() => {
          apiKeyInput.props.onChangeText('gemini-race-key');
        });
        await pressText(tree.root, 'Test & Start');

        // Permissions -> Integrations
        await pressText(tree.root, 'Continue');
        await act(async () => {});

        let resolveCloudKeySave!: () => void;
        secureMock.setItemAsync.mockImplementationOnce(
          () =>
            new Promise<void>((resolve) => {
              resolveCloudKeySave = resolve;
            })
        );

        // Start Stage 2 -> Stage 3 commit, suspending on SecureStore.setItemAsync
        await act(async () => {
          void pressA11y(tree.root, 'Continue to local model download');
          await Promise.resolve();
        });

        // Navigate Back while SecureStore write is still in flight and switch to Local AI
        await pressText(tree.root, '‹ Back');
        await pressText(tree.root, '‹ Back');
        await pressText(tree.root, 'On-Device Local AI');
        await pressText(tree.root, 'Start with Local AI');

        // Resolve the stale cloud key write and verify it neither applies cloud mode nor jumps stage
        await act(async () => {
          resolveCloudKeySave?.();
          await Promise.resolve();
          await Promise.resolve();
        });

        expect(useConfigStore.getState().connectionMode).not.toBe('cloud');
        expect(hasText(tree.root, 'Local AI Model')).toBe(false);

        // Complete Permissions -> Integrations with Local AI and confirm Local AI's pendingTransition was preserved
        await pressText(tree.root, 'Continue');
        await act(async () => {});
        await pressA11y(tree.root, 'Continue to local model download');
        expect(useConfigStore.getState().connectionMode).toBe('local');
        expect(useConfigStore.getState().isConfigured).toBe(true);
      } finally {
        testConnSpy.mockRestore();
        secureMock.setItemAsync.mockImplementation(origSetItemAsync || (async () => {}));
        Object.defineProperty(Platform, 'OS', { value: originalPlatform, configurable: true });
      }
    }, 15000);

    it('waits for native server SecureStore save before Stage 3, cancels Finish on Back, and preserves Stage 3 overrides over Stage 2 rec', async () => {
      const SetupScreen = require('../app/setup').default;
      const permissionManager = require('../utils/permissionManager');
      const originalPlatform = Platform.OS;
      Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
      const secureMock = SecureStore as unknown as { setItemAsync: jest.Mock };
      const origSetItemAsync = secureMock.setItemAsync.getMockImplementation();

      try {
        // 1) Native server SecureStore failure blocks advancing to Stage 3 and stays retryable
        const tree1 = mount(<SetupScreen />);
        await pressText(tree1.root, 'Get started');
        await pressText(tree1.root, 'Connect to Server');
        const inputs = tree1.root.findAllByType('TextInput' as any);
        act(() => {
          inputs[0].props.onChangeText('https://server-secure.local');
          inputs[1].props.onChangeText('secret-key');
        });
        (globalThis as any).fetch = jest.fn().mockResolvedValue({
          ok: true,
          status: 200,
          json: jest.fn().mockResolvedValue([]),
        });
        await pressText(tree1.root, 'Connect & Save');
        await pressText(tree1.root, 'Continue');
        await act(async () => {});

        secureMock.setItemAsync.mockRejectedValueOnce(new Error('Keystore write failed'));
        await pressA11y(tree1.root, 'Continue to local model download');
        expect(hasText(tree1.root, 'Keystore write failed')).toBe(true);
        expect(hasText(tree1.root, 'Step 3 of 5')).toBe(false);

        secureMock.setItemAsync.mockImplementationOnce(async () => {});
        await pressA11y(tree1.root, 'Continue to local model download');
        expect(hasText(tree1.root, 'Step 3 of 5')).toBe(true);
        expect(useConfigStore.getState().isConfigured).toBe(true);

        // 2) Replay: Stage 3 model overrides supersede Stage 2 recommendation, and Back during Finish stops navigation
        mockReplace.mockClear();
        mockSearchParams = { replay: 'true' };
        const altModel = LOCAL_MODELS[1].name;
        act(() => {
          useConfigStore.getState().setDetectedRamBytes(6 * 1024 * 1024 * 1024);
          useConfigStore.getState().setConnectionMode('local');
          useConfigStore.getState().setLocalModelName('DeepSeek-R1 1.5B (GGUF)');
          useConfigStore.getState().setModelOverride(altModel, {
            contextSize: 1024,
            maxTokens: 256,
            gpuBackend: 'cpu',
          });
          useConfigStore.getState().setHasCompletedOnboarding(true);
        });

        let resolveAccess!: (val: 'granted') => void;
        const accessSpy = jest.spyOn(permissionManager, 'checkPermission').mockImplementation(
          () =>
            new Promise((resolve) => {
              resolveAccess = resolve as any;
            })
        );

        try {
          const tree2 = mount(<SetupScreen />);
          await pressText(tree2.root, 'Get started');
          await pressText(tree2.root, 'Run Standalone');
          await pressText(tree2.root, 'On-Device Local AI');
          await pressText(tree2.root, 'Accept Recommended');
          await pressText(tree2.root, 'Start with Local AI');
          await pressText(tree2.root, 'Continue');
          await act(async () => {});
          await pressA11y(tree2.root, 'Continue to local model download');

          await pressA11y(tree2.root, `Select ${altModel}`);
          await pressA11y(tree2.root, 'Continue to feature tour');
          await pressText(tree2.root, 'Skip tour');

          // Tap Finish replay, then hit Back before accessibility check resolves -> must abort Finish
          await act(async () => {
            void pressText(tree2.root, 'Finish replay');
            await Promise.resolve();
          });
          await pressA11y(tree2.root, 'Back to feature tour');
          await act(async () => {
            resolveAccess?.('granted');
            await Promise.resolve();
          });
          expect(mockReplace).not.toHaveBeenCalledWith('/');

          // Complete Replay cleanly from tour -> Done -> Finish
          accessSpy.mockResolvedValue('granted');
          await pressText(tree2.root, 'Skip tour');
          await pressText(tree2.root, 'Finish replay');

          expect(mockReplace).toHaveBeenCalledWith('/');
          const finalCfg = useConfigStore.getState();
          expect(finalCfg.localModelName).toBe(altModel);
          expect(finalCfg.localContextSize).toBe(1024);
          expect(finalCfg.localMaxTokens).toBe(256);
          expect(finalCfg.gpuBackendPreference).toBe('cpu');
        } finally {
          accessSpy.mockRestore();
        }
      } finally {
        secureMock.setItemAsync.mockImplementation(origSetItemAsync || (async () => {}));
        Object.defineProperty(Platform, 'OS', { value: originalPlatform, configurable: true });
      }
    }, 15000);

    it('aligns web preview confirmation with selected model and never cancels foreign downloads on close', async () => {
      const { LocalModelStep } = require('../components/onboarding/LocalModelStep');
      const originalPlatform = Platform.OS;
      const fsMock = FileSystem as unknown as {
        getInfoAsync: jest.Mock;
        deleteAsync: jest.Mock;
      };

      try {
        await AsyncStorage.setItem(localModelStorageKey(LOCAL_MODELS[0].name), 'true');
        await AsyncStorage.setItem(localModelStorageKey(LOCAL_MODELS[0].name) + '_path', 'file:///m0.cact');
        fsMock.getInfoAsync.mockImplementation(async (p: string) =>
          p.includes('m0.cact') ? { exists: true, size: 120 * 1024 * 1024 } : { exists: false, size: 0 }
        );

        Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
        act(() => {
          useConfigStore.getState().setLocalModelName(LOCAL_MODELS[1].name);
        });
        const treeWeb = mount(
          <LocalModelStep
            isReplay={false}
            detectedRamBytes={6 * 1024 * 1024 * 1024}
            gpuVendor="unknown"
            freeStorageBytes={20 * 1024 * 1024 * 1024}
            onContinue={jest.fn()}
          />
        );
        await act(async () => {});
        const continueBtn = treeWeb.root.find((n) => n.props.accessibilityLabel === 'Continue to feature tour');
        expect(continueBtn.props.disabled).toBe(true);
        expect(hasText(treeWeb.root, 'Confirm Web Runtime')).toBe(true);

        // External download started in Settings: unmounting LocalModelStep must NOT delete files or clear progress
        Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
        act(() => {
          useConfigStore.getState().setLocalModelDownloadProgress(42);
        });
        fsMock.deleteAsync.mockClear();
        const treeForeign = mount(
          <LocalModelStep
            isReplay
            detectedRamBytes={6 * 1024 * 1024 * 1024}
            gpuVendor="unknown"
            freeStorageBytes={20 * 1024 * 1024 * 1024}
            onContinue={jest.fn()}
            onBack={jest.fn()}
          />
        );
        await pressA11y(treeForeign.root, 'Back to connection setup');
        act(() => {
          treeForeign.unmount();
        });
        expect(fsMock.deleteAsync).not.toHaveBeenCalled();
        expect(useConfigStore.getState().localModelDownloadProgress).toBe(42);
      } finally {
        act(() => {
          useConfigStore.getState().setLocalModelDownloadProgress(null);
        });
        Object.defineProperty(Platform, 'OS', { value: originalPlatform, configurable: true });
      }
    });
  });

  describe('useModelDownload race & web safety', () => {
    it('prevents restart while async cancel cleanup is still pending and avoids permanent web latch', async () => {
      const { useModelDownload } = require('../hooks/useModelDownload');
      const originalPlatform = Platform.OS;
      const fsMock = FileSystem as unknown as {
        getInfoAsync: jest.Mock;
        createDownloadResumable: jest.Mock;
        deleteAsync: jest.Mock;
      };

      let resolvePause!: () => void;
      const pauseMock = jest.fn(
        () =>
          new Promise<void>((resolve) => {
            resolvePause = resolve;
          })
      );
      fsMock.getInfoAsync.mockResolvedValue({ exists: true, size: LOCAL_MODELS[1].sizeBytes ?? 105453984 });
      fsMock.createDownloadResumable.mockImplementation(() => ({
        downloadAsync: jest.fn(() => new Promise(() => {})),
        pauseAsync: pauseMock,
      }));

      let hookApi!: ReturnType<typeof useModelDownload>;
      function Harness() {
        const isMounted = React.useRef(true);
        hookApi = useModelDownload({ customModels: [], needleHasNative: false, isMounted });
        return null;
      }

      try {
        Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
        mount(<Harness />);
        const onWebError = jest.fn();
        await act(async () => {
          await hookApi.handleDownloadModel({
            modelName: LOCAL_MODELS[1].name,
            suppressAlerts: true,
            onError: onWebError,
          });
        });
        expect(onWebError).toHaveBeenCalledTimes(1);

        // Reuse the SAME mounted hook instance on Android -> web call must NOT have left it latched
        Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });

        await act(async () => {
          void hookApi.handleDownloadModel({
            modelName: LOCAL_MODELS[1].name,
            skipCellularPrompt: true,
            suppressAlerts: true,
          });
          await Promise.resolve();
          await Promise.resolve();
        });
        expect(fsMock.createDownloadResumable).toHaveBeenCalledTimes(1);

        // Shared coordinator prevents a second mounted hook instance from starting a concurrent download
        let secondHookApi!: ReturnType<typeof useModelDownload>;
        function SecondHarness() {
          const isMounted = React.useRef(true);
          secondHookApi = useModelDownload({ customModels: [], needleHasNative: false, isMounted });
          return null;
        }
        mount(<SecondHarness />);
        await act(async () => {
          await secondHookApi.handleDownloadModel({
            modelName: LOCAL_MODELS[1].name,
            skipCellularPrompt: true,
            suppressAlerts: true,
          });
        });
        expect(fsMock.createDownloadResumable).toHaveBeenCalledTimes(1);

        let cancelDone = false;
        let cancelPromise!: Promise<void>;
        await act(async () => {
          cancelPromise = hookApi.handleCancelDownload().then(() => {
            cancelDone = true;
          });
          await Promise.resolve();
        });
        expect(cancelDone).toBe(false);

        // Attempt immediate restart BEFORE pauseAsync settles -> blocked cleanly
        await act(async () => {
          await hookApi.handleDownloadModel({
            modelName: LOCAL_MODELS[1].name,
            skipCellularPrompt: true,
            suppressAlerts: true,
          });
        });
        expect(fsMock.createDownloadResumable).toHaveBeenCalledTimes(1);

        // Let pauseAsync resolve -> cleanup settles and next download can proceed
        await act(async () => {
          resolvePause();
          await cancelPromise;
          await new Promise((r) => setTimeout(r, 10));
        });
        expect(cancelDone).toBe(true);
        expect(useConfigStore.getState().localModelDownloadProgress).toBeNull();

        await act(async () => {
          void hookApi.handleDownloadModel({
            modelName: LOCAL_MODELS[1].name,
            skipCellularPrompt: true,
            suppressAlerts: true,
          });
          await Promise.resolve();
          await Promise.resolve();
        });
        expect(fsMock.createDownloadResumable).toHaveBeenCalledTimes(2);

        // Unowned hook instance (e.g. reopened Settings) cancels the owner's active download
        expect(secondHookApi.canCancelActiveDownload).toBe(true);
        await act(async () => {
          const remoteCancel = secondHookApi.handleCancelDownload();
          await Promise.resolve();
          resolvePause?.();
          await remoteCancel;
          await new Promise((r) => setTimeout(r, 10));
        });
        expect(pauseMock).toHaveBeenCalledTimes(2);
        expect(useConfigStore.getState().localModelDownloadProgress).toBeNull();

        // Successful commit in Hook 1 refreshes Hook 2's downloadedModels
        fsMock.createDownloadResumable.mockImplementationOnce(() => ({
          downloadAsync: jest.fn(async () => ({ status: 200 })),
          pauseAsync: pauseMock,
        }));
        await act(async () => {
          await hookApi.handleDownloadModel({
            modelName: LOCAL_MODELS[1].name,
            skipCellularPrompt: true,
            suppressAlerts: true,
          });
          await new Promise((r) => setTimeout(r, 10));
        });
        expect(secondHookApi.downloadedModels[LOCAL_MODELS[1].name]).toBe(true);

        // Failure-path deleteAsync pending blocks retry until both cancel and deleteAsync finish
        await AsyncStorage.removeItem(localModelStorageKey(LOCAL_MODELS[1].name));
        let deleteStarted = false;
        let resolveDelete!: () => void;
        fsMock.deleteAsync.mockImplementationOnce(() => {
          deleteStarted = true;
          return new Promise<void>((resolve) => {
            resolveDelete = resolve;
          });
        });
        const failingDownload = () => ({
          downloadAsync: jest.fn(async () => {
            throw new Error('Network dropped');
          }),
          pauseAsync: pauseMock,
        });
        fsMock.createDownloadResumable
          .mockImplementationOnce(failingDownload)
          .mockImplementationOnce(failingDownload);
        await act(async () => {
          void hookApi.handleDownloadModel({
            modelName: LOCAL_MODELS[1].name,
            skipCellularPrompt: true,
            suppressAlerts: true,
          });
          await new Promise((r) => setTimeout(r, 10));
        });
        expect(deleteStarted).toBe(true);

        let cancelAfterFailDone = false;
        let cancelAfterFail!: Promise<void>;
        await act(async () => {
          cancelAfterFail = secondHookApi.handleCancelDownload().then(() => {
            cancelAfterFailDone = true;
          });
          await Promise.resolve();
          await Promise.resolve();
        });
        expect(cancelAfterFailDone).toBe(false);

        await act(async () => {
          await hookApi.handleDownloadModel({
            modelName: LOCAL_MODELS[1].name,
            skipCellularPrompt: true,
            suppressAlerts: true,
          });
          expect(fsMock.createDownloadResumable).toHaveBeenCalledTimes(5);
          resolveDelete?.();
          await cancelAfterFail;
        });
        expect(cancelAfterFailDone).toBe(true);

        // Pre-transfer cancel during getFreeDiskStorageAsync must not hit TDZ on cancelPromise
        let resolveDiskCheck!: (bytes: number) => void;
        const fsDiskMock = FileSystem as unknown as { getFreeDiskStorageAsync: jest.Mock };
        const origDiskImpl = fsDiskMock.getFreeDiskStorageAsync.getMockImplementation();
        fsDiskMock.getFreeDiskStorageAsync.mockImplementationOnce(
          () =>
            new Promise<number>((resolve) => {
              resolveDiskCheck = resolve;
            })
        );
        try {
          await act(async () => {
            void hookApi.handleDownloadModel({
              modelName: LOCAL_MODELS[1].name,
              skipCellularPrompt: true,
              suppressAlerts: true,
            });
            await Promise.resolve();
          });
          await act(async () => {
            await hookApi.handleCancelDownload();
          });
          await act(async () => {
            resolveDiskCheck?.(20 * 1024 * 1024 * 1024);
            await Promise.resolve();
          });
          expect(fsMock.createDownloadResumable).toHaveBeenCalledTimes(5);

          fsMock.createDownloadResumable.mockImplementationOnce(() => ({
            downloadAsync: jest.fn(async () => ({ status: 200 })),
            pauseAsync: pauseMock,
          }));
          await act(async () => {
            await hookApi.handleDownloadModel({
              modelName: LOCAL_MODELS[1].name,
              skipCellularPrompt: true,
              suppressAlerts: true,
            });
          });
          expect(fsMock.createDownloadResumable).toHaveBeenCalledTimes(6);
        } finally {
          fsDiskMock.getFreeDiskStorageAsync.mockImplementation(
            origDiskImpl || (async () => 20 * 1024 * 1024 * 1024)
          );
        }
      } finally {
        Object.defineProperty(Platform, 'OS', { value: originalPlatform, configurable: true });
      }
    });
  });

  describe('Settings replay entry points', () => {
    it('renders Replay Onboarding in Settings index and About screen and navigates to /setup?replay=true', async () => {
      const SettingsIndexScreen = require('../app/settings/index').default;
      const AboutScreen = require('../app/settings/about').default;

      const settingsTree = mount(<SettingsIndexScreen />);
      await pressText(settingsTree.root, 'Replay Onboarding');
      expect(mockPush).toHaveBeenCalledWith('/setup?replay=true');

      mockPush.mockClear();
      const aboutTree = mount(<AboutScreen />);
      await pressText(aboutTree.root, 'Replay Onboarding');
      expect(mockPush).toHaveBeenCalledWith('/setup?replay=true');
    });
  });
});
