import '@stardazed/streams-text-encoding';
import { useCallback, useEffect, useRef, type ComponentProps } from 'react';
import { useRouter, useSegments, useRootNavigationState, useGlobalSearchParams, Slot } from 'expo-router';
import { Drawer } from 'expo-router/drawer';
import { ActivityIndicator, View, StyleSheet, Pressable, Text, AppState, InteractionManager, Animated, Platform } from 'react-native';
import { useConfigStore, type OSPermissionStatus } from '../store/useConfigStore';
import { checkPermission, type OSPermission } from '../utils/permissionManager';
import { useChatStore } from '../store/useChatStore';
import SyncStatusIndicator from '../components/ui/SyncStatusIndicator';
import QueueBadge from '../components/ui/QueueBadge';
import { startHealthProbeService } from '../utils/healthProbe';
import type WebViewType from 'react-native-webview';
import type DrawerContentType from '../components/ui/DrawerContent';
import type OfflineBannerType from '../components/ui/OfflineBanner';
import type { SafetyDialog as SafetyDialogType } from '../components/ui/SafetyDialog';
import type { DecisionConsentDialog as DecisionConsentDialogType } from '../components/chat/DecisionConsentDialog';
import type { SyncConflictModal as SyncConflictModalType } from '../components/ui/SyncConflictModal';
import type FloatingOverlayRootType from '../components/overlay/FloatingOverlayRoot';
import type { FloatingKillSwitch as FloatingKillSwitchType } from '../components/device/FloatingKillSwitch';
import type { AccessibilityPermissionModal as AccessibilityPermissionModalType } from '../components/device/AccessibilityPermissionModal';
import type PerformanceHudType from '../components/perf/PerformanceHud';
import {
  useBrowserStore,
  webViewRef,
  handleWebViewLoadStart,
  handleWebViewLoadEnd,
  handleWebViewLoadError,
  handleWebViewMessage,
} from '../store/useBrowserStore';
import { isE2E } from '../utils/e2eConfig';

// Dev-only Playwright control channel (#495). The flag is read once through
// the canonical config module (build-time inlined), so in a normal build this
// branch is dead code and the loader is never installed.
if (isE2E) {
  require('../e2e/loader').installE2ELoader();
}
import type * as NotificationsTypes from 'expo-notifications';
import { useOfflineStore } from '../store/useOfflineStore';
import { useSafetyStore } from '../store/useSafetyStore';
import { useDecisionConsentStore } from '../store/useDecisionConsentStore';
import { useSyncConflictStore } from '../store/useSyncConflictStore';
import { useDeviceSessionStore } from '../store/useDeviceSessionStore';
import { persistentWebviewContainerStyle, persistentWebviewPointerEvents } from '../utils/persistentWebviewStyle';


import { initializeDatabase } from '../db/client';
import { wireOfflineSync, flushPendingMessages, refreshPendingQueueCount } from '../utils/offlineSync';
import { runAgentDataBootstrap } from '../utils/seedAgents';
import { THEME_COLORS, getAurora, hexToRgba } from '../utils/theme';
import { DURATIONS, EASING } from '../utils/motion';
import { useReducedMotion } from '../hooks/useReducedMotion';
import { useActiveStreamStore } from '../store/useActiveStreamStore';
import { seedTurnMetrics, TURN_METRICS_DB_RETENTION } from '../store/useTurnMetricsStore';
import {
  loadRecentTurnMetrics,
  pruneTurnMetrics,
  saveTurnMetrics,
} from '../db/messageMetricsRepository';
import { registerTurnSettledListener } from '../utils/streamController';
import { startFrameTracking, stopFrameTracking } from '../utils/frameMetrics';
import { counter, flush as flushMetrics, load as loadMetrics, record } from '../utils/metrics';
import { METRIC_NAMES } from '../utils/metricsCatalog';
import { nowMs } from '../utils/monotonicClock';
import { recordDatabaseSizeMib } from '../utils/storageMetrics';

const APP_BOOT_AT_MS = nowMs();

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

