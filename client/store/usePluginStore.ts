import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { fetchWithTimeout } from '../utils/fetchWithTimeout';
import type { PluginManifest, StarterCard } from '../utils/pluginStarters';

export type InstalledStarter = StarterCard & { pluginId: string };

export interface PluginConnection {
  apiUrl: string;
  apiKey?: string;
}

export const PLUGINS_REQUEST_TIMEOUT_MS = 15_000;

export interface PluginState {
  catalog: PluginManifest[];
  installedStarters: InstalledStarter[];
  installPlugin: (manifest: PluginManifest, connection?: PluginConnection) => Promise<void>;
  uninstallPlugin: (pluginId: string, connection?: PluginConnection) => Promise<void>;
  hydrateFromServer: (plugins: unknown, starters: unknown) => void;
  loadFromServer: (apiUrl: string, apiKey: string, signal?: AbortSignal) => Promise<void>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object';

function normalizeApiUrl(apiUrl: string | undefined): string {
  return (apiUrl ?? '').trim().replace(/\/+$/, '');
}

function requestHeaders(apiKey?: string): Record<string, string> {
  return {
    Accept: 'application/json',
    ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
  };
}

function normalizeCards(raw: unknown): StarterCard[] {
  if (!Array.isArray(raw)) return [];
  const cards: StarterCard[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const { id, label, text, agent } = entry;
    if (typeof id !== 'string' || !id) continue;
    if (typeof label !== 'string' || typeof text !== 'string' || typeof agent !== 'string') continue;
    cards.push({ id, label, text, agent });
  }
  return cards;
}

function normalizeCatalog(raw: unknown): PluginManifest[] {
  if (!Array.isArray(raw)) return [];
  const byId = new Map<string, PluginManifest>();
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const { id, name, version, starter_cards } = entry;
    if (typeof id !== 'string' || !id) continue;
    byId.set(id, {
      id,
      name: typeof name === 'string' && name ? name : id,
      version: typeof version === 'string' ? version : '',
      starter_cards: normalizeCards(starter_cards),
    });
  }
  return Array.from(byId.values());
}

function normalizeInstalledStarters(raw: unknown): InstalledStarter[] {
  if (!Array.isArray(raw)) return [];
  const byId = new Map<string, InstalledStarter>();
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const { id, label, text, agent, pluginId } = entry;
    if (typeof id !== 'string' || !id || typeof pluginId !== 'string' || !pluginId) continue;
    if (typeof label !== 'string' || typeof text !== 'string' || typeof agent !== 'string') continue;
    byId.set(id, { id, label, text, agent, pluginId });
  }
  return Array.from(byId.values());
}

// Bumped synchronously by every starter mutation; an in-flight GET snapshot
// older than the latest mutation must not hydrate over it.
let starterMutationSequence = 0;

// One chain for every server sync (GET and POST), so full-snapshot responses
// apply in request order instead of completion order.
let starterSyncQueue: Promise<unknown> = Promise.resolve();

function enqueueStarterSync<T>(task: () => Promise<T>): Promise<T> {
  const run = starterSyncQueue.then(task, task);
  starterSyncQueue = run.catch(() => undefined);
  return run;
}

let pluginHydrationDone = false;
let markPluginHydrationDone: () => void = () => {};
const pluginHydration = new Promise<void>((resolve) => {
  markPluginHydrationDone = () => {
    pluginHydrationDone = true;
    resolve();
  };
});

/** Persisted starters must be restored before server data replaces them. */
async function whenPluginStoreHydrated(): Promise<void> {
  if (!pluginHydrationDone) await pluginHydration;
}

export const usePluginStore = create<PluginState>()(
  persist(
    (set, get) => {
      const syncStarterAction = async (
        pluginId: string,
        action: 'install' | 'uninstall',
        connection?: PluginConnection
      ): Promise<void> => {
        const apiUrl = normalizeApiUrl(connection?.apiUrl);
        if (!apiUrl) return;
        try {
          const response = await fetchWithTimeout(
            `${apiUrl}/api/plugins/${encodeURIComponent(pluginId)}/${action}`,
            {
              method: 'POST',
              headers: requestHeaders(connection?.apiKey),
            },
            PLUGINS_REQUEST_TIMEOUT_MS
          );
          if (!response.ok) {
            throw new Error(`Plugin ${action} failed: HTTP ${response.status}`);
          }
          const payload = await response.json();
          const record = isRecord(payload) ? payload : {};
          if (Array.isArray(record.starters)) {
            set({ installedStarters: normalizeInstalledStarters(record.starters) });
          }
        } catch (err) {
          console.error(`[usePluginStore] Failed to ${action} plugin ${pluginId}:`, err);
        }
      };

      return {
        catalog: [],
        installedStarters: [],
        installPlugin: async (manifest, connection) => {
          if (!manifest?.id) return;
          starterMutationSequence++;
          if (Array.isArray(manifest.starter_cards)) {
            set((state) => {
              const byId = new Map<string, InstalledStarter>();
              for (const starter of state.installedStarters) {
                if (starter.pluginId !== manifest.id && starter.id) byId.set(starter.id, starter);
              }
              for (const card of manifest.starter_cards) {
                if (!card?.id) continue;
                byId.set(card.id, {
                  id: card.id,
                  label: card.label,
                  text: card.text,
                  agent: card.agent,
                  pluginId: manifest.id,
                });
              }
              return { installedStarters: Array.from(byId.values()) };
            });
          }
          if (!normalizeApiUrl(connection?.apiUrl)) return;
          await enqueueStarterSync(() => syncStarterAction(manifest.id, 'install', connection));
        },
        uninstallPlugin: async (pluginId, connection) => {
          starterMutationSequence++;
          set((state) => ({
            installedStarters: state.installedStarters.filter(
              (starter) => starter.pluginId !== pluginId
            ),
          }));
          if (!normalizeApiUrl(connection?.apiUrl)) return;
          await enqueueStarterSync(() => syncStarterAction(pluginId, 'uninstall', connection));
        },
        hydrateFromServer: (plugins, starters) =>
          set({
            catalog: normalizeCatalog(plugins),
            installedStarters: normalizeInstalledStarters(starters),
          }),
        loadFromServer: async (apiUrl, apiKey, signal) => {
          const base = normalizeApiUrl(apiUrl);
          if (!base) return;
          await whenPluginStoreHydrated();
          const sequence = starterMutationSequence;
          await enqueueStarterSync(async () => {
            const response = await fetchWithTimeout(
              `${base}/api/plugins`,
              {
                method: 'GET',
                headers: requestHeaders(apiKey),
                ...(signal ? { signal } : {}),
              },
              PLUGINS_REQUEST_TIMEOUT_MS
            );
            if (!response.ok) {
              throw new Error(`Plugin catalog request failed: HTTP ${response.status}`);
            }
            const payload = await response.json();
            if (signal?.aborted) return;
            if (sequence !== starterMutationSequence) return;
            const record = isRecord(payload) ? payload : {};
            get().hydrateFromServer(record.plugins, record.starters);
          });
        },
      };
    },
    {
      name: 'vela-plugin-starters',
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (state) => ({ installedStarters: state.installedStarters }),
      onRehydrateStorage: () => () => markPluginHydrationDone(),
    }
  )
);
