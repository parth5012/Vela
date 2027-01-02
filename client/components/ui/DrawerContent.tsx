import React from 'react';
import {
  View,
  Text,
  Pressable,
  ScrollView,
  ActivityIndicator,
} from 'react-native';
import { styles } from './drawerContentStyles';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter, useNavigation } from 'expo-router';
import { useConfigStore } from '../../store/useConfigStore';
import { useChatStore } from '../../store/useChatStore';
import type { Thread } from '../../types/chat';
import { useBrowserStore } from '../../store/useBrowserStore';
import ThreadOptionsModal from './ThreadOptionsModal';
import ThreadRow from './ThreadRow';
import PressableScale from './PressableScale';
import { PRESS_SCALE } from '../../utils/motion';
import { useShallow } from 'zustand/react/shallow';
import { THEME_COLORS, ACCENT_COLORS, getAurora } from '../../utils/theme';
import { syncHistoryWithBackend, fetchMoreThreads } from '../../utils/history';
import { isActiveStreamPhase } from '../../utils/streamPhase';
import { useStreamPhaseStore, type StreamPhaseState } from '../../store/useStreamPhaseStore';

const EMPTY_STREAM_IDS: string[] = [];
const EMPTY_STREAM_ID_SET: ReadonlySet<string> = new Set();

function selectActiveStreamIds(state: StreamPhaseState): string[] {
  let activeIds: string[] | null = null;
  for (const id in state.phases) {
    if (
      Object.prototype.hasOwnProperty.call(state.phases, id) &&
      isActiveStreamPhase(state.phases[id])
    ) {
      if (activeIds === null) {
        activeIds = [id];
      } else {
        activeIds.push(id);
      }
    }
  }
  if (activeIds === null) return EMPTY_STREAM_IDS;
  if (activeIds.length > 1) activeIds.sort();
  return activeIds;
}

type DrawerHistoryEntry = { type?: string; status?: 'open' | 'closed' };
type DrawerNavState = { history?: DrawerHistoryEntry[]; default?: 'open' | 'closed' };

