import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { AppState, StyleSheet, Text } from 'react-native';

const mockPush = jest.fn();
const mockBack = jest.fn();
const mockClearAllTurnMetricsDb = jest.fn(async () => {});
const mockDbSelectRows = jest.fn((_table: unknown) => [] as unknown[]);

jest.mock('expo-router', () => {
  const mockReact = require('react');
  return {
    useRouter: () => ({ push: mockPush, back: mockBack }),
    useLocalSearchParams: () => ({}),
    useFocusEffect: (cb: () => void | (() => void)) => {
      mockReact.useEffect(() => {
        const cleanup = cb();
        return typeof cleanup === 'function' ? cleanup : undefined;
      }, []);
    },
  };
});

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));

jest.mock('react-native-safe-area-context', () => {
  const mockReact = require('react');
  return {
    useSafeAreaInsets: () => ({ top: 20, right: 0, bottom: 16, left: 0 }),
    SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
    SafeAreaView: ({ children, ...props }: Record<string, unknown>) =>
      mockReact.createElement('View', props, children),
  };
});

jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn(async () => true),
  shareAsync: jest.fn(async () => true),
}));

jest.mock('expo-clipboard', () => ({
  setStringAsync: jest.fn(async () => true),
}));

jest.mock('../utils/healthProbe', () => ({
  BACKEND_HEALTH_TIMEOUT_MS: 5000,
  healthProbeManager: {
    executeProbe: jest.fn(async () => true),
  },
}));

jest.mock('../utils/storageMetrics', () => {
  const actual = jest.requireActual('../utils/storageMetrics');
  return {
    ...actual,
    recordDatabaseSizeMib: jest.fn(async () => 4.25),
  };
});

jest.mock('../db/messageMetricsRepository', () => ({
  clearAllTurnMetricsDb: (...args: unknown[]) => mockClearAllTurnMetricsDb(...(args as [])),
  saveTurnMetrics: jest.fn(async () => {}),
  loadRecentTurnMetrics: jest.fn(async () => []),
}));

jest.mock('../db/client', () => ({
  db: {
    select: () => ({
      from: (table: unknown) => ({
        where: () => ({
          limit: async () => mockDbSelectRows(table),
          orderBy: async () => mockDbSelectRows(table),
        }),
        orderBy: async () => mockDbSelectRows(table),
      }),
    }),
  },
  expoDb: null,
  initializeDatabase: jest.fn(async () => {}),
  default: null,
}));

jest.mock('../utils/providers/models', () => ({
  fetchProviderModels: jest.fn(async () => ['model-1']),
  fetchCustomEndpointModels: jest.fn(async () => ({ models: [] })),
  testProviderConnection: jest.fn(async () => ({ ok: true, message: 'Connected' })),
  getCuratedModels: jest.fn(() => ['model-1']),
  trimBearerToken: jest.fn((k: string) => (k ? k.replace(/^bearer\s+/i, '').trim() : '')),
  isFreeModelId: jest.fn(() => false),
  OPENROUTER_FREE_MODEL: 'gpt-oss-120b:free',
  OPENROUTER_BASE_URL: 'https://openrouter.ai/api/v1',
}));

jest.mock('react-native-webview', () => ({
  WebView: 'WebView',
}));

jest.mock('expo-linear-gradient', () => ({
  LinearGradient: ({ children }: { children?: React.ReactNode }) => children ?? null,
}));

jest.mock('expo-file-system', () => ({
  documentDirectory: 'file:///mock-doc-dir/',
  getInfoAsync: jest.fn(async (path: string) => ({ exists: true, uri: path })),
  makeDirectoryAsync: jest.fn(async () => true),
  writeAsStringAsync: jest.fn(async () => true),
  copyAsync: jest.fn(async () => true),
  deleteAsync: jest.fn(async () => true),
  EncodingType: { UTF8: 'utf8' },
}));

jest.mock('expo-file-system/legacy', () => require('expo-file-system'));

