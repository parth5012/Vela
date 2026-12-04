import React, { useState, useRef, useEffect, useCallback } from 'react';
import Svg, { Path, Rect } from 'react-native-svg';
import * as ExpoRouter from 'expo-router';
import {
  View,
  Text,
  TextInput,
  Pressable,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  TouchableWithoutFeedback,
  Keyboard,
  ScrollView,
  Animated,
  Linking,
} from 'react-native';
import * as WebBrowser from 'expo-web-browser';
import * as FileSystem from 'expo-file-system/legacy';
import { DURATIONS, EASING } from '../utils/motion';
import { useReducedMotion } from '../hooks/useReducedMotion';
import {
  useConfigStore,
  selectIsRecommendationApplied,
  ProviderSlug,
  DEFAULT_CLOUD_PROVIDERS,
} from '../store/useConfigStore';
import { syncHistoryWithBackend } from '../utils/history';
import { BACKEND_HEALTH_TIMEOUT_MS } from '../utils/healthProbe';
import { testProviderConnection } from '../utils/providers/models';
import {
  requestPermission,
  checkPermission,
  getRationale,
  type PermissionStatus,
} from '../utils/permissionManager';
import type { RequestablePermission } from '../utils/setupPermissions';
import { registerAndPostToken } from '../utils/pushRegistration';
import AccessibilityGuide from '../components/ui/AccessibilityGuide';
import { DeviceCapabilityCard } from '../components/ui/DeviceCapabilityCard';
import { RecommendationBanner } from '../components/ui/RecommendationBanner';
import {
  detectRamBytes,
  detectGpuVendor,
  getOptimalSettingsForRam,
  type GpuVendor,
} from '../utils/ramDetection';
import { styles } from '../styles/setupStyles';
import DeviceAgentNative from '../modules/device-agent';
import {
  deriveShizukuState,
  describeShizukuState,
  type ShizukuStatus,
} from '../utils/shizuku';
import { useGoogleAuthStore } from '../store/useGoogleAuthStore';
import { parseOAuthCallbackUrl } from '../utils/oauthCallback';
import { StepDots } from '../components/onboarding/StepDots';
import { LocalModelStep } from '../components/onboarding/LocalModelStep';
import { FeatureTour } from '../components/onboarding/FeatureTour';

type WalkthroughStage = 'welcome' | 'connect' | 'local_model' | 'tour' | 'done';
type SetupStep = 'fork' | 'server' | 'standalone' | 'permissions' | 'integrations';
type StandaloneSubtype = 'cloud' | 'local';

const STAGE_NUMBERS: Record<WalkthroughStage, number> = {
  welcome: 1,
  connect: 2,
  local_model: 3,
  tour: 4,
  done: 5,
};

// #556: the wizard asks notifications, camera and microphone as INDEPENDENT
// OS dialogs (each individually skippable, never blocking, no cascade), in
// this order. Accessibility is offered through AccessibilityGuide instead.
// The requestable keys come from utils/setupPermissions (single source).
const REQUESTABLE_ROWS: {
  perm: RequestablePermission;
  label: string;
  icon: string;
}[] = [
  { perm: 'notifications', label: 'Notifications', icon: 'N' },
  { perm: 'camera', label: 'Camera', icon: 'C' },
  { perm: 'microphone', label: 'Microphone', icon: 'M' },
];

const CLOUD_OPTIONS: { slug: ProviderSlug; label: string }[] = [
  { slug: 'gemini', label: 'Gemini' },
  { slug: 'openai', label: 'OpenAI' },
  { slug: 'anthropic', label: 'Anthropic' },
  { slug: 'groq', label: 'Groq' },
  { slug: 'openrouter', label: 'OpenRouter' },
  { slug: 'custom', label: 'Custom' },
];

// WF-447-06: the setup steps are ordered as the feeling curve (see
// docs/FEELING-CURVE.md). fork = Recognition (what Vela is, one decision);
// the server/standalone forms = Tension (the effort of credentials); the
// permissions step (#556) keeps the Tension→Turn handoff honest — optional,
// individually skippable asks instead of a silent prompt; the verify success
// lines = Turn (effort converts into "Opening your chat."); the chat screen's
// empty state = Substance; the first send = Commitment.
const CONNECT_HEADER_TEXTS: Record<SetupStep, { title: string; subtitle: string }> = {
  fork: {
    title: 'Connect Your Assistant',
    subtitle: 'Choose how Vela should run on this device. This step is required.',
  },
  server: {
    title: 'Connect to Server',
    subtitle: 'Enter your self-hosted Vela address and key. Vela verifies them before continuing.',
  },
  standalone: {
    title: 'Run Standalone',
    subtitle: 'No backend needed. Bring a Cloud API key or run a model on this device.',
  },
  permissions: {
    title: 'Set Up Permissions',
    subtitle: 'Vela asks only for what it needs. Each one is optional. Skip any and finish anytime.',
  },
  integrations: {
    title: 'Connect Integrations',
    subtitle: 'Optional extras. Each one is skippable. Connect now or finish later from Settings.',
  },
};

// WF-447-06: the fork cards arrive as one staggered gesture. DURATIONS.stagger
// (left unapplied by WF-447-04, landed here by ticket) offsets the arrivals;
// transform/opacity only on the native driver, reveal duration, one easing
// curve. Reduced motion keeps the fade and drops the travel.
const forkCardMotion = (value: Animated.Value, reduceMotion: boolean) => [
  { opacity: value },
  {
    transform: [
      {
        translateY: reduceMotion
          ? 0
          : value.interpolate({ inputRange: [0, 1], outputRange: [12, 0] }),
      },
    ],
  },
];

const useSafeFocusEffect: typeof ExpoRouter.useFocusEffect =
  typeof ExpoRouter.useFocusEffect === 'function'
    ? ExpoRouter.useFocusEffect
    : ((effect) => {
        useEffect(() => {
          const cleanup = effect();
          return typeof cleanup === 'function' ? cleanup : undefined;
        }, [effect]);
      });

