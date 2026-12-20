import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { fetchWithTimeout } from '../utils/fetchWithTimeout';
import type { PluginManifest, StarterCard } from '../utils/pluginStarters';

export type InstalledStarter = StarterCard & { pluginId: string };

export const PLUGINS_REQUEST_TIMEOUT_MS = 15_000;

export interface PluginState {
  catalog: PluginManifest[];
  installedStarters: InstalledStarter[];
  installPlugin: (manifest: PluginManifest) => void;
  uninstallPlugin: (pluginId: string) => void;
  hydrateFromServer: (plugins: unknown, starters: unknown) => void;
  loadFromServer: (apiUrl: string, apiKey: string) => Promise<void>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object';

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

export const usePluginStore = create<PluginState>()(
  persist(
    (set, get) => ({
      catalog: [],
      installedStarters: [],
      installPlugin: (manifest) =>
        set((state) => {
          if (!manifest?.id || !Array.isArray(manifest.starter_cards)) return state;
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
        }),
      uninstallPlugin: (pluginId) =>
        set((state) => ({
          installedStarters: state.installedStarters.filter(
            (starter) => starter.pluginId !== pluginId
          ),
        })),
      hydrateFromServer: (plugins, starters) =>
        set({
          catalog: normalizeCatalog(plugins),
          installedStarters: normalizeInstalledStarters(starters),
        }),
      loadFromServer: async (apiUrl, apiKey) => {
        if (!apiUrl) return;
        const response = await fetchWithTimeout(
          `${apiUrl.replace(/\/+$/, '')}/api/plugins`,
          {
            method: 'GET',
            headers: {
              Accept: 'application/json',
              ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
            },
          },
          PLUGINS_REQUEST_TIMEOUT_MS
        );
        if (!response.ok) {
          throw new Error(`Plugin catalog request failed: HTTP ${response.status}`);
        }
        const payload = await response.json();
        const record = isRecord(payload) ? payload : {};
        get().hydrateFromServer(record.plugins, record.starters);
      },
    }),
    {
      name: 'vela-plugin-starters',
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (state) => ({ installedStarters: state.installedStarters }),
    }
  )
);