function isDrawerContentOpen(state: unknown): boolean {
  if (!state || typeof state !== 'object' || !('history' in state)) {
    return true;
  }
  const navState = state as DrawerNavState;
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

/**
 * Wayfinder #173 Audit — Drawer
 * Recent chats: derived from useChatStore threads sorted pinned-first then updated_at desc (isNaN-guarded).
 * Each thread: title + is_pinned prefix '📌 ' + streaming ActivityIndicator + timestamp via formatDistanceToNow (not date-fns).
 * No swipe-to-delete yet (needs gesture lib); overflow via ThreadOptionsModal onLongPress 450ms (delayLongPress={450}).
 * Browser top placement verified: isBrowserActive accent borderLeft aurora.acc1 — no move.
 * Spec #174: timestamp 'Xm ago' (just now/5m ago/3h ago/2d ago) as threadTimestamp 11px colors.textDark under title; threadItem flex row space-between 10/12 padding 6 radius; active bg colors.card text 500, muted textMuted, pinned 600; footer 4 items Chat/Refresh/Tasks/Settings each Pressable accessibilityRole button minHeight 48 textMuted pressed bg colors.card; sectionTitle 11px 700 uppercase textDark; WCAG AA textMuted #a9a6c8 on bg #0b0b1a >4.5:1.
 */
export default function DrawerContent(props?: any) {
  const threads = useChatStore((state) => state.threads);
  const activeThreadId = useChatStore((state) => state.activeThreadId);
  const threadListMeta = useChatStore((state) => state.threadListMeta);
  const selectThread = useChatStore((state) => state.selectThread);
  const activeStreamIds = useStreamPhaseStore(useShallow(selectActiveStreamIds));
  const apiUrl = useConfigStore((state) => state.apiUrl);
  const theme = useConfigStore((state) => state.theme);
  const accentColor = useConfigStore((state) => state.accentColor);
  const shouldRenderThreads = isDrawerContentOpen(props?.state);
  const currentUrl = useBrowserStore((s) => s.currentUrl);
  const pageTitle = useBrowserStore((s) => s.pageTitle);
  const aiStatus = useBrowserStore((s) => s.aiStatus);
  const router = useRouter();
  const navigation = useNavigation<any>();

  const [isSyncing, setIsSyncing] = React.useState(false);
  const [isLoadingMore, setIsLoadingMore] = React.useState(false);

  const handleLoadMoreThreads = React.useCallback(async () => {
    if (isLoadingMore || !threadListMeta.hasMore) return;
    setIsLoadingMore(true);
    try {
      const { apiUrl: latestApiUrl, apiKey } = useConfigStore.getState();
      await fetchMoreThreads(latestApiUrl, apiKey);
    } finally {
      setIsLoadingMore(false);
    }
  }, [isLoadingMore, threadListMeta.hasMore]);

  const handleRefresh = async () => {
    if (isSyncing) return;
    setIsSyncing(true);
    try {
      const { apiUrl: latestApiUrl, apiKey } = useConfigStore.getState();
      await syncHistoryWithBackend(latestApiUrl, apiKey);
    } catch (err) {
      console.error('[DrawerContent] Error refreshing chats:', err);
    } finally {
      setIsSyncing(false);
    }
  };

  const colors = THEME_COLORS[theme] || THEME_COLORS.berry;
  const accentHex = ACCENT_COLORS[accentColor] || ACCENT_COLORS.indigo;
  const aurora = getAurora(accentColor, theme);
  const activeStreamIdSet = React.useMemo<ReadonlySet<string>>(
    () => (activeStreamIds.length === 0 ? EMPTY_STREAM_ID_SET : new Set(activeStreamIds)),
    [activeStreamIds]
  );

  const isBrowserActive = currentUrl !== 'about:blank';
  const displayTitle = pageTitle && pageTitle.trim().length > 0 ? pageTitle : 'Browser';

  const [optionsVisible, setOptionsVisible] = React.useState(false);
  const [selectedThread, setSelectedThread] = React.useState<Thread | null>(null);

  const handleOpenOptions = React.useCallback((thread: Thread) => {
    setSelectedThread(thread);
    setOptionsVisible(true);
  }, []);

  const handleCloseOptions = React.useCallback(() => {
    setOptionsVisible(false);
    setSelectedThread(null);
  }, []);

  const handleNewChat = () => {
    selectThread(null);
    router.navigate('/');
    if (typeof navigation.closeDrawer === 'function') {
      navigation.closeDrawer();
    }
  };

  const handleSelectThread = React.useCallback(
    (id: string) => {
      selectThread(id);
      router.navigate('/');
      if (typeof navigation.closeDrawer === 'function') {
        navigation.closeDrawer();
      }
    },
    [selectThread, router, navigation]
  );

  const handleSettings = () => {
    router.navigate('/settings');
    if (typeof navigation.closeDrawer === 'function') {
      navigation.closeDrawer();
    }
  };

const handleBrowser = () => {
  router.navigate('/browser');
  if (typeof navigation.closeDrawer === 'function') {
    navigation.closeDrawer();
  }
};

const handleTasks = () => {
  router.navigate('/tasks');
  if (typeof navigation.closeDrawer === 'function') {
    navigation.closeDrawer();
  }
};

const handleJournal = () => {
  router.navigate('/journal');
  if (typeof navigation.closeDrawer === 'function') {
    navigation.closeDrawer();
  }
};

const handleOmni = () => {
  router.navigate('/omni');
  if (typeof navigation.closeDrawer === 'function') {
    navigation.closeDrawer();
  }
};

const handleGallery = () => {
  router.navigate('/gallery');
  if (typeof navigation.closeDrawer === 'function') {
    navigation.closeDrawer();
  }
};

const handleDecisions = () => {
  router.navigate('/decisions');
  if (typeof navigation.closeDrawer === 'function') {
    navigation.closeDrawer();
  }
};

  const sortedThreads = React.useMemo(() => {
    if (!shouldRenderThreads) return [];
    const list = Array.isArray(threads) ? threads : [];
    return [...list].sort((a, b) => {
      if (a?.is_pinned && !b?.is_pinned) return -1;
      if (!a?.is_pinned && b?.is_pinned) return 1;
      const timeA = a?.updated_at ? new Date(a.updated_at).getTime() : 0;
      const timeB = b?.updated_at ? new Date(b.updated_at).getTime() : 0;
      // Fallback to 0 if date is invalid (isNaN)
      const valA = isNaN(timeA) ? 0 : timeA;
      const valB = isNaN(timeB) ? 0 : timeB;
      return valB - valA;
    });
  }, [shouldRenderThreads, threads]);

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]}>
      <Pressable
        style={[styles.header, { borderBottomColor: colors.border }]}
        onPress={() => {
          router.navigate('/');
          if (typeof navigation?.closeDrawer === 'function') {
            navigation.closeDrawer();
          }
        }}
      >
        <Text style={[styles.logo, { color: aurora.acc1 }]}>VELA</Text>
        <Text style={[styles.nodeStatus, { color: colors.textDark }]} numberOfLines={1}>
          Node: {(apiUrl || '').replace(/^https?:\/\//, '')}
        </Text>
      </Pressable>

      {/* Browser — prominent top placement per #156 */}
      <PressableScale
        scaleTo={PRESS_SCALE.card}
        accessibilityRole="button"
        accessibilityLabel="Open Browser"
        onPress={handleBrowser}
        style={[
          styles.browserRow,
          {
            backgroundColor: isBrowserActive ? colors.card : colors.bubbleAssistant,
            borderColor: isBrowserActive ? aurora.acc1 + '44' : colors.border,
          },
        ]}
      >
        <View style={styles.browserRowInner}>
          <Text style={[styles.browserIcon]}>🌐</Text>
          <View style={styles.browserTextCol}>
            <View style={styles.browserTitleRow}>
              {isBrowserActive ? <View style={[styles.browserDot, { backgroundColor: aurora.acc1 }]} /> : null}
              <Text
                style={[
                  styles.browserTitle,
                  { color: isBrowserActive ? colors.text : colors.textMuted },
                ]}
                numberOfLines={1}
              >
                {displayTitle}
              </Text>
            </View>
            {aiStatus !== null ? (
              <View style={styles.browserAiRow}>
                <View style={[styles.pulsingDot, { backgroundColor: aurora.acc1 }]} />
                <Text
                  style={[styles.browserAiText, { color: colors.textMuted }]}
                  numberOfLines={1}
                >
                  {aiStatus}
                </Text>
              </View>
            ) : isBrowserActive ? (
              <Text style={[styles.browserUrl, { color: colors.textDark }]} numberOfLines={1}>
                {currentUrl}
              </Text>
            ) : (
              <Text style={[styles.browserUrl, { color: colors.textDark }]} numberOfLines={1}>
                No page loaded
              </Text>
            )}
          </View>
          {aiStatus !== null ? (
            <ActivityIndicator size="small" color={aurora.acc1} style={{ marginLeft: 8 }} />
          ) : null}
        </View>
      </PressableScale>

      <PressableScale
        scaleTo={PRESS_SCALE.button}
        style={[
          styles.newChatButton, 
          { backgroundColor: colors.card, borderColor: colors.border },
        ]}
        onPress={handleNewChat}
        accessibilityRole="button"
      >
        <Text style={[styles.newChatButtonText, { color: colors.text }]}>+ New Conversation</Text>
      </PressableScale>

      <ScrollView style={styles.threadsContainer} contentContainerStyle={styles.threadsContent}>
        <Text style={[styles.sectionTitle, { color: colors.textDark }]}>Recent Chats</Text>
        {!shouldRenderThreads ? null : sortedThreads.length === 0 ? (
          <Text style={[styles.emptyText, { color: colors.textDark }]}>No chats yet</Text>
        ) : (
          <>
            {sortedThreads.map((thread) => (
              <ThreadRow
                key={thread.id}
                thread={thread}
                isActive={thread.id === activeThreadId}
                streaming={activeStreamIdSet.has(thread.id)}
                colors={colors}
                accentHex={accentHex}
                onSelect={handleSelectThread}
                onOpenOptions={handleOpenOptions}
              />
            ))}
            {threadListMeta.hasMore ? (
              <PressableScale
                scaleTo={PRESS_SCALE.button}
                accessibilityRole="button"
                accessibilityLabel="Load more threads"
                disabled={isLoadingMore}
                onPress={handleLoadMoreThreads}
                style={[
                  styles.newChatButton,
                  {
                    backgroundColor: colors.card,
                    borderColor: colors.border,
                    opacity: isLoadingMore ? 0.6 : 1,
                  },
                ]}
              >
                <Text style={[styles.newChatButtonText, { color: colors.textMuted }]}>
                  {isLoadingMore ? 'Loading more threads…' : 'Load more threads'}
                </Text>
              </PressableScale>
            ) : null}
          </>
        )}
      </ScrollView>

      <View style={[styles.footer, { borderTopColor: colors.border }]}>
        <ScrollView
          style={styles.footerScroll}
          contentContainerStyle={styles.footerScrollContent}
          showsVerticalScrollIndicator={false}
        >
        <PressableScale
          scaleTo={PRESS_SCALE.row}
          accessibilityRole="button"
          style={styles.settingsButton}
          onPress={() => {
            router.navigate('/');
            if (typeof navigation.closeDrawer === 'function') {
              navigation.closeDrawer();
            }
          }}
        >
          <Text style={[styles.settingsButtonText, { color: colors.textMuted }]}>💬 Chat</Text>
        </PressableScale>
        <PressableScale
          scaleTo={PRESS_SCALE.row}
          accessibilityRole="button"
          style={[styles.settingsButton, { flexDirection: 'row', alignItems: 'center' }]}
          onPress={handleRefresh}
          disabled={isSyncing}
        >
          {isSyncing ? (
            <ActivityIndicator size="small" color={aurora.acc1} style={{ marginRight: 10 }} />
          ) : (
            <Text style={{ marginRight: 10, fontSize: 14 }}>🔄</Text>
          )}
          <Text style={[styles.settingsButtonText, { color: colors.textMuted }]}>
            {isSyncing ? 'Syncing...' : 'Refresh Chats'}
          </Text>
        </PressableScale>
        <PressableScale
          scaleTo={PRESS_SCALE.row}
          accessibilityRole="button"
          style={styles.settingsButton}
          onPress={handleTasks}
        >
          <Text style={[styles.settingsButtonText, { color: colors.textMuted }]}>📋 Tasks</Text>
        </PressableScale>
        <PressableScale
          scaleTo={PRESS_SCALE.row}
          accessibilityRole="button"
          style={styles.settingsButton}
          onPress={handleJournal}
        >
          <Text style={[styles.settingsButtonText, { color: colors.textMuted }]}>📝 Journal</Text>
        </PressableScale>
        <PressableScale
          scaleTo={PRESS_SCALE.row}
          accessibilityRole="button"
          style={styles.settingsButton}
          onPress={handleOmni}
        >
          <Text style={[styles.settingsButtonText, { color: colors.textMuted }]}>🎙️ Omni Live</Text>
        </PressableScale>
        <PressableScale
          scaleTo={PRESS_SCALE.row}
          accessibilityRole="button"
          style={styles.settingsButton}
          onPress={handleGallery}
        >
          <Text style={[styles.settingsButtonText, { color: colors.textMuted }]}>🎨 Gallery</Text>
        </PressableScale>
        <PressableScale
          scaleTo={PRESS_SCALE.row}
          accessibilityRole="button"
          style={styles.settingsButton}
          onPress={handleDecisions}
        >
          <Text style={[styles.settingsButtonText, { color: colors.textMuted }]}>⚡ Decisions</Text>
        </PressableScale>
        <PressableScale
          scaleTo={PRESS_SCALE.row}
          accessibilityRole="button"
          style={styles.settingsButton}
          onPress={handleSettings}
        >
          <Text style={[styles.settingsButtonText, { color: colors.textMuted }]}>⚙ Settings</Text>
        </PressableScale>
        </ScrollView>
      </View>

      <ThreadOptionsModal
        visible={optionsVisible}
        thread={selectedThread}
        onClose={handleCloseOptions}
      />
    </SafeAreaView>
  );
}