let cachedWebView: typeof WebViewType | null = null;
function getWebViewComponent(): typeof WebViewType {
  if (!cachedWebView) {
    const mod: unknown = require('react-native-webview');
    cachedWebView =
      typeof mod === 'object' && mod !== null && 'default' in mod && mod.default
        ? (mod.default as typeof WebViewType)
        : (mod as typeof WebViewType);
  }
  return cachedWebView;
}

function unwrapDefault<T>(mod: unknown): T {
  return typeof mod === 'object' && mod !== null && 'default' in mod && mod.default
    ? (mod.default as T)
    : (mod as T);
}

let cachedDrawerContent: typeof DrawerContentType | null = null;
function getDrawerContentComponent(): typeof DrawerContentType {
  if (!cachedDrawerContent) {
    cachedDrawerContent = unwrapDefault<typeof DrawerContentType>(
      require('../components/ui/DrawerContent')
    );
  }
  return cachedDrawerContent;
}

let cachedOfflineBanner: typeof OfflineBannerType | null = null;
function getOfflineBannerComponent(): typeof OfflineBannerType {
  if (!cachedOfflineBanner) {
    cachedOfflineBanner = unwrapDefault<typeof OfflineBannerType>(
      require('../components/ui/OfflineBanner')
    );
  }
  return cachedOfflineBanner;
}

let cachedSafetyDialog: typeof SafetyDialogType | null = null;
function getSafetyDialogComponent(): typeof SafetyDialogType {
  if (!cachedSafetyDialog) {
    cachedSafetyDialog = (
      require('../components/ui/SafetyDialog') as typeof import('../components/ui/SafetyDialog')
    ).SafetyDialog;
  }
  return cachedSafetyDialog;
}

let cachedDecisionConsentDialog: typeof DecisionConsentDialogType | null = null;
function getDecisionConsentDialogComponent(): typeof DecisionConsentDialogType {
  if (!cachedDecisionConsentDialog) {
    cachedDecisionConsentDialog = (
      require('../components/chat/DecisionConsentDialog') as typeof import('../components/chat/DecisionConsentDialog')
    ).DecisionConsentDialog;
  }
  return cachedDecisionConsentDialog;
}

let cachedSyncConflictModal: typeof SyncConflictModalType | null = null;
function getSyncConflictModalComponent(): typeof SyncConflictModalType {
  if (!cachedSyncConflictModal) {
    cachedSyncConflictModal = (
      require('../components/ui/SyncConflictModal') as typeof import('../components/ui/SyncConflictModal')
    ).SyncConflictModal;
  }
  return cachedSyncConflictModal;
}

let cachedFloatingOverlayRoot: typeof FloatingOverlayRootType | null = null;
function getFloatingOverlayRootComponent(): typeof FloatingOverlayRootType {
  if (!cachedFloatingOverlayRoot) {
    cachedFloatingOverlayRoot = unwrapDefault<typeof FloatingOverlayRootType>(
      require('../components/overlay/FloatingOverlayRoot')
    );
  }
  return cachedFloatingOverlayRoot;
}

let cachedFloatingKillSwitch: typeof FloatingKillSwitchType | null = null;
function getFloatingKillSwitchComponent(): typeof FloatingKillSwitchType {
  if (!cachedFloatingKillSwitch) {
    cachedFloatingKillSwitch = (
      require('../components/device/FloatingKillSwitch') as typeof import('../components/device/FloatingKillSwitch')
    ).FloatingKillSwitch;
  }
  return cachedFloatingKillSwitch;
}

let cachedAccessibilityPermissionModal: typeof AccessibilityPermissionModalType | null = null;
function getAccessibilityPermissionModalComponent(): typeof AccessibilityPermissionModalType {
  if (!cachedAccessibilityPermissionModal) {
    cachedAccessibilityPermissionModal = (
      require('../components/device/AccessibilityPermissionModal') as typeof import('../components/device/AccessibilityPermissionModal')
    ).AccessibilityPermissionModal;
  }
  return cachedAccessibilityPermissionModal;
}

let cachedPerformanceHud: typeof PerformanceHudType | null = null;
function getPerformanceHudComponent(): typeof PerformanceHudType {
  if (!cachedPerformanceHud) {
    cachedPerformanceHud = unwrapDefault<typeof PerformanceHudType>(
      require('../components/perf/PerformanceHud')
    );
  }
  return cachedPerformanceHud;
}

