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

jest.mock('../db/chatRepository', () => ({
  saveThread: jest.fn(async () => {}),
  saveThreads: jest.fn(async () => {}),
  saveMessage: jest.fn(async () => {}),
  saveMessages: jest.fn(async () => {}),
  deleteThreadLocal: jest.fn(async () => {}),
  deleteMessageLocal: jest.fn(async () => {}),
  replaceThreadMessages: jest.fn(async () => {}),
  hydrateChatFromLocalDb: jest.fn(async () => {}),
  clearChatLocal: jest.fn(async () => {}),
  isLocalDbAvailable: jest.fn(() => false),
}));

import { useChatStore } from '../store/useChatStore';
import { useConfigStore } from '../store/useConfigStore';
import { useActiveStreamStore } from '../store/useActiveStreamStore';
import { createStreamController, StreamController } from '../utils/streamController';

describe('SM-1 StreamController Blackbox Lifecycle', () => {
  let controller: StreamController;

  beforeEach(() => {
    jest.useFakeTimers();
    useChatStore.getState().clearStore();
    useActiveStreamStore.getState().resetStream();
    useConfigStore.setState({
      connectionMode: 'local',
      apiUrl: '',
      apiKey: '',
    });
    controller = createStreamController();
  });

  afterEach(async () => {
    await controller.abortAll({ notifyBackend: false });
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  function seedThread(threadId: string): string {
    const assistantId = `${threadId}-assistant`;
    const store = useChatStore.getState();
    store.createThread('Blackbox Thread', threadId);
    store.addMessage(threadId, {
      id: `${threadId}-user`,
      role: 'user',
      content: 'Hello',
    });
    store.addMessage(threadId, {
      id: assistantId,
      role: 'assistant',
      content: '',
    });
    return assistantId;
  }

  it('transitions through stream lifecycle and keeps isStreaming coherent with useChatStore', async () => {
    const threadId = 'bb-stream-1';
    seedThread(threadId);
    const maybeGetPhase = (controller as unknown as { getPhase?: (id: string) => string }).getPhase?.bind(controller);

    expect(controller.isStreaming(threadId)).toBe(false);
    expect(useChatStore.getState().isThreadStreaming(threadId)).toBe(false);
    if (maybeGetPhase) {
      expect(maybeGetPhase(threadId)).toBe('idle');
    }

    let seenStreaming = false;
    await controller.startStream(threadId, async () => {
      seenStreaming = controller.isStreaming(threadId);
      expect(useChatStore.getState().isThreadStreaming(threadId)).toBe(true);
      if (maybeGetPhase) {
        const phase = maybeGetPhase(threadId);
        expect(['initializing', 'streaming_buffered', 'streaming_persisted']).toContain(phase);
      }
      controller.appendChunk(threadId, 'Hello ');
      jest.advanceTimersByTime(100);
      controller.appendChunk(threadId, 'world!');
    });

    expect(seenStreaming).toBe(true);
    expect(controller.isStreaming(threadId)).toBe(false);
    expect(useChatStore.getState().isThreadStreaming(threadId)).toBe(false);
    if (maybeGetPhase) {
      expect(['settled', 'idle']).toContain(maybeGetPhase(threadId));
    }

    const msgs = useChatStore.getState().messages[threadId] || [];
    expect(msgs[msgs.length - 1].content).toBe('Hello world!');
  });

  it('throttles tokens at 100ms without drops and folds fast-path overlay cleanly on settle', async () => {
    const threadId = 'bb-stream-overlay';
    const assistantId = seedThread(threadId);
    useActiveStreamStore.getState().startStream(assistantId);

    const tokens = ['The ', 'quick ', 'brown ', 'fox ', 'jumps.'];
    await controller.startStream(threadId, async () => {
      for (const tok of tokens.slice(0, 3)) {
        controller.appendChunk(threadId, tok);
      }
      // Before 100ms tick, overlay shouldn't have partial burst yet (throttled)
      expect(useActiveStreamStore.getState().streamingText).toBe('');

      jest.advanceTimersByTime(100);
      expect(useActiveStreamStore.getState().streamingText).toBe('The quick brown ');
      // Slow-path persisted store remains untouched during active overlay streaming
      const midMsgs = useChatStore.getState().messages[threadId] || [];
      expect(midMsgs[midMsgs.length - 1].content).toBe('');

      for (const tok of tokens.slice(3)) {
        controller.appendChunk(threadId, tok);
      }
    });

    // After stream finishes, overlay resets and all tokens are folded into persisted store
    expect(useActiveStreamStore.getState().isStreaming).toBe(false);
    expect(useActiveStreamStore.getState().streamingText).toBe('');
    const finalMsgs = useChatStore.getState().messages[threadId] || [];
    expect(finalMsgs[finalMsgs.length - 1].content).toBe('The quick brown fox jumps.');
  });

  it('cleans up streaming state on runner error and stopStream without ghost spinners', async () => {
    const threadId = 'bb-stream-err';
    seedThread(threadId);
    const maybeGetPhase = (controller as unknown as { getPhase?: (id: string) => string }).getPhase?.bind(controller);

    await expect(
      controller.startStream(threadId, async () => {
        controller.appendChunk(threadId, 'partial');
        throw new Error('simulated transport failure');
      })
    ).rejects.toThrow('simulated transport failure');

    expect(controller.isStreaming(threadId)).toBe(false);
    expect(useChatStore.getState().isThreadStreaming(threadId)).toBe(false);
    if (maybeGetPhase) {
      expect(['error', 'settled', 'idle']).toContain(maybeGetPhase(threadId));
    }
    const msgs = useChatStore.getState().messages[threadId] || [];
    expect(msgs[msgs.length - 1].content).toBe('partial');

    // Empty placeholder is pruned on stopStream
    const emptyThread = 'bb-stream-empty';
    seedThread(emptyThread);
    const pending = controller.startStream(emptyThread, async (signal) => {
      await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
    });
    await Promise.resolve();
    expect(controller.isStreaming(emptyThread)).toBe(true);
    await controller.stopStream(emptyThread, { notifyBackend: false });
    await pending;

    expect(controller.isStreaming(emptyThread)).toBe(false);
    expect(useChatStore.getState().isThreadStreaming(emptyThread)).toBe(false);
    const emptyMsgs = useChatStore.getState().messages[emptyThread] || [];
    expect(emptyMsgs.every((m) => m.role !== 'assistant')).toBe(true);
  });

  it('distinguishes buffered vs persisted phases and strips legacy streamingThreadIds in persist v2', async () => {
    const tPersisted = 'bb-stream-persisted';
    seedThread(tPersisted);
    await controller.startStream(tPersisted, async () => {
      controller.appendChunk(tPersisted, 'chunk');
      expect(controller.getPhase(tPersisted)).toBe('streaming_buffered');
      jest.advanceTimersByTime(100);
      expect(controller.getPhase(tPersisted)).toBe('streaming_persisted');
    });
    expect(controller.getPhase(tPersisted)).toBe('settled');

    const persistOpts = useChatStore.persist.getOptions();
    expect(persistOpts.version).toBe(2);
    const migrated = await persistOpts.migrate?.(
      { threads: [], activeThreadId: null, messages: {}, streamingThreadIds: ['stale-id'] },
      1
    );
    expect(migrated).not.toHaveProperty('streamingThreadIds');
  });
});
