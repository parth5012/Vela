import React from 'react';
import renderer, { act } from 'react-test-renderer';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system/legacy';
import { Platform } from 'react-native';
import { useConfigStore } from '../store/useConfigStore';
import { LOCAL_MODELS, localModelStorageKey } from '../utils/localLlm';

const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockBack = jest.fn();
const mockCanGoBack = jest.fn(() => true);
let mockSearchParams: { replay?: string } = {};

jest.mock('expo-router', () => ({
  useRouter: () => ({
    push: mockPush,
    replace: mockReplace,
    back: mockBack,
    canGoBack: mockCanGoBack,
  }),
  useLocalSearchParams: () => mockSearchParams,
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
      expect(persistApi.getOptions().version).toBe(11);
      const migrate = persistApi.getOptions().migrate;
      const migratedConfigured = migrate({ isConfigured: true, theme: 'berry' }, 10);
      expect(migratedConfigured.hasCompletedOnboarding).toBe(true);

      const migratedFresh = migrate({ isConfigured: false, theme: 'berry' }, 10);
      expect(migratedFresh.hasCompletedOnboarding).toBe(false);

      // v2 -> v11 migration derives connectionMode/isConfigured BEFORE v11 check
      const migratedV2Server = migrate({ isLocalMode: false, apiUrl: 'https://x', apiKey: 'k' }, 2);
      expect(migratedV2Server.hasCompletedOnboarding).toBe(true);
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
      fsMock.getInfoAsync.mockResolvedValue({ exists: true, size: 120 * 1024 * 1024 });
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
      fsMock.getInfoAsync.mockResolvedValue({ exists: true, size: 120 * 1024 * 1024 });
      fsMock.createDownloadResumable.mockImplementation((_url, _uri, _opts, cb) => ({
        downloadAsync: jest.fn(async () => {
          cb?.({ totalBytesWritten: 100, totalBytesExpectedToWrite: 100 });
          return { status: 200 };
        }),
        pauseAsync: jest.fn(async () => {}),
      }));

      await pressA11y(tree.root, `Select ${LOCAL_MODELS[1].name}`);
      await pressA11y(tree.root, `Download ${LOCAL_MODELS[1].name}`);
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