function isDrawerContentOpen(state: unknown): boolean {
  if (!state || typeof state !== 'object' || !('history' in state)) {
    return true;
  }
  const navState = state as { history?: Array<{ type?: string; status?: string }>; default?: string };
  if (!Array.isArray(navState.history)) {
    return true;
  }
  for (let i = navState.history.length - 1; i >= 0; i -= 1) {
    const entry = navState.history[i];
    if (entry?.type === 'drawer') {
      return entry.status === 'open';
    }
  }
  return navState.default === 'open';
}

function HeaderRightActions() {
  const router = useRouter();
  const segments = useSegments();
  const theme = useConfigStore((state) => state.theme);
  const accentColor = useConfigStore((state) => state.accentColor);
  const colors = THEME_COLORS[theme] || THEME_COLORS.berry;
  const aurora = getAurora(accentColor, theme);
  const isBrowserRoute = segments[0] === 'browser';
  const reducedMotion = useReducedMotion();

  const scale = useRef(new Animated.Value(1)).current;
  const pressOpacity = useRef(new Animated.Value(1)).current;

  const handlePressIn = () => {
    if (!reducedMotion) {
      Animated.timing(scale, {
        toValue: 0.94,
        duration: DURATIONS.press,
        easing: EASING.out,
        useNativeDriver: true,
      }).start();
    } else {
      Animated.timing(pressOpacity, {
        toValue: 0.75,
        duration: DURATIONS.press,
        easing: EASING.out,
        useNativeDriver: true,
      }).start();
    }
  };

  const handlePressOut = () => {
    if (!reducedMotion) {
      Animated.timing(scale, {
        toValue: 1,
        duration: DURATIONS.press,
        easing: EASING.out,
        useNativeDriver: true,
      }).start();
    } else {
      Animated.timing(pressOpacity, {
        toValue: 1,
        duration: DURATIONS.press,
        easing: EASING.out,
        useNativeDriver: true,
      }).start();
    }
  };

  const handleToggle = () => {
    if (isBrowserRoute) {
      router.navigate('/');
    } else {
      router.navigate('/browser');
    }
  };

  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', marginRight: 8, gap: 6 }}>
      <AnimatedPressable
        onPress={handleToggle}
        onPressIn={handlePressIn}
        onPressOut={handlePressOut}
        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
        style={[
          styles.headerRouteBtn,
          {
            backgroundColor: isBrowserRoute ? hexToRgba(aurora.acc1, 0.14) : colors.glass,
            borderColor: isBrowserRoute ? aurora.acc1 : colors.glassBorder,
            transform: [{ scale }],
            opacity: pressOpacity,
          },
        ]}
        accessibilityRole="button"
        accessibilityLabel={isBrowserRoute ? 'Switch to Chat view' : 'Switch to Webview'}
        testID="header-route-toggle"
      >
        <Text style={{ color: isBrowserRoute ? aurora.acc1 : colors.text, fontSize: 12, fontWeight: '600', letterSpacing: 0.3 }}>
          {isBrowserRoute ? '💬 Chat' : '🌐 Browser'}
        </Text>
      </AnimatedPressable>
      <QueueBadge />
      <SyncStatusIndicator />
    </View>
  );
}