import * as Clipboard from 'expo-clipboard';
import BubbleFooter from '../components/chat/BubbleFooter';
import MessageMetricsChip from '../components/chat/MessageMetricsChip';
import MessageOptionsModal from '../components/ui/MessageOptionsModal';
import PerformanceHud from '../components/perf/PerformanceHud';
import PerformanceSettingsScreen from '../app/settings/performance';
import CloudProvidersScreen from '../app/settings/cloud-providers';
import BrowserScreen from '../app/browser';
import ImageGalleryScreen from '../app/gallery';
import TaskProgressScreen from '../app/task-progress';
import { taskExecutions } from '../db/schema';
import { useConfigStore } from '../store/useConfigStore';
import { useOfflineStore } from '../store/useOfflineStore';
import useForegroundTaskStore from '../store/useForegroundTaskStore';
import {
  clearAllTurnMetrics,
  setTurnMetrics,
} from '../store/useTurnMetricsStore';
import { METRIC_NAMES } from '../utils/metricsCatalog';
import { counter, record, reset as resetMetrics } from '../utils/metrics';
import { perfTracker } from '../utils/perfTracker';
import { FONT_SIZES, THEME_COLORS, getAurora } from '../utils/theme';
import { healthProbeManager } from '../utils/healthProbe';
import { recordDatabaseSizeMib } from '../utils/storageMetrics';
import type { ChatTurnMetrics } from '../utils/chatTurnMetrics';

function makeTurn(overrides: Partial<ChatTurnMetrics> = {}): ChatTurnMetrics {
  return {
    messageId: 'msg-1',
    threadId: 'thread-1',
    engine: 'cloud',
    provider: 'gemini',
    model: 'gemini-2.5-flash',
    tapAt: 1000,
    requestAt: 1020,
    firstTokenAt: 1420,
    settledAt: 2220,
    ttftMs: 420,
    engineTtftMs: 400,
    modelLoadMs: null,
    totalMs: 1220,
    generationMs: 800,
    charsGenerated: 160,
    tokensGenerated: 40,
    promptTokens: 20,
    tokensPerSec: 50,
    charsPerSec: 200,
    maxIdleGapMs: 90,
    toolCount: 1,
    toolDurationMs: 120,
    retries: 0,
    outcome: 'completed',
    errorClass: null,
    isSimulated: false,
    ...overrides,
  };
}

function collectText(tree: renderer.ReactTestRenderer): string {
  return tree.root
    .findAllByType(Text)
    .map((node) => {
      const c = node.props.children;
      return Array.isArray(c) ? c.join('') : String(c ?? '');
    })
    .join('\n');
}

