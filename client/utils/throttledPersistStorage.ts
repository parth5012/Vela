import type { PersistStorage, StorageValue } from 'zustand/middleware';

interface StringStorage {
  getItem: (name: string) => string | null | Promise<string | null>;
  setItem: (name: string, value: string) => void | Promise<void>;
  removeItem: (name: string) => void | Promise<void>;
}

interface ThrottledPersistOptions {
  throttleMs?: number;
  isWriteAllowed?: () => boolean;
}

export interface ThrottledPersistStorage<S> extends PersistStorage<S> {
  flush: () => Promise<void>;
  cancel: () => void;
}

export function createThrottledPersistStorage<S>(
  backing: StringStorage,
  { throttleMs = 500, isWriteAllowed = () => true }: ThrottledPersistOptions = {}
): ThrottledPersistStorage<S> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: { name: string; value: StorageValue<S> } | null = null;
  let writeChain: Promise<void> = Promise.resolve();

  const enqueueWrite = (name: string, value: StorageValue<S>) => {
    const serialized = JSON.stringify(value);
    writeChain = writeChain
      .then(async () => {
        await backing.setItem(name, serialized);
      })
      .then(
        () => undefined,
        () => undefined
      );
  };

  const cancel = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    pending = null;
  };

  const flush = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (pending) {
      const { name, value } = pending;
      pending = null;
      enqueueWrite(name, value);
    }
    return writeChain;
  };

  return {
    getItem: async (name) => {
      const raw = await backing.getItem(name);
      if (!raw) return null;
      try {
        return JSON.parse(raw) as StorageValue<S>;
      } catch {
        return null;
      }
    },
    setItem: (name, value) => {
      if (!isWriteAllowed()) return;
      pending = { name, value };
      if (!timer) {
        timer = setTimeout(() => {
          flush().catch(() => {});
        }, throttleMs);
      }
    },
    removeItem: async (name) => {
      cancel();
      await backing.removeItem(name);
    },
    flush,
    cancel,
  };
}
