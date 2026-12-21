import { createThrottledPersistStorage } from '../utils/throttledPersistStorage';

function makeBacking() {
  return {
    getItem: jest.fn(async (_name: string) => null as string | null),
    setItem: jest.fn(async (_name: string, _value: string) => {}),
    removeItem: jest.fn(async (_name: string) => {}),
  };
}

async function settle() {
  await Promise.resolve();
  await Promise.resolve();
}

describe('createThrottledPersistStorage', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('coalesces a burst into one trailing write of the latest value, preserving version', async () => {
    const backing = makeBacking();
    const storage = createThrottledPersistStorage<{ n: number }>(backing, { throttleMs: 500 });

    storage.setItem('k', { state: { n: 1 }, version: 2 });
    storage.setItem('k', { state: { n: 2 }, version: 2 });
    storage.setItem('k', { state: { n: 3 }, version: 2 });
    expect(backing.setItem).not.toHaveBeenCalled();

    jest.advanceTimersByTime(500);
    await settle();

    expect(backing.setItem).toHaveBeenCalledTimes(1);
    expect(JSON.parse(backing.setItem.mock.calls[0][1])).toEqual({
      state: { n: 3 },
      version: 2,
    });
  });

  it('drops writes while disallowed and resumes once allowed', async () => {
    const backing = makeBacking();
    let allowed = false;
    const storage = createThrottledPersistStorage<{ n: number }>(backing, {
      isWriteAllowed: () => allowed,
    });

    storage.setItem('k', { state: { n: 1 } });
    jest.advanceTimersByTime(500);
    await settle();
    expect(backing.setItem).not.toHaveBeenCalled();

    allowed = true;
    storage.setItem('k', { state: { n: 2 } });
    jest.advanceTimersByTime(500);
    await settle();
    expect(backing.setItem).toHaveBeenCalledTimes(1);
    expect(JSON.parse(backing.setItem.mock.calls[0][1]).state).toEqual({ n: 2 });
  });

  it('flush writes immediately and cancels the scheduled write', async () => {
    const backing = makeBacking();
    const storage = createThrottledPersistStorage<{ n: number }>(backing);

    storage.setItem('k', { state: { n: 7 } });
    storage.flush();
    await settle();
    expect(backing.setItem).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(1000);
    await settle();
    expect(backing.setItem).toHaveBeenCalledTimes(1);
  });

  it('removeItem cancels a pending write', async () => {
    const backing = makeBacking();
    const storage = createThrottledPersistStorage<{ n: number }>(backing);

    storage.setItem('k', { state: { n: 1 } });
    await storage.removeItem('k');
    jest.advanceTimersByTime(1000);
    await settle();

    expect(backing.setItem).not.toHaveBeenCalled();
    expect(backing.removeItem).toHaveBeenCalledWith('k');
  });

  it('keeps writes in order when flushed twice', async () => {
    const backing = makeBacking();
    const storage = createThrottledPersistStorage<{ n: number }>(backing);

    storage.setItem('k', { state: { n: 1 } });
    await storage.flush();
    storage.setItem('k', { state: { n: 2 } });
    await storage.flush();

    expect(backing.setItem.mock.calls.map((c) => JSON.parse(c[1]).state.n)).toEqual([1, 2]);
  });

  it('reads back parsed storage values and null for missing', async () => {
    const backing = makeBacking();
    backing.getItem.mockImplementation(async (name: string) =>
      name === 'k' ? JSON.stringify({ state: { n: 5 }, version: 2 }) : null
    );
    const storage = createThrottledPersistStorage<{ n: number }>(backing);

    expect(await storage.getItem('k')).toEqual({ state: { n: 5 }, version: 2 });
    expect(await storage.getItem('missing')).toBeNull();
  });
});