describe('User-facing performance UI', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useConfigStore.getState().clearConfig();
    useOfflineStore.getState().reset();
    useForegroundTaskStore.getState().dispatch({ type: 'RESET' });
    mockDbSelectRows.mockReturnValue([]);
    clearAllTurnMetrics();
    resetMetrics();
    perfTracker.reset();
  });

  describe('MessageMetricsChip', () => {
    it('returns null by default when showMessagePerfChip is false', () => {
      setTurnMetrics(makeTurn());
      let tree!: renderer.ReactTestRenderer;
      act(() => {
        tree = renderer.create(
          <MessageMetricsChip messageId="msg-1" colors={THEME_COLORS.berry} />
        );
      });
      expect(tree.toJSON()).toBeNull();
      act(() => tree.unmount());
    });

    it('stays hidden until the master performance switch is enabled', () => {
      useConfigStore.getState().setShowMessagePerfChip(true);
      useConfigStore.getState().setPerfHudMode('compact');
      setTurnMetrics(makeTurn());

      let chipTree!: renderer.ReactTestRenderer;
      act(() => {
        chipTree = renderer.create(
          <MessageMetricsChip messageId="msg-1" colors={THEME_COLORS.berry} />
        );
      });
      expect(chipTree.toJSON()).toBeNull();
      act(() => chipTree.unmount());

      let hudTree!: renderer.ReactTestRenderer;
      act(() => {
        hudTree = renderer.create(<PerformanceHud />);
      });
      expect(hudTree.toJSON()).toBeNull();
      act(() => hudTree.unmount());

      act(() => {
        useConfigStore.getState().setPerfUiEnabled(true);
      });
      act(() => {
        chipTree = renderer.create(
          <MessageMetricsChip messageId="msg-1" colors={THEME_COLORS.berry} />
        );
      });
      expect(collectText(chipTree)).toContain('420 ms');
      act(() => chipTree.unmount());
    });

    it('renders compact metrics and simulated provenance when enabled', () => {
      useConfigStore.getState().setPerfUiEnabled(true);
      useConfigStore.getState().setShowMessagePerfChip(true);
      setTurnMetrics(makeTurn({ isSimulated: true, tokensPerSec: null, charsPerSec: 180 }));
      let tree!: renderer.ReactTestRenderer;
      act(() => {
        tree = renderer.create(
          <MessageMetricsChip messageId="msg-1" colors={THEME_COLORS.berry} />
        );
      });
      const text = collectText(tree);
      expect(text).toContain('420 ms');
      expect(text).toContain('180 chars/s');
      expect(text).toContain('Simulated');
      act(() => tree.unmount());
    });

    it('hides empty-outcome turns and renders extra details when detailed mode is active', () => {
      useConfigStore.getState().setPerfUiEnabled(true);
      useConfigStore.getState().setShowMessagePerfChip(true);
      useConfigStore.getState().setPerfDetailLevel('detailed');
      setTurnMetrics(makeTurn({ outcome: 'empty' }));
      let emptyTree!: renderer.ReactTestRenderer;
      act(() => {
        emptyTree = renderer.create(
          <MessageMetricsChip messageId="msg-1" colors={THEME_COLORS.berry} />
        );
      });
      expect(emptyTree.toJSON()).toBeNull();
      act(() => emptyTree.unmount());

      setTurnMetrics(makeTurn({ outcome: 'completed', toolCount: 2 }));
      let detailTree!: renderer.ReactTestRenderer;
      act(() => {
        detailTree = renderer.create(
          <MessageMetricsChip messageId="msg-1" colors={THEME_COLORS.berry} />
        );
      });
      const text = collectText(detailTree);
      expect(text).toContain('Total 1.2 s');
      expect(text).toContain('2 tools');
      act(() => detailTree.unmount());
    });
  });

  describe('BubbleFooter chip gating', () => {
    const aurora = getAurora(undefined, 'berry');

    it('skips MessageMetricsChip completely when showPerfChip is false or message is user', () => {
      useConfigStore.getState().setPerfUiEnabled(true);
      useConfigStore.getState().setShowMessagePerfChip(true);
      setTurnMetrics(makeTurn({ messageId: 'msg-gated', ttftMs: 310 }));

      let gatedTree!: renderer.ReactTestRenderer;
      act(() => {
        gatedTree = renderer.create(
          <BubbleFooter
            messageId="msg-gated"
            createdAt="2026-01-01T12:00:00.000Z"
            isUser={false}
            aurora={aurora}
            colors={THEME_COLORS.berry}
            sizes={FONT_SIZES.medium}
            showPerfChip={false}
          />
        );
      });
      expect(gatedTree.root.findAllByType(MessageMetricsChip)).toHaveLength(0);
      expect(collectText(gatedTree)).not.toContain('310 ms');
      act(() => gatedTree.unmount());

      let userTree!: renderer.ReactTestRenderer;
      act(() => {
        userTree = renderer.create(
          <BubbleFooter
            messageId="msg-gated"
            createdAt="2026-01-01T12:00:00.000Z"
            isUser={true}
            aurora={aurora}
            colors={THEME_COLORS.berry}
            sizes={FONT_SIZES.medium}
            showPerfChip={true}
          />
        );
      });
      expect(userTree.root.findAllByType(MessageMetricsChip)).toHaveLength(0);
      act(() => userTree.unmount());

      let visibleTree!: renderer.ReactTestRenderer;
      act(() => {
        visibleTree = renderer.create(
          <BubbleFooter
            messageId="msg-gated"
            createdAt="2026-01-01T12:00:00.000Z"
            isUser={false}
            aurora={aurora}
            colors={THEME_COLORS.berry}
            sizes={FONT_SIZES.medium}
            showPerfChip={true}
          />
        );
      });
      expect(visibleTree.root.findAllByType(MessageMetricsChip)).toHaveLength(1);
      expect(collectText(visibleTree)).toContain('310 ms');
      act(() => visibleTree.unmount());
    });
  });

  describe('MessageOptionsModal stats section', () => {
    it('shows message stats for assistant messages and copies stats to clipboard', async () => {
      jest.useFakeTimers();
      useConfigStore.getState().setPerfUiEnabled(true);
      setTurnMetrics(makeTurn({ model: 'gemini-2.5-pro', retries: 1, toolCount: 2 }));
      let tree!: renderer.ReactTestRenderer;
      act(() => {
        tree = renderer.create(
          <MessageOptionsModal
            visible={true}
            onClose={jest.fn()}
            onDownloadMd={jest.fn()}
            onRegenerate={jest.fn()}
            onToggleRaw={jest.fn()}
            onBranch={jest.fn()}
            onCopyText={jest.fn()}
            onCopyCode={jest.fn()}
            onShare={jest.fn()}
            onShowInfo={jest.fn()}
            messageId="msg-1"
            messageContent="Hello world"
            themeColors={THEME_COLORS.berry}
            isRaw={false}
            isUser={false}
          />
        );
      });
      const text = collectText(tree);
      expect(text).toContain('Message stats');
      expect(text).toContain('gemini-2.5-pro');
      expect(text).toContain('1.2 s');
      expect(text).toContain('420 ms');

      const copyBtn = tree.root.findByProps({ accessibilityLabel: 'Copy message stats' });
      act(() => {
        copyBtn.props.onPress();
      });
      expect(Clipboard.setStringAsync).toHaveBeenCalledWith(
        expect.stringContaining('Response time: 1.2 s')
      );
      act(() => {
        jest.runOnlyPendingTimers();
        tree.unmount();
      });
      jest.useRealTimers();
    });

    it('hides message stats and copy when the master performance switch is off', () => {
      setTurnMetrics(makeTurn({ model: 'gemini-2.5-pro' }));
      let tree!: renderer.ReactTestRenderer;
      act(() => {
        tree = renderer.create(
          <MessageOptionsModal
            visible={true}
            onClose={jest.fn()}
            onDownloadMd={jest.fn()}
            onRegenerate={jest.fn()}
            onToggleRaw={jest.fn()}
            onBranch={jest.fn()}
            onCopyText={jest.fn()}
            onCopyCode={jest.fn()}
            onShare={jest.fn()}
            onShowInfo={jest.fn()}
            messageId="msg-1"
            messageContent="Hello world"
            themeColors={THEME_COLORS.berry}
            isRaw={false}
            isUser={false}
          />
        );
      });
      expect(collectText(tree)).not.toContain('Message stats');
      expect(tree.root.findAllByProps({ accessibilityLabel: 'Copy message stats' })).toHaveLength(0);
      act(() => tree.unmount());
    });

    it('hides Message stats and assistant-only actions when isUser is true', () => {
      setTurnMetrics(makeTurn({ messageId: 'user-msg-1' }));
      let tree!: renderer.ReactTestRenderer;
      act(() => {
        tree = renderer.create(
          <MessageOptionsModal
            visible={true}
            onClose={jest.fn()}
            onDownloadMd={jest.fn()}
            onRegenerate={jest.fn()}
            onToggleRaw={jest.fn()}
            onBranch={jest.fn()}
            onCopyText={jest.fn()}
            onCopyCode={jest.fn()}
            onShare={jest.fn()}
            onShowInfo={jest.fn()}
            messageId="user-msg-1"
            messageContent="User prompt"
            themeColors={THEME_COLORS.berry}
            isRaw={false}
            isUser={true}
          />
        );
      });
      const text = collectText(tree);
      expect(text).not.toContain('Message stats');
      expect(text).not.toContain('Regenerate Response');
      expect(text).not.toContain('Share');
      expect(text).not.toContain('Response Info');
      expect(text).toContain('Branch Conversation');
      expect(text).toContain('Copy Message');
      act(() => tree.unmount());
    });

    it('clears pending dismiss timer on unmount without firing auto-dismiss', () => {
      jest.useFakeTimers();
      const onCopyText = jest.fn();
      const onClose = jest.fn();
      let tree!: renderer.ReactTestRenderer;
      try {
        act(() => {
          tree = renderer.create(
            <MessageOptionsModal
              visible={true}
              onClose={onClose}
              onDownloadMd={jest.fn()}
              onRegenerate={jest.fn()}
              onToggleRaw={jest.fn()}
              onBranch={jest.fn()}
              onCopyText={onCopyText}
              onCopyCode={jest.fn()}
              onShare={jest.fn()}
              onShowInfo={jest.fn()}
              messageId="msg-timer"
              messageContent="Hello"
              themeColors={THEME_COLORS.berry}
              isRaw={false}
              isUser={false}
            />
          );
        });

        const copyTextBtn = tree.root.findByProps({ accessibilityLabel: 'Copy Message' });
        act(() => {
          copyTextBtn.props.onPress();
        });
        expect(onCopyText).toHaveBeenCalledTimes(1);
        expect(onClose).not.toHaveBeenCalled();

        act(() => {
          tree.unmount();
        });
        act(() => {
          jest.advanceTimersByTime(1000);
        });
        expect(onClose).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('PerformanceHud', () => {
    it('is hidden when off or suppressed, and expands cleanly when tapped', () => {
      let offTree!: renderer.ReactTestRenderer;
      act(() => {
        offTree = renderer.create(<PerformanceHud />);
      });
      expect(offTree.toJSON()).toBeNull();
      act(() => offTree.unmount());

      useConfigStore.getState().setPerfUiEnabled(true);
      useConfigStore.getState().setPerfHudMode('compact');
      setTurnMetrics(makeTurn({ ttftMs: 250 }));

      let suppressedTree!: renderer.ReactTestRenderer;
      act(() => {
        suppressedTree = renderer.create(<PerformanceHud suppressed />);
      });
      expect(suppressedTree.toJSON()).toBeNull();
      act(() => suppressedTree.unmount());

      let hudTree!: renderer.ReactTestRenderer;
      try {
        act(() => {
          hudTree = renderer.create(<PerformanceHud />);
        });
        expect(collectText(hudTree)).toContain('First text 250 ms');

        const expandBtn = hudTree.root.find(
          (n) =>
            typeof n.props.accessibilityLabel === 'string' &&
            n.props.accessibilityLabel.includes('Expand overlay') &&
            typeof n.props.onPress === 'function'
        );
        act(() => {
          expandBtn.props.onPress();
        });
        expect(useConfigStore.getState().perfHudMode).toBe('expanded');
        expect(collectText(hudTree)).toContain('Open Diagnostics');

        const navBtn = hudTree.root.findByProps({
          accessibilityLabel: 'Open Performance and Diagnostics settings',
        });
        act(() => {
          navBtn.props.onPress();
        });
        expect(mockPush).toHaveBeenCalledWith('/settings/performance');
      } finally {
        act(() => hudTree?.unmount());
      }
    });

    it('reads latest FPS sample, surfaces longTasks, pauses in background, and meets 44dp hit targets', () => {
      jest.useFakeTimers();
      let appStateListener: ((state: string) => void) | null = null;
      const removeSub = jest.fn();
      const originalState = AppState.currentState;
      Object.defineProperty(AppState, 'currentState', { configurable: true, value: 'active' });
      const addListenerSpy = jest
        .spyOn(AppState, 'addEventListener')
        .mockImplementation((_event, handler) => {
          appStateListener = handler as (state: string) => void;
          return { remove: removeSub } as unknown as ReturnType<typeof AppState.addEventListener>;
        });

      useConfigStore.getState().setPerfUiEnabled(true);
      useConfigStore.getState().setPerfHudMode('compact');
      record(METRIC_NAMES.UI_FPS, 60);
      record(METRIC_NAMES.UI_FPS, 42);
      counter(METRIC_NAMES.TASKS_LONG_COUNT).inc(2);

      let hudTree!: renderer.ReactTestRenderer;
      try {
        act(() => {
          hudTree = renderer.create(<PerformanceHud />);
        });
        const compactText = collectText(hudTree);
        expect(compactText).toContain('42 fps');
        expect(compactText).not.toContain('60 fps');
        expect(compactText).toContain('2 slow');

        const compactBtn = hudTree.root.find(
          (n) =>
            typeof n.props.accessibilityLabel === 'string' &&
            n.props.accessibilityLabel.includes('Expand overlay')
        );
        const compactFlat = StyleSheet.flatten(compactBtn.props.style);
        expect(compactFlat.minHeight).toBeGreaterThanOrEqual(44);

        act(() => {
          compactBtn.props.onPress();
        });
        expect(collectText(hudTree)).toContain('Long tasks');
        expect(collectText(hudTree)).toContain('2');

        for (const label of [
          'Collapse performance overlay',
          'Hide performance overlay',
          'Open Performance and Diagnostics settings',
        ]) {
          const btn = hudTree.root.findByProps({ accessibilityLabel: label });
          const flat = StyleSheet.flatten(btn.props.style);
          expect(flat.minHeight).toBeGreaterThanOrEqual(44);
        }

        Object.defineProperty(AppState, 'currentState', { configurable: true, value: 'background' });
        act(() => {
          appStateListener?.('background');
        });
        record(METRIC_NAMES.UI_FPS, 19);
        act(() => {
          jest.advanceTimersByTime(3000);
        });
        expect(collectText(hudTree)).toContain('42 fps');

        Object.defineProperty(AppState, 'currentState', { configurable: true, value: 'active' });
        act(() => {
          appStateListener?.('active');
        });
        expect(collectText(hudTree)).toContain('19 fps');
      } finally {
        addListenerSpy.mockRestore();
        Object.defineProperty(AppState, 'currentState', { configurable: true, value: originalState });
        act(() => hudTree?.unmount());
        jest.useRealTimers();
      }
    });
  });

  describe('PerformanceSettingsScreen', () => {
    it('renders honest empty state with zero samples and reports unsupported heap cleanly', async () => {
      const heapSpy = jest.spyOn(perfTracker, 'isHeapMemorySupported').mockReturnValue(false);
      let tree!: renderer.ReactTestRenderer;
      await act(async () => {
        tree = renderer.create(<PerformanceSettingsScreen />);
        await Promise.resolve();
      });
      const text = collectText(tree);
      expect(text).toContain('No data recorded yet');
      expect(text).toContain('Unavailable on device runtime');
      expect(text).toContain('No responses recorded yet. Send a message to start tracking.');
      expect(recordDatabaseSizeMib).toHaveBeenCalled();
      heapSpy.mockRestore();
      act(() => tree.unmount());
    });

    it('displays recorded metrics, toggles detailed mode, copies inline feedback, and clears via modal', async () => {
      record(METRIC_NAMES.CHAT_SEND_TAP_TO_FIRST_TOKEN_MS, 500);
      record(METRIC_NAMES.UI_FPS, 60);
      counter(METRIC_NAMES.STORAGE_QUERY_COUNT).inc(1);
      record(METRIC_NAMES.STORAGE_QUERY_DURATION, 12);
      setTurnMetrics(makeTurn({ messageId: 'recent-1', model: 'claude-3.7' }));

      let tree!: renderer.ReactTestRenderer;
      await act(async () => {
        tree = renderer.create(<PerformanceSettingsScreen />);
        await Promise.resolve();
      });

      const textBefore = collectText(tree);
      expect(textBefore).toContain('All measured budgets healthy');
      expect(textBefore).toContain('500 ms (Fast)');
      expect(textBefore).toContain('60 fps');
      expect(textBefore).toContain('claude-3.7');
      expect(textBefore).not.toContain('Median (p50)');

      const detailedBtn = tree.root.findByProps({ accessibilityLabel: 'Detailed' });
      act(() => {
        detailedBtn.props.onPress();
      });
      expect(useConfigStore.getState().perfDetailLevel).toBe('detailed');
      expect(collectText(tree)).toContain('Turn settle p95');

      const probeBtn = tree.root.findByProps({ accessibilityLabel: 'Run live health check' });
      await act(async () => {
        await probeBtn.props.onPress();
      });
      expect(healthProbeManager.executeProbe).toHaveBeenCalledTimes(1);

      const copyBtn = tree.root.findByProps({ accessibilityLabel: 'Copy diagnostics report' });
      await act(async () => {
        await copyBtn.props.onPress();
      });
      expect(Clipboard.setStringAsync).toHaveBeenCalledWith(
        expect.stringContaining('500 ms (Fast)')
      );
      expect(Clipboard.setStringAsync).toHaveBeenCalledWith(
        expect.stringContaining('cloud (completed): TTFT 420 ms')
      );
      expect(collectText(tree)).toContain('Diagnostics report copied');

      const clearBtn = tree.root.findByProps({ accessibilityLabel: 'Clear metrics history' });
      act(() => {
        clearBtn.props.onPress();
      });
      expect(collectText(tree)).toContain('Clear Metrics History');

      const confirmClearBtn = tree.root.findByProps({
        accessibilityLabel: 'Confirm clear metrics history',
      });
      await act(async () => {
        await confirmClearBtn.props.onPress();
      });
      expect(mockClearAllTurnMetricsDb).toHaveBeenCalled();
      expect(collectText(tree)).toContain('No data recorded yet');

      act(() => tree.unmount());
    });
  });

  describe('Contextual screen performance readouts', () => {
    it('renders Session Cloud Speed readout in CloudProvidersScreen', async () => {
      let emptyTree!: renderer.ReactTestRenderer;
      await act(async () => {
        emptyTree = renderer.create(<CloudProvidersScreen />);
        await Promise.resolve();
      });
      const emptyText = collectText(emptyTree);
      expect(emptyText).toContain('Session Cloud Speed');
      expect(emptyText).toContain('Not recorded');
      act(() => emptyTree.unmount());

      setTurnMetrics(
        makeTurn({
          messageId: 'cloud-turn-1',
          engine: 'cloud',
          ttftMs: 280,
          totalMs: 1400,
          tokensPerSec: 64.5,
        })
      );
      let filledTree!: renderer.ReactTestRenderer;
      await act(async () => {
        filledTree = renderer.create(<CloudProvidersScreen />);
        await Promise.resolve();
      });
      const filledText = collectText(filledTree);
      expect(filledText).toContain('280 ms');
      expect(filledText).toContain('65 tok/s');
      act(() => filledTree.unmount());
    });

    it('renders Last page load readout in BrowserScreen', () => {
      let emptyTree!: renderer.ReactTestRenderer;
      act(() => {
        emptyTree = renderer.create(<BrowserScreen />);
      });
      expect(collectText(emptyTree)).toContain('Last page load');
      expect(collectText(emptyTree)).toContain('Not recorded');
      act(() => emptyTree.unmount());

      record(METRIC_NAMES.BROWSER_PAGE_LOAD_MS, 640);
      let filledTree!: renderer.ReactTestRenderer;
      act(() => {
        filledTree = renderer.create(<BrowserScreen />);
      });
      expect(collectText(filledTree)).toContain('640 ms');
      act(() => filledTree.unmount());
    });

    it('renders Last image generation readout in ImageGalleryScreen', () => {
      let emptyTree!: renderer.ReactTestRenderer;
      act(() => {
        emptyTree = renderer.create(<ImageGalleryScreen />);
      });
      expect(collectText(emptyTree)).toContain('Last image generation');
      expect(collectText(emptyTree)).toContain('Not recorded');
      act(() => emptyTree.unmount());

      record(METRIC_NAMES.IMG_GENERATE_MS, 1850);
      let filledTree!: renderer.ReactTestRenderer;
      act(() => {
        filledTree = renderer.create(<ImageGalleryScreen />);
      });
      expect(collectText(filledTree)).toContain('1.9 s');
      act(() => filledTree.unmount());
    });

    it('renders tabular-nums Elapsed duration readout in TaskProgressScreen', async () => {
      const completedAt = Date.now();
      const startedAt = completedAt - 4200;
      mockDbSelectRows.mockImplementation((table: unknown) =>
        table === taskExecutions
          ? [
              {
                id: 'exec-1',
                task_id: 'task-1',
                status: 'completed',
                started_at: startedAt,
                completed_at: completedAt,
              },
            ]
          : []
      );
      useForegroundTaskStore.setState({
        phase: { status: 'completed', execution_id: 'exec-1', stepCount: 1 },
        execution_id: 'exec-1',
        currentStep: 1,
        isRunning: false,
        isCancelled: false,
        isPaused: false,
        awaitingApproval: false,
        lastAction: 'run',
        task_plan: {
          task_id: 'task-1',
          steps: [{ id: 's1', description: 'Step 1', action: 'run' }],
        },
      });

      let tree!: renderer.ReactTestRenderer;
      await act(async () => {
        tree = renderer.create(<TaskProgressScreen />);
        await Promise.resolve();
      });
      const text = collectText(tree);
      expect(text).toContain('Elapsed:');
      expect(text).toContain('4.2 s');
      const elapsedNode = tree.root.find(
        (n) => n.type === Text && n.props.children === '4.2 s'
      );
      const flat = StyleSheet.flatten(elapsedNode.props.style);
      expect(flat.fontVariant).toEqual(['tabular-nums']);
      act(() => tree.unmount());
    });
  });
});
