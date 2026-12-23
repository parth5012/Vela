import AsyncStorage from '@react-native-async-storage/async-storage';

jest.mock('../db/client', () => ({
  db: null,
  expoDb: null,
  initializeDatabase: jest.fn(async () => {}),
  configurePragmas: jest.fn(),
  default: {},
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
  queueMessageForSync: jest.fn(async () => {}),
  isLocalDbAvailable: jest.fn(() => false),
}));

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));

import { useChatStore, flushChatPersist } from '../store/useChatStore';

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('chat persist throttling', () => {
  beforeAll(async () => {
    await tick();
  });

  it('coalesces 60 streamed token updates into one AsyncStorage write', async () => {
    const setItemMock = AsyncStorage.setItem as jest.Mock;
    useChatStore.setState({
      threads: [{ id: 't1', title: 'T', updated_at: new Date(0).toISOString(), is_pinned: false }],
      messages: { t1: [{ id: 'm1', role: 'assistant', content: '' }] },
      activeThreadId: 't1',
    });
    await flushChatPersist();
    setItemMock.mockClear();

    for (let i = 0; i < 60; i++) {
      useChatStore.getState().appendToken('t1', ` tok${i}`);
    }
    expect(setItemMock).not.toHaveBeenCalled();

    await flushChatPersist();

    expect(setItemMock).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(setItemMock.mock.calls[0][1] as string);
    expect(payload.state.messages.t1[0].content).toContain('tok59');
    expect(payload.state.activeThreadId).toBe('t1');
  });

  it('still migrates a v1 persisted payload (persona -> agent)', async () => {
    await flushChatPersist();
    await AsyncStorage.setItem(
      'vela-chat-storage',
      JSON.stringify({
        state: {
          threads: [
            { id: 'legacy', title: 'L', updated_at: new Date(0).toISOString(), persona: 'scout' },
          ],
          activeThreadId: 'legacy',
          messages: {},
        },
        version: 1,
      })
    );

    await useChatStore.persist.rehydrate();

    expect(useChatStore.getState().threads.find((t) => t.id === 'legacy')?.agent).toBe('scout');
  });
});