export default function SetupScreen() {
  const router = ExpoRouter.useRouter();
  const params = ExpoRouter.useLocalSearchParams<{ replay?: string }>();
  const isConfigured = useConfigStore((state) => state.isConfigured);
  const hasCompletedOnboarding = useConfigStore((state) => state.hasCompletedOnboarding);
  const storeReplaying = useConfigStore((state) => state.isReplayingOnboarding);
  const setIsReplayingOnboarding = useConfigStore((state) => state.setIsReplayingOnboarding);
  const isReplay = (storeReplaying || params?.replay === 'true') && isConfigured && hasCompletedOnboarding;

  const [stage, setStage] = useState<WalkthroughStage>('welcome');
  const [step, setStep] = useState<SetupStep>('fork');
  const [standaloneSubtype, setStandaloneSubtype] = useState<StandaloneSubtype>('cloud');
  // #557: which connection path the wizard took, so the integrations step
  // knows whether to show the Google Workspace (server-only) row.
  const [wizardMode, setWizardMode] = useState<'server' | 'cloud' | 'local' | null>(null);
  const [localRecDraftApplied, setLocalRecDraftApplied] = useState(false);
  const [sessionKey, setSessionKey] = useState(0);
  const [isScreenFocused, setIsScreenFocused] = useState(true);

  // Server state
  const [apiUrl, setApiUrl] = useState('');
  const [apiKey, setApiKey] = useState('');

  // Standalone cloud state
  const [cloudProvider, setCloudProvider] = useState<ProviderSlug>('gemini');
  const [cloudKey, setCloudKey] = useState('');
  const [cloudModel, setCloudModel] = useState(DEFAULT_CLOUD_PROVIDERS.gemini.model);
  const [customBaseUrl, setCustomBaseUrl] = useState('');

  // Status state
  const [isTesting, setIsTesting] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(false);

  // #556: permissions step state. Outcomes are persisted to the config store
  // via setOSPermission so the chat banner ("finish setup later") can derive
  // from them. `pendingTransition` holds the connection finalize step until
  // the user finishes the permissions step.
  const [permStatuses, setPermStatuses] = useState<
    Record<RequestablePermission, PermissionStatus>
  >({
    notifications: 'undetermined',
    camera: 'undetermined',
    microphone: 'undetermined',
  });
  const [guideVisible, setGuideVisible] = useState(false);
  const pendingTransition = useRef<((isCurrent?: () => boolean) => void | Promise<void>) | null>(null);
  // The 90s health check must be cancelled if the user leaves the server step;
  // otherwise a late response can overwrite a Local AI choice made meanwhile.
  const serverAttempt = useRef<AbortController | null>(null);
  const cloudAttempt = useRef(0);
  const finishAttemptRef = useRef(0);
  const stageCommitAttemptRef = useRef(0);
  const isAdvancingStageRef = useRef(false);
  const stage3ChosenModelRef = useRef<string | null>(null);
  const stage3SupersededStage2RecRef = useRef(false);
  const [isFinishing, setIsFinishing] = useState(false);
  const isFinishingRef = useRef(false);

  const clearPendingStepTimer = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const invalidateFinish = useCallback(() => {
    finishAttemptRef.current += 1;
    isFinishingRef.current = false;
    if (isMounted.current) {
      setIsFinishing(false);
    }
  }, []);

  const invalidateStageCommit = useCallback(() => {
    stageCommitAttemptRef.current += 1;
    isAdvancingStageRef.current = false;
  }, []);

  const cancelPendingConnectionWork = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (serverAttempt.current) {
      serverAttempt.current.abort();
      serverAttempt.current = null;
    }
    cloudAttempt.current += 1;
    invalidateStageCommit();
  }, [invalidateStageCommit]);

  // #557: Google Workspace integration row state (server mode only).
  const [googleStatus, setGoogleStatus] = useState<'unknown' | 'checking' | 'connected' | 'not_connected'>('checking');
  const [googleSigningIn, setGoogleSigningIn] = useState(false);
  const [googleError, setGoogleError] = useState<string | null>(null);

  // #557: Shizuku integration row state (all modes).
  const [shizukuStatus, setShizukuStatus] = useState<ShizukuStatus | null>(null);
  const [shizukuChecking, setShizukuChecking] = useState(false);
  const [shizukuRequesting, setShizukuRequesting] = useState(false);
  const [shizukuRequestResult, setShizukuRequestResult] = useState<string | null>(null);

  const isMounted = useRef(true);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const detectedRamBytes = useConfigStore((s) => s.detectedRamBytes);
  const setDetectedRamBytes = useConfigStore((s) => s.setDetectedRamBytes);
  const isRecommendationApplied = useConfigStore(selectIsRecommendationApplied);
  const gpuBackendPreference = useConfigStore((s) => s.gpuBackendPreference);
  const acceptRecommendedConfig = useConfigStore((s) => s.acceptRecommendedConfig);
  const [setupGpuVendor, setSetupGpuVendor] = useState<GpuVendor | null>(null);
  const [setupFreeStorageBytes, setSetupFreeStorageBytes] = useState<number | null>(null);

  useEffect(() => {
    if (detectedRamBytes === null) {
      detectRamBytes({ allowEmulator: __DEV__ || Platform.OS === 'web' })
        .then((bytes) => {
          if (isMounted.current) {
            setDetectedRamBytes(bytes);
          }
        })
        .catch(() => {
          if (isMounted.current) {
            setDetectedRamBytes(0);
          }
        });
    }
  }, [detectedRamBytes, setDetectedRamBytes]);

  useEffect(() => {
    detectGpuVendor()
      .then((vendor) => {
        if (isMounted.current) {
          setSetupGpuVendor(vendor);
        }
      })
      .catch(() => {
        if (isMounted.current) {
          setSetupGpuVendor('unknown');
        }
      });
    if (typeof FileSystem?.getFreeDiskStorageAsync === 'function') {
      FileSystem.getFreeDiskStorageAsync()
        .then((bytes) => {
          if (isMounted.current && typeof bytes === 'number' && Number.isFinite(bytes) && bytes > 0) {
            setSetupFreeStorageBytes(bytes);
          }
        })
        .catch(() => {});
    }
  }, []);

  const handleApplyLocalRecommendation = () => {
    if (typeof detectedRamBytes === 'number' && Number.isFinite(detectedRamBytes) && detectedRamBytes > 0) {
      setLocalRecDraftApplied(true);
    }
  };

  // WF-447-06: one staggered arrival for the fork cards (the Recognition beat).
  // The group resets each time the fork step mounts so returning via Back
  // replays the same gesture.
  const reduceMotion = useReducedMotion();
  const forkEntrances = useRef([new Animated.Value(0), new Animated.Value(0)]).current;

  useEffect(() => {
    if (stage !== 'connect' || step !== 'fork') return;
    if (reduceMotion) {
      forkEntrances.forEach((value) => value.setValue(1));
      return;
    }
    forkEntrances.forEach((value) => value.setValue(0));
    Animated.stagger(
      DURATIONS.stagger,
      forkEntrances.map((value) =>
        Animated.timing(value, {
          toValue: 1,
          duration: DURATIONS.reveal,
          easing: EASING.out,
          useNativeDriver: true,
        })
      )
    ).start();
  }, [stage, step, reduceMotion, forkEntrances]);

  useSafeFocusEffect(
    useCallback(() => {
      setIsScreenFocused(true);
      return () => {
        invalidateFinish();
        cancelPendingConnectionWork();
        pendingTransition.current = null;
        stage3ChosenModelRef.current = null;
        stage3SupersededStage2RecRef.current = false;
        setLocalRecDraftApplied(false);
        useConfigStore.getState().setIsReplayingOnboarding(false);
        setStage('welcome');
        setStep('fork');
        setWizardMode(null);
        setIsTesting(false);
        setError('');
        setSuccess(false);
        setIsScreenFocused(false);
        setSessionKey((k) => k + 1);
      };
    }, [cancelPendingConnectionWork, invalidateFinish])
  );

  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
      invalidateFinish();
      cancelPendingConnectionWork();
      pendingTransition.current = null;
      stage3ChosenModelRef.current = null;
      stage3SupersededStage2RecRef.current = false;
      useConfigStore.getState().setIsReplayingOnboarding(false);
    };
  }, [cancelPendingConnectionWork, invalidateFinish]);

  const connectionMode = useConfigStore((state) => state.connectionMode);
  const savedApiUrl = useConfigStore((state) => state.apiUrl);
  const activeCloudProvider = useConfigStore((state) => state.activeCloudProvider);
  const setConfig = useConfigStore((state) => state.setConfig);
  const setConnectionMode = useConfigStore((state) => state.setConnectionMode);
  const setActiveCloudProvider = useConfigStore((state) => state.setActiveCloudProvider);
  const setCloudProviderConfig = useConfigStore((state) => state.setCloudProviderConfig);
  const setCloudApiKey = useConfigStore((state) => state.setCloudApiKey);
  const localModelName = useConfigStore((state) => state.localModelName);
  const setOSPermission = useConfigStore((state) => state.setOSPermission);
  const setHasCompletedOnboarding = useConfigStore((state) => state.setHasCompletedOnboarding);

  const handleSelectProvider = (slug: ProviderSlug) => {
    setCloudProvider(slug);
    setCloudModel(DEFAULT_CLOUD_PROVIDERS[slug].model);
    setCloudKey('');
    if (slug !== 'custom') {
      setCustomBaseUrl('');
    }
    setError('');
    setSuccess(false);
  };

  const handleConnectServer = async () => {
    Keyboard.dismiss();

    if (!apiUrl.trim()) {
      if (isMounted.current) setError('API URL is required');
      return;
    }
    if (!apiKey.trim()) {
      if (isMounted.current) setError('API Key is required');
      return;
    }

    clearPendingStepTimer();
    setSuccess(false);

    let formattedUrl = apiUrl.trim();
    if (!/^https?:\/\//i.test(formattedUrl)) {
      formattedUrl = 'https://' + formattedUrl;
    }
    formattedUrl = formattedUrl.replace(/\/+$/, '');

    const controller = new AbortController();
    serverAttempt.current = controller;
    const timeoutId = setTimeout(() => controller.abort(), BACKEND_HEALTH_TIMEOUT_MS);

    try {
      if (isMounted.current) {
        setIsTesting(true);
        setError('');
      }

      const response = await fetch(`${formattedUrl}/health`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey.trim()}`,
          Accept: 'application/json',
        },
        signal: controller.signal,
      });

      clearTimeout(timeoutId);
      // User may have gone Back, closed Replay, or unmounted during the cold start.
      if (!isMounted.current || serverAttempt.current !== controller) return;

      if (response.ok) {
        if (isMounted.current) {
          setIsTesting(false);
          setSuccess(true);
          setError('');
          setWizardMode('server');
        }

        const transition = async (isCurrent?: () => boolean) => {
          await useConfigStore.getState().saveServerConfig(formattedUrl, apiKey.trim());
          // Back or a newer connection choice may have invalidated this save while SecureStore was awaiting.
          if ((isCurrent && !isCurrent()) || pendingTransition.current !== transition || !isMounted.current) {
            return;
          }
          setConnectionMode('server');
        };

        // #556: don't finalize yet — the permissions step runs before the
        // chat, and Finish applies the transition.
        invalidateStageCommit();
        pendingTransition.current = transition;
        if (process.env.NODE_ENV === 'test') {
          setStep('permissions');
        } else {
          timerRef.current = setTimeout(() => setStep('permissions'), 1500);
        }
        return;
      } else {
        if (isMounted.current) {
          setError(`Failed to connect. Server returned status: ${response.status}`);
        }
      }
    } catch (err: any) {
      clearTimeout(timeoutId);
      if (serverAttempt.current !== controller) return;
      if (isMounted.current) {
        if (err.name === 'AbortError') {
          setError('Connection timed out. The server may still be waking up; please try again.');
        } else {
          setError(err.message || 'Failed to connect. Please check URL and credentials.');
        }
      }
    } finally {
      if (serverAttempt.current === controller) serverAttempt.current = null;
      if (isMounted.current) {
        setIsTesting(false);
      }
    }
  };

  const handleConnectCloud = async () => {
    Keyboard.dismiss();

    if (!cloudKey.trim()) {
      if (isMounted.current) setError('API key is required for cloud mode');
      return;
    }

    clearPendingStepTimer();
    setSuccess(false);
    const attemptId = ++cloudAttempt.current;

    let normalizedBaseUrl = customBaseUrl.trim();
    if (cloudProvider === 'custom') {
      if (!normalizedBaseUrl) {
        if (isMounted.current) setError('Base URL is required for custom provider');
        return;
      }
      if (!/^https?:\/\//i.test(normalizedBaseUrl)) {
        normalizedBaseUrl = `https://${normalizedBaseUrl}`;
      }
      normalizedBaseUrl = normalizedBaseUrl.replace(/\/+$/, '');

      if (!cloudModel.trim()) {
        if (isMounted.current) setError('Model name is required for custom provider');
        return;
      }
    }

    try {
      if (isMounted.current) {
        setIsTesting(true);
        setError('');
      }

      const testResult = await testProviderConnection(
        cloudProvider,
        cloudKey.trim(),
        cloudModel.trim(),
        normalizedBaseUrl
      );

      if (cloudAttempt.current !== attemptId || !isMounted.current) return;

      if (!testResult.ok) {
        if (isMounted.current) {
          setError(testResult.message || 'Connection test failed');
          setIsTesting(false);
        }
        return;
      }

      if (isMounted.current) {
        setIsTesting(false);
        setSuccess(true);
        setError('');
        setWizardMode('cloud');
      }

      const transition = async (isCurrent?: () => boolean) => {
        await setCloudApiKey(cloudProvider, cloudKey.trim());
        // Back or a newer connection choice may have invalidated this save while SecureStore was awaiting.
        if ((isCurrent && !isCurrent()) || pendingTransition.current !== transition || !isMounted.current) {
          return;
        }
        setCloudProviderConfig(cloudProvider, {
          model: cloudModel.trim() || DEFAULT_CLOUD_PROVIDERS[cloudProvider].model,
          baseUrl: cloudProvider === 'custom' ? normalizedBaseUrl : undefined,
        });
        setActiveCloudProvider(cloudProvider);
        setConnectionMode('cloud');
      };

      // #556: don't finalize yet — the permissions step runs before the
      // chat, and Finish applies the transition.
      invalidateStageCommit();
      pendingTransition.current = transition;
      if (process.env.NODE_ENV === 'test') {
        setStep('permissions');
      } else {
        timerRef.current = setTimeout(() => setStep('permissions'), 1200);
      }
    } catch (err: any) {
      if (isMounted.current) {
        setError(err.message || 'Failed to connect to cloud provider.');
      }
    } finally {
      if (isMounted.current && cloudAttempt.current === attemptId) {
        setIsTesting(false);
      }
    }
  };

  const handleConnectLocal = () => {
    // #556: don't finalize yet — the permissions step runs before the chat.
    const recApplied = localRecDraftApplied;
    invalidateStageCommit();
    stage3SupersededStage2RecRef.current = false;
    setWizardMode('local');
    pendingTransition.current = () => {
      if (recApplied && !stage3SupersededStage2RecRef.current) {
        acceptRecommendedConfig();
      }
      setConnectionMode('local');
    };
    setStep('permissions');
  };

  // #556: fire ONE OS dialog for this permission (independent, no cascade).
  const handleRequestPermission = async (perm: RequestablePermission) => {
    const status = await requestPermission(perm);
    setPermStatuses((prev) => ({ ...prev, [perm]: status }));
    setOSPermission(perm, status);
  };

  // #556: "Not now" skips just this one — persist the current OS state
  // (honest 'undetermined' when never asked) without firing a dialog.
  const handleSkipPermission = async (perm: RequestablePermission) => {
    const status = await checkPermission(perm);
    setPermStatuses((prev) => ({ ...prev, [perm]: status }));
    setOSPermission(perm, status);
  };

  // #557: when the integrations step mounts, refresh live status for the
  // rows shown in this mode. Never throws — failures just show "not connected".
  useEffect(() => {
    if (step !== 'integrations') return;
    let cancelled = false;

    const checkGoogle = async () => {
      if (wizardMode !== 'server') return;
      const effectiveApiUrl = apiUrl.trim() || useConfigStore.getState().apiUrl;
      const effectiveApiKey = apiKey.trim() || useConfigStore.getState().apiKey;
      if (!effectiveApiUrl || !effectiveApiKey) {
        if (!cancelled) setGoogleStatus('not_connected');
        return;
      }
      if (!cancelled) setGoogleStatus('checking');
      try {
        const base = effectiveApiUrl.replace(/\/+$/, '');
        const res = await fetch(`${base}/oauth/token/status`, {
          headers: { Authorization: `Bearer ${effectiveApiKey.trim()}` },
        });
        if (cancelled) return;
        if (res.ok) {
          const data = await res.json();
          setGoogleStatus(data.connected === true ? 'connected' : 'not_connected');
          useGoogleAuthStore.getState().setBackendConnected(data.connected === true);
          if (data.connected && data.user) {
            useGoogleAuthStore.getState().setUser({
              name: data.user.name || 'Google User',
              email: data.user.email || '',
              picture: data.user.picture || undefined,
            });
          }
        } else {
          setGoogleStatus('not_connected');
        }
      } catch {
        if (!cancelled) setGoogleStatus('not_connected');
      }
    };

    const checkShizuku = async () => {
      if (!cancelled) setShizukuChecking(true);
      try {
        const native = DeviceAgentNative as any;
        if (native && typeof native.getShizukuStatus === 'function') {
          const status = await native.getShizukuStatus();
          if (!cancelled) setShizukuStatus(status ?? null);
        } else {
          if (!cancelled) setShizukuStatus(null);
        }
      } catch {
        if (!cancelled) setShizukuStatus(null);
      } finally {
        if (!cancelled) setShizukuChecking(false);
      }
    };

    void checkGoogle();
    void checkShizuku();

    return () => {
      cancelled = true;
    };
  }, [step, wizardMode]);

  const handleConnectGoogle = async () => {
    const effectiveApiUrl = apiUrl.trim() || useConfigStore.getState().apiUrl;
    const effectiveApiKey = apiKey.trim() || useConfigStore.getState().apiKey;
    if (!effectiveApiUrl) {
      setGoogleError('Server URL is not configured.');
      return;
    }
    setGoogleSigningIn(true);
    setGoogleError(null);
    try {
      const redirectUri = 'vela-client://oauth/callback';
      const base = effectiveApiUrl.replace(/\/+$/, '');
      const startRes = await fetch(`${base}/oauth/google/authorize/start`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(effectiveApiKey ? { Authorization: `Bearer ${effectiveApiKey.trim()}` } : {}),
        },
        body: JSON.stringify({ redirect_uri: redirectUri }),
      });
      if (!startRes.ok) {
        throw new Error(`Failed to initialize OAuth session (${startRes.status})`);
      }
      const startData = await startRes.json();
      const authUrl = `${base}${startData.authorize_url.startsWith('/') ? '' : '/'}${startData.authorize_url}`;
      const result = await WebBrowser.openAuthSessionAsync(authUrl, redirectUri);
      if (result.type === 'success' && result.url) {
        // Parse the backend's verdict from the redirect URL (canonical flow).
        const callback = parseOAuthCallbackUrl(result.url);
        if (callback.status === 'error') {
          setGoogleError(callback.message || 'Google sign-in failed.');
          setGoogleStatus('not_connected');
        } else {
          // Poll briefly to confirm connection (canonical pattern, bounded).
          for (let i = 0; i < 5; i++) {
            try {
              const res = await fetch(`${base}/oauth/token/status`, {
                headers: { Authorization: `Bearer ${(effectiveApiKey || '').trim()}` },
              });
              if (res.ok) {
                const data = await res.json();
                if (data.connected === true) {
                  setGoogleStatus('connected');
                  useGoogleAuthStore.getState().setBackendConnected(true);
                  if (data.user) {
                    useGoogleAuthStore.getState().setUser({
                      name: data.user.name || 'Google User',
                      email: data.user.email || '',
                      picture: data.user.picture || undefined,
                    });
                  }
                  if (data.access_token) {
                    useGoogleAuthStore.getState().setTokens({
                      accessToken: data.access_token,
                      refreshToken: data.refresh_token,
                      idToken: data.id_token,
                      expiresAt: data.expires_at ? new Date(data.expires_at).getTime() : 0,
                    });
                  }
                  break;
                }
                setGoogleStatus('not_connected');
              }
            } catch {
              setGoogleStatus('not_connected');
            }
            await new Promise((r) => setTimeout(r, 1500));
          }
        }
      } else if (result.type === 'cancel') {
        setGoogleError('Google sign-in was cancelled.');
      } else if (result.type === 'dismiss') {
        setGoogleError('Google sign-in was dismissed.');
      }
    } catch (err: any) {
      setGoogleError(err?.message || 'Google sign-in failed.');
    } finally {
      setGoogleSigningIn(false);
    }
  };

  const handleRecheckShizuku = async () => {
    setShizukuChecking(true);
    setShizukuRequestResult(null);
    try {
      const native = DeviceAgentNative as any;
      if (native && typeof native.getShizukuStatus === 'function') {
        const status = await native.getShizukuStatus();
        setShizukuStatus(status ?? null);
      } else {
        setShizukuStatus(null);
      }
    } catch {
      setShizukuStatus(null);
    } finally {
      setShizukuChecking(false);
    }
  };

  const handleRequestShizuku = async () => {
    setShizukuRequesting(true);
    setShizukuRequestResult(null);
    try {
      const native = DeviceAgentNative as any;
      if (native && typeof native.requestShizukuPermission === 'function') {
        const result = await native.requestShizukuPermission();
        setShizukuRequestResult(String(result ?? 'requested'));
      } else {
        setShizukuRequestResult('Unavailable in this build.');
      }
    } catch (err: any) {
      setShizukuRequestResult(err?.message || 'Request failed.');
    } finally {
      setShizukuRequesting(false);
    }
    await handleRecheckShizuku();
  };

  const commitPendingTransition = async (isAttemptStillActive: () => boolean): Promise<boolean> => {
    const transition = pendingTransition.current;
    if (!transition) return true;
    const isCurrent = () =>
      isAttemptStillActive() && pendingTransition.current === transition && isMounted.current;
    try {
      await transition(isCurrent);
    } catch (err: any) {
      if (!isCurrent()) return false;
      setError(err?.message || 'Failed to save credentials');
      return false;
    }
    if (!isCurrent()) return false;
    if (useConfigStore.getState().isConfigured) {
      pendingTransition.current = null;
      return true;
    }
    setError('Connection configuration is incomplete. Please go back and try again.');
    return false;
  };

  // #556: Finish finalizes the stashed connection transition, then — when the
  // wizard's notification ask was granted — runs push registration from the
  // wizard path. The silent post-setup prompt in _layout.tsx no longer
  // requests the dialog, so this is the single canonical request point.
  // NEVER blocks: Finish is available no matter what was skipped or denied.
  const handleFinishSetup = async () => {
    if (isFinishingRef.current) return;
    isFinishingRef.current = true;
    const attempt = ++finishAttemptRef.current;
    if (isMounted.current) {
      setIsFinishing(true);
      setError('');
    }
    try {
      // Persist the accessibility outcome too — it is guide-only (granted in
      // system Settings), so the wizard re-checks on finish to keep the chat
      // banner invariant wizard-owned.
      try {
        const accessibilityStatus = await checkPermission('accessibility');
        if (finishAttemptRef.current !== attempt || !isMounted.current) return;
        setOSPermission('accessibility', accessibilityStatus);
      } catch {
        // ignore — the _layout polling effect records the OS state as fallback
      }
      if (finishAttemptRef.current !== attempt || !isMounted.current) return;

      if (!(await commitPendingTransition(() => finishAttemptRef.current === attempt))) return;

      // Preserve a newer Stage 3 model choice + its overrides when Stage 2 also staged a recommendation.
      if (
        stage3ChosenModelRef.current &&
        useConfigStore.getState().localModelName !== stage3ChosenModelRef.current
      ) {
        useConfigStore.getState().applyModelSettings(stage3ChosenModelRef.current);
      }
      stage3ChosenModelRef.current = null;
      stage3SupersededStage2RecRef.current = false;

      if (wizardMode === 'server') {
        useConfigStore.getState().setGoogleSetupPending(googleStatus !== 'connected');
      }

      setHasCompletedOnboarding(true);
      const finalState = useConfigStore.getState();
      if (finalState.connectionMode === 'server' && finalState.apiUrl && finalState.apiKey) {
        syncHistoryWithBackend(finalState.apiUrl, finalState.apiKey);
      }
      // Token registration is a server-mode concern: standalone-cloud/local
      // intentionally do not register push (no backend to post the token to).
      // The gate is explicit here rather than relying on the util's internal
      // apiUrl skip, so the intent is visible.
      if (
        finalState.connectionMode === 'server' &&
        finalState.osPermissions.notifications === 'granted'
      ) {
        void registerAndPostToken();
      }

      if (isReplay) {
        setIsReplayingOnboarding(false);
        router.replace('/');
      }
    } finally {
      if (finishAttemptRef.current === attempt) {
        isFinishingRef.current = false;
        if (isMounted.current) {
          setIsFinishing(false);
        }
      }
    }
  };

  const handleAdvanceToLocalModel = async () => {
    if (isAdvancingStageRef.current) return;
    isAdvancingStageRef.current = true;
    const commitAttempt = ++stageCommitAttemptRef.current;
    // On first launch (not replay), persist verified credentials once permissions +
    // integrations finish so an OS kill mid-download in Stage 3 keeps Stage 2 config.
    try {
      if (!isReplay) {
        if (!(await commitPendingTransition(() => stageCommitAttemptRef.current === commitAttempt))) {
          return;
        }
        if (wizardMode === 'server') {
          useConfigStore.getState().setGoogleSetupPending(googleStatus !== 'connected');
        }
      }
      if (stageCommitAttemptRef.current === commitAttempt && isMounted.current) {
        setStage('local_model');
      }
    } finally {
      if (stageCommitAttemptRef.current === commitAttempt) {
        isAdvancingStageRef.current = false;
      }
    }
  };

  const handleCloseReplay = () => {
    invalidateFinish();
    cancelPendingConnectionWork();
    pendingTransition.current = null;
    stage3ChosenModelRef.current = null;
    stage3SupersededStage2RecRef.current = false;
    setLocalRecDraftApplied(false);
    setIsReplayingOnboarding(false);
    setStage('welcome');
    setStep('fork');
    setWizardMode(null);
    setIsTesting(false);
    setError('');
    setSuccess(false);
    setSessionKey((k) => k + 1);
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/');
    }
  };

  const getHeaderTexts = (): { title: string; subtitle: string } => {
    switch (stage) {
      case 'welcome':
        return {
          title: 'Welcome to Vela',
          subtitle: 'Your personal AI assistant across server, cloud, and on-device models.',
        };
      case 'connect':
        return CONNECT_HEADER_TEXTS[step];
      case 'local_model':
        return {
          title: 'Download Local Model',
          subtitle: 'Choose and download an on-device model for private offline inference.',
        };
      case 'tour':
        return {
          title: 'Feature Tour',
          subtitle: 'Swipe through core capabilities or skip any card at your own pace.',
        };
      case 'done':
        return {
          title: isReplay ? 'Walkthrough Complete' : 'You Are All Set',
          subtitle: isReplay
            ? 'Your connection and preferences remain active.'
            : 'Everything is ready. Open Vela Chat to start your first thread.',
        };
    }
  };

  const header = getHeaderTexts();
  const inputEditable = !isTesting && !success;
  const activeStageNumber = STAGE_NUMBERS[stage];

  const activeConnectionSummary =
    wizardMode === 'server'
      ? `Server (${apiUrl.trim() || savedApiUrl || 'configured'})`
      : wizardMode === 'cloud'
      ? `Cloud API (${cloudProvider})`
      : wizardMode === 'local'
      ? 'On-Device Local AI'
      : connectionMode === 'server'
      ? `Server (${savedApiUrl || 'configured'})`
      : connectionMode === 'cloud'
      ? `Cloud API (${activeCloudProvider})`
      : 'On-Device Local AI';

  return (
    <TouchableWithoutFeedback onPress={Keyboard.dismiss}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={styles.container}
      >
        <ScrollView contentContainerStyle={styles.innerContainer} keyboardShouldPersistTaps="handled">
          {isReplay ? (
            <View style={styles.topNavRow}>
              <View />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close onboarding replay"
                onPress={handleCloseReplay}
                style={styles.closeReplayBtn}
              >
                <Text style={styles.closeReplayText}>Close</Text>
              </Pressable>
            </View>
          ) : null}

          <View style={styles.headerContainer}>
            <Text style={styles.logo}>VELA</Text>
            <Text style={styles.title}>{header.title}</Text>
            <Text style={styles.subtitle}>{header.subtitle}</Text>
          </View>

          {stage === 'welcome' && (
            <View style={styles.heroCard}>
              <View style={styles.heroBadge}>
                <Svg width={32} height={32} viewBox="0 0 24 24" fill="none" stroke="#801D78" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
                  <Path d="M12 2L2 7l10 5 10-5-10-5z" />
                  <Path d="M2 17l10 5 10-5" />
                  <Path d="M2 12l10 5 10-5" />
                </Svg>
              </View>
              <Text style={styles.heroTitle}>Guided Setup and Tour</Text>
              <Text style={styles.heroBody}>
                Connect your backend or cloud key, prepare an on-device model, and preview key workflows in a few steps.
              </Text>
              <View style={styles.heroStepsPreview}>
                <Text style={styles.heroStepItem}>1. Connect Server or Standalone (required)</Text>
                <Text style={styles.heroStepItem}>2. Download Local Model (required)</Text>
                <Text style={styles.heroStepItem}>3. Feature Tour (skippable cards)</Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Get started"
                style={({ pressed }) => [styles.button, { width: '100%' }, pressed && styles.buttonPressed]}
                onPress={() => setStage('connect')}
              >
                <Text style={styles.buttonText}>Get started</Text>
              </Pressable>
            </View>
          )}

          {stage === 'connect' && step === 'fork' && (
            <View style={styles.forkContainer}>
              <Pressable onPress={() => setStage('welcome')} style={styles.backButton}>
                <Text style={styles.backButtonText}>‹ Back</Text>
              </Pressable>

              {isConfigured ? (
                <View style={styles.replayStatusCard}>
                  <Text style={styles.replayStatusTitle}>Current connection</Text>
                  <Text style={styles.replayStatusSub}>
                    {`Active mode: ${activeConnectionSummary}. Keep it or pick an option below to reconfigure.`}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Keep current connection and continue"
                    style={({ pressed }) => [styles.button, pressed && styles.buttonPressed]}
                    onPress={() => {
                      pendingTransition.current = null;
                      setWizardMode(null);
                      setStage('local_model');
                    }}
                  >
                    <Text style={styles.buttonText}>Continue</Text>
                  </Pressable>
                </View>
              ) : null}

              <Animated.View style={forkCardMotion(forkEntrances[0], reduceMotion)}>
                <Pressable
                  style={({ pressed }) => [styles.forkCard, styles.forkCardRecommended, pressed && styles.forkCardPressed]}
                  onPress={() => setStep('server')}
                >
                  <Svg width={24} height={24} viewBox="0 0 24 24" fill="none" stroke="#801D78" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" style={{ marginRight: 16 }}>
                    <Rect x="2" y="2" width="20" height="8" rx="2" ry="2" />
                    <Rect x="2" y="14" width="20" height="8" rx="2" ry="2" />
                    <Path d="M6 6h.01M6 18h.01" />
                  </Svg>
                  <View style={styles.forkTextContainer}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 2 }}>
                      <View style={styles.recommendedBadge}>
                        <Text style={styles.recommendedBadgeText}>RECOMMENDED</Text>
                      </View>
                    </View>
                    <Text style={styles.forkTitle}>Connect to Server</Text>
                    <Text style={styles.forkSubtitle}>
                      Connect to your self-hosted Vela instance for syncing and background orchestrations.
                    </Text>
                  </View>
                  <Text style={styles.forkArrow}>›</Text>
                </Pressable>
              </Animated.View>

              <Animated.View style={forkCardMotion(forkEntrances[1], reduceMotion)}>
                <Pressable
                  style={({ pressed }) => [styles.forkCard, pressed && styles.forkCardPressed]}
                  onPress={() => setStep('standalone')}
                >
                  <Svg width={24} height={24} viewBox="0 0 24 24" fill="none" stroke="#801D78" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" style={{ marginRight: 16 }}>
                    <Rect x="5" y="2" width="14" height="20" rx="2" ry="2" />
                    <Path d="M12 18h.01" />
                  </Svg>
                  <View style={styles.forkTextContainer}>
                    <Text style={styles.forkTitle}>Run Standalone</Text>
                    <Text style={styles.forkSubtitle}>
                      Run standalone without a server using direct Cloud APIs or on-device local models.
                    </Text>
                  </View>
                  <Text style={styles.forkArrow}>›</Text>
                </Pressable>
              </Animated.View>
            </View>
          )}

          {stage === 'connect' && step === 'server' && (
            <View style={styles.formContainer}>
              <Pressable
                onPress={() => {
                  serverAttempt.current?.abort();
                  serverAttempt.current = null;
                  clearPendingStepTimer();
                  invalidateStageCommit();
                  setSuccess(false);
                  setIsTesting(false);
                  setStep('fork');
                  setError('');
                }}
                style={styles.backButton}
              >
                <Text style={styles.backButtonText}>‹ Back</Text>
              </Pressable>

              <View style={styles.inputGroup}>
                <Text style={styles.label}>Server URL</Text>
                <TextInput
                  style={styles.input}
                  placeholder="https://api.vela.local"
                  placeholderTextColor="#71717a"
                  value={apiUrl}
                  editable={inputEditable}
                  onChangeText={(text) => {
                    setApiUrl(text);
                    if (error) setError('');
                  }}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="url"
                />
              </View>

              <View style={styles.inputGroup}>
                <Text style={styles.label}>API Access Key</Text>
                <TextInput
                  style={styles.input}
                  placeholder="Enter your API access token"
                  placeholderTextColor="#71717a"
                  value={apiKey}
                  editable={inputEditable}
                  onChangeText={(text) => {
                    setApiKey(text);
                    if (error) setError('');
                  }}
                  autoCapitalize="none"
                  autoCorrect={false}
                  secureTextEntry
                />
              </View>

              {error ? <Text style={styles.errorText}>{error}</Text> : null}
              {success ? (
                <Text style={styles.successText}>✓ Credentials verified.</Text>
              ) : null}

              <Pressable
                style={({ pressed }) => [
                  styles.button,
                  { backgroundColor: success ? '#10b981' : '#6366f1' },
                  pressed && { backgroundColor: success ? '#059669' : '#4f46e5' },
                  (isTesting || success) && styles.buttonDisabled,
                ]}
                onPress={handleConnectServer}
                disabled={isTesting || success}
              >
                {isTesting ? (
                  <ActivityIndicator color="#ffffff" size="small" />
                ) : (
                  <Text style={styles.buttonText}>{success ? '✓ Connected' : 'Connect & Save'}</Text>
                )}
              </Pressable>
            </View>
          )}

          {stage === 'connect' && step === 'standalone' && (
            <View style={styles.formContainer}>
              <Pressable
                onPress={() => {
                  cloudAttempt.current += 1;
                  clearPendingStepTimer();
                  invalidateStageCommit();
                  setSuccess(false);
                  setIsTesting(false);
                  setStep('fork');
                  setError('');
                }}
                style={styles.backButton}
              >
                <Text style={styles.backButtonText}>‹ Back</Text>
              </Pressable>

              <View style={styles.subtabContainer}>
                <Pressable
                  style={[
                    styles.subtab,
                    standaloneSubtype === 'cloud' && styles.subtabActive,
                  ]}
                  onPress={() => { setStandaloneSubtype('cloud'); setError(''); }}
                >
                  <Text
                    style={[
                      styles.subtabText,
                      standaloneSubtype === 'cloud' && styles.subtabTextActive,
                    ]}
                  >
                    Cloud APIs
                  </Text>
                </Pressable>
                <Pressable
                  style={[
                    styles.subtab,
                    standaloneSubtype === 'local' && styles.subtabActive,
                  ]}
                  onPress={() => { setStandaloneSubtype('local'); setError(''); }}
                >
                  <Text
                    style={[
                      styles.subtabText,
                      standaloneSubtype === 'local' && styles.subtabTextActive,
                    ]}
                  >
                    On-Device Local AI
                  </Text>
                </Pressable>
              </View>

              {standaloneSubtype === 'cloud' ? (
                <View>
                  <Text style={styles.label}>Select Cloud Provider</Text>
                  <View style={styles.pillRow}>
                    {CLOUD_OPTIONS.map((opt) => (
                      <Pressable
                        key={opt.slug}
                        style={[
                          styles.pill,
                          cloudProvider === opt.slug && styles.pillSelected,
                        ]}
                        onPress={() => handleSelectProvider(opt.slug)}
                      >
                        <Text
                          style={[
                            styles.pillText,
                            cloudProvider === opt.slug && styles.pillTextSelected,
                          ]}
                        >
                          {opt.label}
                        </Text>
                      </Pressable>
                    ))}
                  </View>

                  {cloudProvider === 'custom' && (
                    <View style={styles.inputGroup}>
                      <Text style={styles.label}>Base URL</Text>
                      <TextInput
                        style={styles.input}
                        placeholder="https://api.together.xyz/v1"
                        placeholderTextColor="#71717a"
                        value={customBaseUrl}
                        editable={inputEditable}
                        onChangeText={setCustomBaseUrl}
                        autoCapitalize="none"
                        autoCorrect={false}
                      />
                    </View>
                  )}

                  <View style={styles.inputGroup}>
                    <Text style={styles.label}>API Key</Text>
                    <TextInput
                      style={styles.input}
                      placeholder={`Enter ${cloudProvider.toUpperCase()} API Key`}
                      placeholderTextColor="#71717a"
                      value={cloudKey}
                      editable={inputEditable}
                      onChangeText={(t) => {
                        setCloudKey(t);
                        if (error) setError('');
                      }}
                      secureTextEntry
                      autoCapitalize="none"
                      autoCorrect={false}
                    />
                  </View>

                  <View style={styles.inputGroup}>
                    <Text style={styles.label}>Model Name</Text>
                    <TextInput
                      style={styles.input}
                      placeholder="e.g. gemini-1.5-flash"
                      placeholderTextColor="#71717a"
                      value={cloudModel}
                      editable={inputEditable}
                      onChangeText={setCloudModel}
                      autoCapitalize="none"
                      autoCorrect={false}
                    />
                  </View>

                  {error ? <Text style={styles.errorText}>{error}</Text> : null}
                  {success ? (
                    <Text style={styles.successText}>✓ Cloud connected.</Text>
                  ) : null}

                  <Pressable
                    style={({ pressed }) => [
                      styles.button,
                      { backgroundColor: success ? '#10b981' : '#6366f1' },
                      pressed && { backgroundColor: success ? '#059669' : '#4f46e5' },
                      (isTesting || success) && styles.buttonDisabled,
                    ]}
                    onPress={handleConnectCloud}
                    disabled={isTesting || success}
                  >
                    {isTesting ? (
                      <ActivityIndicator color="#ffffff" size="small" />
                    ) : (
                      <Text style={styles.buttonText}>{success ? '✓ Ready' : 'Test & Start'}</Text>
                    )}
                  </Pressable>
                </View>
              ) : (
                <View style={{ gap: 12 }}>
                  <View style={styles.localInfoContainer}>
                    <Text style={styles.localTitle}>On-Device Local AI</Text>
                    <Text style={styles.localSubtitle}>
                      Runs models locally using llama.rn and GGUF. Zero data leaves your device.
                    </Text>
                  </View>

                  <DeviceCapabilityCard
                    compact
                    surface="light"
                    ramBytes={detectedRamBytes}
                    gpuVendor={setupGpuVendor}
                    gpuBackendPreference={gpuBackendPreference}
                    modelName={localModelName}
                    freeStorageBytes={setupFreeStorageBytes}
                  />

                  <RecommendationBanner
                    surface="light"
                    ramBytes={detectedRamBytes}
                    isApplied={localRecDraftApplied || isRecommendationApplied}
                    onAccept={handleApplyLocalRecommendation}
                  />

                  <Pressable
                    style={({ pressed }) => [
                      styles.button,
                      pressed && styles.buttonPressed,
                    ]}
                    onPress={handleConnectLocal}
                  >
                    <Text style={styles.buttonText}>Start with Local AI</Text>
                  </Pressable>
                </View>
              )}
            </View>
          )}

          {stage === 'connect' && step === 'permissions' && (
            <View style={styles.formContainer}>
              <Pressable
                onPress={() => {
                  clearPendingStepTimer();
                  invalidateStageCommit();
                  setSuccess(false);
                  setStep(wizardMode === 'server' ? 'server' : 'standalone');
                  setError('');
                }}
                style={styles.backButton}
              >
                <Text style={styles.backButtonText}>‹ Back</Text>
              </Pressable>
              {/* #556: three independent OS dialogs, each individually
                  skippable, never blocking. No cascade — one tap, one dialog. */}
              {REQUESTABLE_ROWS.map(({ perm, label, icon }) => (
                <View key={perm} style={styles.permRow}>
                  <Text style={styles.permIcon}>{icon}</Text>
                  <View style={styles.permTextContainer}>
                    <Text style={styles.permTitle}>{label}</Text>
                    <Text style={styles.permRationale}>{getRationale(perm)}</Text>
                    <Text style={styles.permStatus}>
                      {permStatuses[perm] === 'granted' ? '✓ Allowed' : 'Not set'}
                    </Text>
                  </View>
                  <View style={styles.permActions}>
                    <Pressable
                      accessibilityLabel={`Allow ${perm}`}
                      style={({ pressed }) => [styles.permBtn, pressed && styles.permBtnPressed]}
                      onPress={() => void handleRequestPermission(perm)}
                    >
                      <Text style={styles.permBtnText}>Allow</Text>
                    </Pressable>
                    <Pressable
                      accessibilityLabel={`Not now ${perm}`}
                      style={({ pressed }) => [styles.permSkip, pressed && styles.permBtnPressed]}
                      onPress={() => void handleSkipPermission(perm)}
                    >
                      <Text style={styles.permSkipText}>Not now</Text>
                    </Pressable>
                  </View>
                </View>
              ))}

              {/* #556: accessibility goes through the step-by-step guide, not
                  an OS dialog. */}
              <View style={styles.permRow}>
                <Text style={styles.permIcon}>A</Text>
                <View style={styles.permTextContainer}>
                  <Text style={styles.permTitle}>Accessibility</Text>
                  <Text style={styles.permRationale}>{getRationale('accessibility')}</Text>
                </View>
                <View style={styles.permActions}>
                  <Pressable
                    accessibilityLabel="Set up accessibility"
                    style={({ pressed }) => [styles.permBtn, pressed && styles.permBtnPressed]}
                    onPress={() => setGuideVisible(true)}
                  >
                    <Text style={styles.permBtnText}>Set up</Text>
                  </Pressable>
                </View>
              </View>

              {error ? <Text style={styles.errorText}>{error}</Text> : null}

              <Pressable
                style={({ pressed }) => [styles.button, pressed && styles.buttonPressed]}
                onPress={() => setStep('integrations')}
              >
                <Text style={styles.buttonText}>Continue</Text>
              </Pressable>
            </View>
          )}

          {stage === 'connect' && step === 'integrations' && (
            <View style={styles.formContainer}>
              <Pressable
                onPress={() => {
                  invalidateStageCommit();
                  setStep('permissions');
                }}
                style={styles.backButton}
              >
                <Text style={styles.backButtonText}>‹ Back</Text>
              </Pressable>

              {wizardMode === 'server' && (
                <View style={styles.permRow}>
                  <Text style={styles.permIcon}>G</Text>
                  <View style={styles.permTextContainer}>
                    <Text style={styles.permTitle}>Google Workspace</Text>
                    <Text style={styles.permRationale}>
                      Connect Gmail, Calendar, and Drive for the Vela agent.
                    </Text>
                    <Text style={styles.permStatus}>
                      {googleStatus === 'connected'
                        ? '✓ Connected'
                        : googleStatus === 'checking'
                        ? 'Checking…'
                        : 'Not connected'}
                    </Text>
                    {googleError ? <Text style={styles.errorText}>{googleError}</Text> : null}
                  </View>
                  <View style={styles.permActions}>
                    {googleStatus !== 'connected' && (
                      <Pressable
                        accessibilityLabel="Connect Google"
                        accessibilityRole="button"
                        accessibilityState={{ busy: googleSigningIn, disabled: googleSigningIn }}
                        style={({ pressed }) => [styles.permBtn, pressed && styles.permBtnPressed]}
                        onPress={() => void handleConnectGoogle()}
                        disabled={googleSigningIn}
                      >
                        {googleSigningIn ? (
                          <ActivityIndicator color="#ffffff" size="small" />
                        ) : (
                          <Text style={styles.permBtnText}>Connect</Text>
                        )}
                      </Pressable>
                    )}
                    <Pressable
                      accessibilityLabel="Skip Google"
                      style={({ pressed }) => [styles.permSkip, pressed && styles.permBtnPressed]}
                      onPress={() => setGoogleStatus('not_connected')}
                    >
                      <Text style={styles.permSkipText}>Not now</Text>
                    </Pressable>
                  </View>
                </View>
              )}

              <View style={styles.permRow}>
                <Text style={styles.permIcon}>S</Text>
                <View style={styles.permTextContainer}>
                  <Text style={styles.permTitle}>Shizuku</Text>
                  <Text style={styles.permRationale}>
                    {shizukuStatus
                      ? describeShizukuState(deriveShizukuState(shizukuStatus))
                      : 'Device automation (optional).'}
                  </Text>
                  {shizukuRequestResult ? (
                    <Text style={styles.permStatus}>{shizukuRequestResult}</Text>
                  ) : null}
                </View>
                <View style={styles.permActions}>
                  {shizukuStatus && deriveShizukuState(shizukuStatus) === 'app_missing' && (
                    <Pressable
                      accessibilityLabel="Install Shizuku"
                      accessibilityRole="button"
                      style={({ pressed }) => [styles.permBtn, pressed && styles.permBtnPressed]}
                      onPress={() => void Linking.openURL('https://play.google.com/store/apps/details?id=moe.shizuku.manager')}
                    >
                      <Text style={styles.permBtnText}>Install</Text>
                    </Pressable>
                  )}
                  {shizukuStatus && deriveShizukuState(shizukuStatus) === 'permission_denied' && (
                    <Pressable
                      accessibilityLabel="Request Shizuku permission"
                      accessibilityRole="button"
                      accessibilityState={{ busy: shizukuRequesting, disabled: shizukuRequesting }}
                      style={({ pressed }) => [styles.permBtn, pressed && styles.permBtnPressed]}
                      onPress={() => void handleRequestShizuku()}
                      disabled={shizukuRequesting}
                    >
                      <Text style={styles.permBtnText}>
                        {shizukuRequesting ? '…' : 'Grant'}
                      </Text>
                    </Pressable>
                  )}
                  <Pressable
                    accessibilityLabel="Recheck Shizuku"
                    accessibilityRole="button"
                    accessibilityState={{ busy: shizukuChecking, disabled: shizukuChecking }}
                    style={({ pressed }) => [styles.permSkip, pressed && styles.permBtnPressed]}
                    onPress={() => void handleRecheckShizuku()}
                    disabled={shizukuChecking}
                  >
                    <Text style={styles.permSkipText}>
                      {shizukuChecking ? '…' : 'Recheck'}
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityLabel="Skip Shizuku"
                    style={({ pressed }) => [styles.permSkip, pressed && styles.permBtnPressed]}
                    onPress={() => {}}
                  >
                    <Text style={styles.permSkipText}>Not now</Text>
                  </Pressable>
                </View>
              </View>

              {error ? <Text style={styles.errorText}>{error}</Text> : null}

              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Continue to local model download"
                style={({ pressed }) => [styles.button, pressed && styles.buttonPressed]}
                onPress={() => void handleAdvanceToLocalModel()}
              >
                <Text style={styles.buttonText}>Continue</Text>
              </Pressable>
            </View>
          )}

          {stage === 'local_model' && isScreenFocused && (
            <LocalModelStep
              key={sessionKey}
              isReplay={isReplay}
              detectedRamBytes={detectedRamBytes}
              gpuVendor={setupGpuVendor}
              freeStorageBytes={setupFreeStorageBytes}
              onContinue={(chosenModel, opts) => {
                stage3ChosenModelRef.current = chosenModel ?? null;
                stage3SupersededStage2RecRef.current = Boolean(opts?.supersededRecommendation);
                setStage('tour');
              }}
              onBack={() => setStage('connect')}
            />
          )}

          {stage === 'tour' && (
            <FeatureTour
              onCompleteTour={() => setStage('done')}
              onBack={() => setStage('local_model')}
            />
          )}

          {stage === 'done' && (
            <View style={styles.heroCard}>
              <Pressable
                onPress={() => {
                  invalidateFinish();
                  setStage('tour');
                }}
                accessibilityRole="button"
                accessibilityLabel="Back to feature tour"
                style={[styles.backButton, { marginBottom: 0 }]}
              >
                <Text style={styles.backButtonText}>‹ Back</Text>
              </Pressable>
              <View style={styles.heroBadge}>
                <Svg width={32} height={32} viewBox="0 0 24 24" fill="none" stroke="#10b981" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round">
                  <Path d="M20 6L9 17l-5-5" />
                </Svg>
              </View>
              <Text style={styles.heroTitle}>
                {isReplay ? 'Onboarding Replay Complete' : 'Ready to Chat'}
              </Text>
              <Text style={styles.heroBody}>
                {isReplay
                  ? 'You can replay this walkthrough anytime from Settings under About and Danger.'
                  : 'Your connection and local model setup are complete. You can replay this tour anytime from Settings.'}
              </Text>
              <View style={styles.summaryCard}>
                <Text style={styles.summaryRow}>{`Connection: ${activeConnectionSummary}`}</Text>
                <Text style={styles.summaryRow}>
                  {`Local model: ${
                    stage3ChosenModelRef.current ??
                    (localRecDraftApplied && typeof detectedRamBytes === 'number' && Number.isFinite(detectedRamBytes) && detectedRamBytes > 0
                      ? getOptimalSettingsForRam(detectedRamBytes).modelName
                      : localModelName)
                  }`}
                </Text>
              </View>
              {error ? <Text style={styles.errorText}>{error}</Text> : null}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={isReplay ? 'Finish replay' : 'Open Vela Chat'}
                disabled={isFinishing}
                style={({ pressed }) => [
                  styles.button,
                  { width: '100%' },
                  pressed && styles.buttonPressed,
                  isFinishing && styles.buttonDisabled,
                ]}
                onPress={() => void handleFinishSetup()}
              >
                <Text style={styles.buttonText}>
                  {isReplay ? 'Finish replay' : 'Open Vela Chat'}
                </Text>
              </Pressable>
            </View>
          )}

        </ScrollView>

        <View style={styles.footerDots}>
          <StepDots currentStep={activeStageNumber} totalSteps={5} />
        </View>

        <AccessibilityGuide visible={guideVisible} onClose={() => setGuideVisible(false)} />
      </KeyboardAvoidingView>
    </TouchableWithoutFeedback>
  );
}