export default function RootLayout() {
  const isConfigured = useConfigStore((state) => state.isConfigured);
  const hasCompletedOnboarding = useConfigStore((state) => state.hasCompletedOnboarding);
  const storeReplaying = useConfigStore((state) => state.isReplayingOnboarding);
  const hasHydrated = useConfigStore((state) => state.hasHydrated);
  const chatHasHydrated = useChatStore((state) => state.hasHydrated);

  const segments = useSegments();
  const router = useRouter();
  const { replay } = useGlobalSearchParams<{ replay?: string }>();
  const isReplayingOnboarding = storeReplaying || replay === 'true';
  const navigationState = useRootNavigationState();
  const isRouterReady = navigationState?.key !== undefined;

  // NOTE: all hooks must run unconditionally on every render, before any
  // early return below. Moving these under a conditional return breaks the
  // Rules of Hooks and crashes ContextNavigator on remount.
  const currentUrl = useBrowserStore((s) => s.currentUrl);
  const isBrowserVisible = useBrowserStore((s) => s.isVisible);
  const hasPendingBrowserAction = useBrowserStore((s) => Boolean(s.pendingAction || s.pendingApproval));
  const isBrowserRoute = segments[0] === 'browser';
  const hasVisitedBrowserRef = useRef(false);
  if (isBrowserRoute || isBrowserVisible || hasPendingBrowserAction) {
    hasVisitedBrowserRef.current = true;
  }
  const isAgentRunActive = useDeviceSessionStore((s) => s.isAgentRunActive);
  const isAutomationRunning = useDeviceSessionStore((s) => s.isAutomationRunning);
  const killSwitchTriggered = useDeviceSessionStore((s) => s.killSwitchTriggered);
  const isAccessibilityModalVisible = useDeviceSessionStore((s) => s.isAccessibilityModalVisible);
  const isOffline = useOfflineStore(
    (s) => !s.isOnline || !s.isBackendReachable || s.syncState === 'offline'
  );
  const hasShownOfflineBannerRef = useRef(false);
  if (isOffline) {
    hasShownOfflineBannerRef.current = true;
  }
  const hasPendingSafetyTask = useSafetyStore((s) => s.pendingTask !== null);
  const hasShownSafetyDialogRef = useRef(false);
  if (hasPendingSafetyTask) {
    hasShownSafetyDialogRef.current = true;
  }
  const hasPendingDecisionConsent = useDecisionConsentStore((s) => s.pendingConsent !== null);
  const hasSyncConflicts = useSyncConflictStore((s) => s.conflicts.length > 0);
  const isFloatingOverlayEnabled = useConfigStore((s) => s.floatingOverlay.enabled);
  const currentTheme = useConfigStore((state) => state.theme);
  const currentAccent = useConfigStore((state) => state.accentColor);
  const perfHudMode = useConfigStore((state) => state.perfHudMode);
  const perfUiEnabled = useConfigStore((state) => state.perfUiEnabled);
  const isStreaming = useActiveStreamStore((state) => state.isStreaming);
  const firstFrameRecordedRef = useRef(false);
  const startupRecordedRef = useRef(false);
  const readyRecordedRef = useRef(false);
  const lastFlushAtRef = useRef(-Infinity);
  const hasOpenedDrawerRef = useRef(false);
  const renderDrawerContent = useCallback(
    (props: Parameters<NonNullable<ComponentProps<typeof Drawer>['drawerContent']>>[0]) => {
      if (!hasOpenedDrawerRef.current && !isDrawerContentOpen(props?.state)) {
        return null;
      }
      hasOpenedDrawerRef.current = true;
      const DrawerContent = getDrawerContentComponent();
      return <DrawerContent {...props} />;
    },
    []
  );
  const renderHeaderRight = useCallback(() => <HeaderRightActions />, []);

  useEffect(() => {
    const unregister = registerTurnSettledListener((_threadId, metrics) => {
      void saveTurnMetrics(metrics)
        .then(() => pruneTurnMetrics(TURN_METRICS_DB_RETENTION))
        .catch(() => {});
    });
    const appStateSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'background' || nextState === 'inactive') {
        const currentAt = nowMs();
        if (currentAt - lastFlushAtRef.current >= 5000) {
          lastFlushAtRef.current = currentAt;
          void loadMetrics().then(() => flushMetrics());
          void recordDatabaseSizeMib();
        }
      }
    });
    return () => {
      unregister();
      appStateSub.remove();
    };
  }, []);

  useEffect(() => {
    if (firstFrameRecordedRef.current) return;
    let rafId: number | null = null;
    const recordFirstFrame = () => {
      if (firstFrameRecordedRef.current) return;
      firstFrameRecordedRef.current = true;
      record(METRIC_NAMES.APP_FIRST_FRAME_MS, Math.max(0, nowMs() - APP_BOOT_AT_MS));
    };
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(recordFirstFrame);
      return () => {
        if (rafId !== null && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(rafId);
        }
      };
    }
    recordFirstFrame();
    return undefined;
  }, []);

  useEffect(() => {
    if (!hasHydrated || !chatHasHydrated || !isRouterReady || readyRecordedRef.current) {
      return;
    }
    let cancelled = false;
    let rafId: number | null = null;
    const task = InteractionManager.runAfterInteractions(() => {
      if (cancelled || readyRecordedRef.current) return;
      const finishReady = () => {
        if (cancelled || readyRecordedRef.current) return;
        readyRecordedRef.current = true;
        record(METRIC_NAMES.APP_READY_TO_INPUT_MS, Math.max(0, nowMs() - APP_BOOT_AT_MS));
      };
      if (typeof requestAnimationFrame === 'function') {
        rafId = requestAnimationFrame(finishReady);
      } else {
        finishReady();
      }
    });
    return () => {
      cancelled = true;
      task.cancel();
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
      }
    };
  }, [hasHydrated, chatHasHydrated, isRouterReady]);

  useEffect(() => {
    if (!perfUiEnabled || (!isStreaming && perfHudMode === 'off')) {
      return;
    }
    const session = startFrameTracking({ expectedFrameMs: 1000 / 60 });
    return () => {
      stopFrameTracking(session);
    };
  }, [isStreaming, perfHudMode, perfUiEnabled]);

  useEffect(() => {
    if (hasHydrated && chatHasHydrated) {
      if (!startupRecordedRef.current) {
        startupRecordedRef.current = true;
        const hydrateDuration = Math.max(0, nowMs() - APP_BOOT_AT_MS);
        record(METRIC_NAMES.APP_COLD_START_MS, hydrateDuration);
        counter(METRIC_NAMES.APP_SESSION_COUNT).inc();
        void loadMetrics();
      }
      // Preserve active thread if already selected, otherwise default to welcome/new screen
      if (!useChatStore.getState().activeThreadId) {
        useChatStore.getState().selectThread(null);
      }
      // Cold startup optimization (WF-427-04): defer background data bootstrap & offline sync.
      // Migrations must finish before anything touches the DB, otherwise a cold
      // start queries tables that do not exist yet.
      const task = InteractionManager.runAfterInteractions(async () => {
        const dbStart = nowMs();
        try {
          await initializeDatabase();
        } catch (e) {
          console.warn('[Layout] Database initialization error:', e);
        }
        record(METRIC_NAMES.APP_HYDRATE_DB_MS, Math.max(0, nowMs() - dbStart));
        try {
          const recentMetrics = await loadRecentTurnMetrics(100);
          if (recentMetrics.length > 0) {
            seedTurnMetrics(recentMetrics);
          }
        } catch {
          /* ignore non-fatal metrics hydration errors */
        }
        try {
          await useSyncConflictStore.getState().hydrateConflicts();
        } catch (e) {
          console.warn('[Layout] Conflict hydration error:', e);
        }
        runAgentDataBootstrap();
        // Local-first offline sync: flush any pending offline messages once the
        // store is hydrated, and listen for app foreground to flush again.
        wireOfflineSync();
        flushPendingMessages();
        refreshPendingQueueCount();
      });
      const cleanupProbe = startHealthProbeService();
      return () => {
        cleanupProbe();
        task.cancel();
      };
    }
  }, [hasHydrated, chatHasHydrated]);

  useEffect(() => {
    if (hasHydrated && Platform.OS !== 'web') {
      // Cold startup optimization (WF-427-04): defer background task registration
      const task = InteractionManager.runAfterInteractions(() => {
        const { registerVelaBackgroundTask } = require('../utils/backgroundTasks') as typeof import('../utils/backgroundTasks');
        void registerVelaBackgroundTask();
      });
      return () => {
        task.cancel();
      };
    }
  }, [hasHydrated]);

  // FCM push registration — triggers on setup completion (hasHydrated && isConfigured)
  // per #132. Extracted to utils/pushRegistration.ts; reads apiUrl/apiKey via
  // useConfigStore.getState() at call time (same pattern as backgroundTasks).
  // #556: the onboarding wizard's permissions step is now the canonical request
  // point for the notifications OS dialog. This effect re-registers push on
  // later launches, but must never request the permission itself (that would
  // double-fire the OS dialog right after setup) — requestIfUndetermined: false.
  // The token refresh listener is owned by the util (attached once per app
  // session, even on short-circuit), so nothing to subscribe/clean up here.
  useEffect(() => {
    if (!hasHydrated || !isConfigured || !hasCompletedOnboarding) return;
    // Cold startup optimization (WF-427-04): defer FCM push registration after interactions
    const task = InteractionManager.runAfterInteractions(() => {
      // Fire registration; failures are silent+logged inside util.
      const { registerAndPostToken } = require('../utils/pushRegistration') as typeof import('../utils/pushRegistration');
      void registerAndPostToken({ requestIfUndetermined: false });
    });
    return () => {
      task.cancel();
    };
  }, [hasHydrated, isConfigured, hasCompletedOnboarding]);

  // Notification listeners: foreground banner (system), background tap, cold-start — per #136/#133
  // Trio: foreground addNotificationReceivedListener (log only, banner via setNotificationHandler),
  // background addNotificationResponseReceivedListener, killed getLastNotificationResponseAsync.
  // Hook-safe: placed before early return with hasHydrated && isRouterReady guard.
  useEffect(() => {
    if (!hasHydrated || !isRouterReady || Platform.OS === 'web') return;
    const Notifications = require('expo-notifications') as typeof import('expo-notifications');
    const { handleForegroundNotification } = require('../utils/notificationGate') as typeof import('../utils/notificationGate');
    const { routeByType } = require('../utils/notificationRouting') as typeof import('../utils/notificationRouting');
    Notifications.setNotificationHandler({
      handleNotification: handleForegroundNotification,
    });
    let foregroundSub: NotificationsTypes.Subscription | null = null;
    let responseSub: NotificationsTypes.Subscription | null = null;
    let cancelled = false;

    const selectThread = (id: string | null) => useChatStore.getState().selectThread(id);

    // Cold-start: app launched from killed state via notification tap (deferred after first frame)
    const task = InteractionManager.runAfterInteractions(() => {
      Notifications.getLastNotificationResponseAsync()
        .then((response: unknown) => {
          if (cancelled) return;
          const data = (response as { notification?: { request?: { content?: { data?: Record<string, string> } } } })
            ?.notification?.request?.content?.data;
          if (data) {
            routeByType(data, router, selectThread);
          }
        })
        .catch(() => {
          // silent
        });
    });

    // Foreground: system banner via setNotificationHandler; listener only for logging
    foregroundSub = Notifications.addNotificationReceivedListener((notification: unknown) => {
      const data = (notification as { request?: { content?: { data?: unknown } } })?.request?.content?.data;
      if (__DEV__) {
        console.log('[notifications] foreground received', data);
      }
    });

    // Background: user tapped banner while app in background
    responseSub = Notifications.addNotificationResponseReceivedListener((response: unknown) => {
      const data = (response as { notification?: { request?: { content?: { data?: Record<string, string> } } } })
        ?.notification?.request?.content?.data;
      if (data) {
        routeByType(data, router, selectThread);
      } else {
        if (__DEV__) {
          console.log('[notifications] response without data');
        }
        router.replace('/');
      }
    });

    return () => {
      cancelled = true;
      task.cancel();
      try {
        foregroundSub?.remove();
      } catch {
        // ignore cleanup errors
      }
      try {
        responseSub?.remove();
      } catch {
        // ignore cleanup errors
      }
    };
  }, [hasHydrated, isRouterReady, router]);

  useEffect(() => {
    if (!hasHydrated) return;
    const checkPermissionsAndUpdateStore = async () => {
      const perms: OSPermission[] =
        Platform.OS === 'web'
          ? ['notifications', 'camera', 'storage', 'background']
          : [
              'notifications',
              'camera',
              'microphone',
              'storage',
              'accessibility',
              'background',
              'phone',
              'contacts',
            ];
      const results = await Promise.all(
        perms.map(async (perm) => {
          try {
            const status = await checkPermission(perm);
            return [perm, status] as const;
          } catch {
            return null;
          }
        })
      );
      const updates: Partial<Record<OSPermission, OSPermissionStatus>> = {};
      for (const entry of results) {
        if (entry) {
          updates[entry[0]] = entry[1];
        }
      }
      useConfigStore.getState().setOSPermissions(updates);
    };
    // Cold startup optimization (WF-427-04): defer OS permission queries after first paint
    const task = InteractionManager.runAfterInteractions(() => {
      checkPermissionsAndUpdateStore();
    });
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        checkPermissionsAndUpdateStore();
      }
    });
    return () => {
      task.cancel();
      sub.remove();
    };
  }, [hasHydrated]);

  const inSetupGroup = segments[0] === 'setup';
  const isOAuthCallback = segments[0] === 'oauth-callback';
  const needsOnboarding = !isConfigured || !hasCompletedOnboarding;

  useEffect(() => {
    if (!hasHydrated || !isRouterReady) return;

    if (needsOnboarding && !inSetupGroup && !isOAuthCallback) {
      // User not configured/onboarded and not in setup/oauth-callback, redirect to /setup
      router.replace('/setup');
    } else if (!needsOnboarding && inSetupGroup && !isReplayingOnboarding) {
      // User onboarded and in setup (and not replaying from Settings), redirect back home /
      router.replace('/');
    }
  }, [hasHydrated, isRouterReady, needsOnboarding, inSetupGroup, isOAuthCallback, isReplayingOnboarding, router]);

  if (!hasHydrated || !chatHasHydrated || !isRouterReady || (needsOnboarding && !inSetupGroup && !isOAuthCallback) || (!needsOnboarding && inSetupGroup && !isReplayingOnboarding)) {
    return (
      <View style={styles.loadingContainer}>
        <ActivityIndicator size="large" color="#801D78" />
      </View>
    );
  }

  // If we are in first-launch setup or OAuth callback, render directly without Drawer.
  // During Settings replay (isConfigured && isReplayingOnboarding), keep Drawer mounted
  // so pushing /setup?replay=true does not swap the root navigator mid-session.
  if ((inSetupGroup && (!isReplayingOnboarding || needsOnboarding)) || isOAuthCallback) {
    return <Slot />;
  }

  const shouldShowWebview = isBrowserVisible && isBrowserRoute;
  const shouldMountWebview = hasVisitedBrowserRef.current;
  const WebViewComponent = shouldMountWebview ? getWebViewComponent() : null;
  const OfflineBannerComponent = hasShownOfflineBannerRef.current
    ? getOfflineBannerComponent()
    : null;
  const SafetyDialogComponent = hasShownSafetyDialogRef.current ? getSafetyDialogComponent() : null;
  const DecisionConsentDialogComponent = hasPendingDecisionConsent
    ? getDecisionConsentDialogComponent()
    : null;
  const SyncConflictModalComponent = hasSyncConflicts ? getSyncConflictModalComponent() : null;
  const FloatingOverlayRootComponent = isFloatingOverlayEnabled
    ? getFloatingOverlayRootComponent()
    : null;
  const shouldShowKillSwitch = isAgentRunActive || isAutomationRunning || killSwitchTriggered;
  const FloatingKillSwitchComponent = shouldShowKillSwitch
    ? getFloatingKillSwitchComponent()
    : null;
  const AccessibilityPermissionModalComponent = isAccessibilityModalVisible
    ? getAccessibilityPermissionModalComponent()
    : null;
  const shouldMountPerfHud =
    perfUiEnabled && perfHudMode !== 'off' && !isBrowserRoute && !shouldShowWebview;
  const PerformanceHudComponent = shouldMountPerfHud ? getPerformanceHudComponent() : null;

  const currentColors = THEME_COLORS[currentTheme] || THEME_COLORS.berry;
  const currentAurora = getAurora(currentAccent, currentTheme);

  return (
    <View style={{ flex: 1, backgroundColor: currentColors.background }}>
      {OfflineBannerComponent ? <OfflineBannerComponent /> : null}
      <Drawer
        drawerContent={renderDrawerContent}
        screenOptions={{
          drawerType: 'front',
          headerStyle: {
            backgroundColor: currentColors.background,
            borderBottomColor: currentColors.glassBorder,
            borderBottomWidth: StyleSheet.hairlineWidth,
            shadowColor: 'transparent',
            elevation: 0,
          },
          headerTitleStyle: {
            fontWeight: '900',
            color: currentAurora.acc1,
            fontSize: 16,
          },
          headerTintColor: currentColors.text,
          headerRight: renderHeaderRight,
          drawerStyle: {
            backgroundColor: currentColors.background,
            width: 290,
          },
        }}
      >
        {/* Wayfinder #173 Audit — Header Casing Source
           Titles via Drawer.Screen options.headerTitle (not filename): index:'VELA' 900 letterSpacing 3 #818cf8,
           settings:'Settings' 600 #e4e4e7, browser:'Browser' 600, tasks:'Tasks' 600.
           task-progress uses AuroraScreen internal header (title='Task Progress' Title Case) not Drawer.Screen.
           Spec #174: formatter rule — display titles are explicit Title Case headerTitle strings, weight 600 except VELA logo (900). */}
        <Drawer.Screen
          name="index"
          options={{
            headerTitle: 'VELA',
            headerTitleStyle: {
              fontWeight: '900',
              letterSpacing: 4,
              color: currentAurora.acc1,
              fontSize: 18,
            },
          }}
        />
        <Drawer.Screen
          name="settings"
          options={{
            headerShown: false,
          }}
        />
        <Drawer.Screen
          name="browser"
          options={{
            headerTitle: 'Browser',
            headerTitleStyle: {
              fontWeight: '600',
              color: currentColors.text,
              fontSize: 16,
            },
          }}
        />
        <Drawer.Screen
          name="tasks"
          options={{
            headerTitle: 'Task Scheduler',
            headerTitleStyle: {
              fontWeight: '600',
              color: currentColors.text,
              fontSize: 14,
              letterSpacing: 0,
            },
          }}
        />
        <Drawer.Screen
          name="journal"
          options={{
            headerTitle: 'Journal',
            headerTitleStyle: {
              fontWeight: '600',
              color: currentColors.text,
              fontSize: 16,
            },
          }}
        />
        <Drawer.Screen
          name="omni"
          options={{
            headerTitle: 'Omni Live',
            headerTitleStyle: {
              fontWeight: '600',
              color: currentColors.text,
              fontSize: 16,
            },
          }}
        />
        <Drawer.Screen
          name="gallery"
          options={{
            headerShown: false,
          }}
        />
        <Drawer.Screen
          name="decisions"
          options={{
            headerShown: false,
          }}
        />
        <Drawer.Screen
          name="setup"
          options={{
            headerShown: false,
            swipeEnabled: false,
            drawerItemStyle: { display: 'none' },
          }}
        />
      </Drawer>

      {/* Persistent WebView — always mounted, visibility toggled by offscreen positioning */}
      {WebViewComponent ? (
        <View
          style={persistentWebviewContainerStyle(shouldShowWebview)}
          pointerEvents={persistentWebviewPointerEvents(shouldShowWebview)}
        >
          <WebViewComponent
            ref={webViewRef}
            source={{ uri: currentUrl }}
            style={{ flex: 1 }}
            onLoadStart={handleWebViewLoadStart}
            onLoadEnd={handleWebViewLoadEnd}
            onError={handleWebViewLoadError}
            onMessage={handleWebViewMessage}
            onNavigationStateChange={(navState) => {
              useBrowserStore.getState().setNavState(
                navState.canGoBack,
                navState.canGoForward,
                navState.url,
                navState.title || ''
              );
            }}
            javaScriptEnabled
            domStorageEnabled
            startInLoadingState
          />
        </View>
      ) : null}
      {SafetyDialogComponent ? <SafetyDialogComponent /> : null}
      {DecisionConsentDialogComponent ? <DecisionConsentDialogComponent /> : null}
      {SyncConflictModalComponent ? <SyncConflictModalComponent /> : null}
      {FloatingOverlayRootComponent ? <FloatingOverlayRootComponent /> : null}
      {FloatingKillSwitchComponent ? <FloatingKillSwitchComponent /> : null}
      {AccessibilityPermissionModalComponent ? <AccessibilityPermissionModalComponent /> : null}
      {PerformanceHudComponent ? (
        <PerformanceHudComponent suppressed={isBrowserRoute || shouldShowWebview} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  loadingContainer: {
    flex: 1,
    backgroundColor: '#F2EAFA',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerRouteBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 16,
    borderWidth: 1,
  },
});
