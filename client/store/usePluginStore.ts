import { create } from 'zustand';
import { useConfigStore } from './useConfigStore';
import { fetchWithTimeout } from '../utils/fetchWithTimeout';
import { normalizeBaseUrl } from '../utils/url';
import {
  overlayRemoteAgents,
  restoreAgentsAfterPluginUninstall,
} from '../db/agentRepository';
import {
  listInstalledPlugins,
  upsertInstalledPlugin,
  removeInstalledPlugin,
  InstalledPluginRecord,
} from '../db/pluginRepository';

export interface PluginAgentEntry {
  id: string;
  name: string;
  description?: string;
  icon?: string;
  system_prompt?: string;
  compact_prompt_instructions?: string;
  tool_names?: string[];
}

export interface CatalogPlugin {
  id: string;
  version: string;
  name: string;
  description: string;
  author?: string;
  capabilities: string[];
  permissions: string[];
  minAppVersion?: string;
  installed: boolean;
  installed_version: string | null;
  agents: PluginAgentEntry[];
}

export interface InstalledPluginSummary {
  plugin_id: string;
  version: string;
  enabled: boolean;
  installed_at?: string | null;
  updated_at?: string | null;
  agents: PluginAgentEntry[];
}

interface PluginState {
  catalog: CatalogPlugin[];
  installed: InstalledPluginSummary[];
  source: string | null;
  loading: boolean;
  busyPluginId: string | null;
  error: string | null;
  loadCatalog: (refresh?: boolean) => Promise<void>;
  installPlugin: (pluginId: string, version?: string) => Promise<void>;
  uninstallPlugin: (pluginId: string) => Promise<void>;
  resetForTest: () => void;
}

const REQUEST_TIMEOUT_MS = 15000;

function getServerCredentials(): { baseUrl: string; apiKey: string } | null {
  const { apiUrl, apiKey } = useConfigStore.getState();
  const baseUrl = normalizeBaseUrl(apiUrl || '');
  if (!baseUrl || !apiKey) return null;
  return { baseUrl, apiKey };
}

function buildAuthHeaders(apiKey: string): Record<string, string> {
  return {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
  };
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseCatalogResponse(raw: unknown): {
  source: string | null;
  plugins: CatalogPlugin[];
} {
  if (Array.isArray(raw)) {
    return { source: null, plugins: raw as CatalogPlugin[] };
  }
  if (isObjectRecord(raw) && Array.isArray(raw.plugins)) {
    return {
      source: typeof raw.source === 'string' ? raw.source : null,
      plugins: raw.plugins as CatalogPlugin[],
    };
  }
  return { source: null, plugins: [] };
}

function parseInstalledAgents(manifestJson: string): PluginAgentEntry[] {
  try {
    const parsed: unknown = JSON.parse(manifestJson);
    if (isObjectRecord(parsed) && Array.isArray(parsed.agents)) {
      return parsed.agents as PluginAgentEntry[];
    }
  } catch {
    return [];
  }
  return [];
}

function fromDbRecord(record: InstalledPluginRecord): InstalledPluginSummary {
  return {
    plugin_id: record.plugin_id,
    version: record.version,
    enabled: record.enabled,
    installed_at: record.installed_at,
    updated_at: record.updated_at,
    agents: parseInstalledAgents(record.manifest_json),
  };
}

async function fetchJson(
  url: string,
  options: RequestInit
): Promise<unknown> {
  const response = await fetchWithTimeout(url, options, REQUEST_TIMEOUT_MS);
  if (!response.ok) {
    throw new Error(`Plugin request failed (${response.status})`);
  }
  return response.json();
}

export const usePluginStore = create<PluginState>((set, get) => ({
  catalog: [],
  installed: [],
  source: null,
  loading: false,
  busyPluginId: null,
  error: null,

  loadCatalog: async (refresh = false) => {
    const creds = getServerCredentials();
    if (!creds) {
      const localRows = await listInstalledPlugins();
      set({
        installed: localRows.map(fromDbRecord),
        loading: false,
        error: null,
      });
      return;
    }

    set({ loading: true, error: null });
    try {
      const headers = buildAuthHeaders(creds.apiKey);
      const query = refresh ? '?refresh=true' : '';
      const [catalogRaw, installedRaw] = await Promise.all([
        fetchJson(`${creds.baseUrl}/api/plugins${query}`, { method: 'GET', headers }),
        fetchJson(`${creds.baseUrl}/api/plugins/installed`, { method: 'GET', headers }),
      ]);
      const parsedCatalog = parseCatalogResponse(catalogRaw);
      const installedList = Array.isArray(installedRaw)
        ? (installedRaw as InstalledPluginSummary[])
        : [];
      const installedIds = new Set(installedList.map((item) => item.plugin_id));
      const syncedCatalog = parsedCatalog.plugins.map((item) => ({
        ...item,
        installed: item.installed || installedIds.has(item.id),
      }));
      set({
        catalog: syncedCatalog,
        installed: installedList,
        source: parsedCatalog.source,
        loading: false,
        error: null,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to load plugins';
      set({ loading: false, error: message });
    }
  },

  installPlugin: async (pluginId: string, version?: string) => {
    if (get().busyPluginId) return;
    const creds = getServerCredentials();
    if (!creds) {
      set({ error: 'Server connection required to install plugins' });
      return;
    }
    set({ busyPluginId: pluginId, error: null });
    try {
      const raw = await fetchJson(`${creds.baseUrl}/api/plugins/installed`, {
        method: 'POST',
        headers: buildAuthHeaders(creds.apiKey),
        body: JSON.stringify(version ? { plugin_id: pluginId, version } : { plugin_id: pluginId }),
      });
      const installedEntry = raw as InstalledPluginSummary;
      const now = new Date().toISOString();
      await upsertInstalledPlugin({
        plugin_id: installedEntry.plugin_id,
        version: installedEntry.version,
        manifest_json: JSON.stringify({ agents: installedEntry.agents ?? [] }),
        enabled: true,
        installed_at: installedEntry.installed_at ?? now,
        updated_at: installedEntry.updated_at ?? now,
      });
      if (Array.isArray(installedEntry.agents) && installedEntry.agents.length > 0) {
        await overlayRemoteAgents(installedEntry.agents);
      }
      const nextInstalled = [
        ...get().installed.filter((item) => item.plugin_id !== pluginId),
        installedEntry,
      ];
      const nextCatalog = get().catalog.map((item) =>
        item.id === pluginId
          ? { ...item, installed: true, installed_version: installedEntry.version }
          : item
      );
      set({
        installed: nextInstalled,
        catalog: nextCatalog,
        busyPluginId: null,
        error: null,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to install plugin';
      set({ busyPluginId: null, error: message });
    }
  },

  uninstallPlugin: async (pluginId: string) => {
    if (get().busyPluginId) return;
    const creds = getServerCredentials();
    if (!creds) {
      set({ error: 'Server connection required to uninstall plugins' });
      return;
    }
    set({ busyPluginId: pluginId, error: null });
    try {
      const currentInstalled = get().installed.find((item) => item.plugin_id === pluginId);
      const catalogEntry = get().catalog.find((item) => item.id === pluginId);
      const pluginAgents = currentInstalled?.agents ?? catalogEntry?.agents ?? [];

      await fetchJson(
        `${creds.baseUrl}/api/plugins/installed/${encodeURIComponent(pluginId)}`,
        {
          method: 'DELETE',
          headers: buildAuthHeaders(creds.apiKey),
        }
      );
      await removeInstalledPlugin(pluginId);
      await restoreAgentsAfterPluginUninstall(pluginAgents.map((agent) => agent.id));
      try {
        const refreshedPersonas = await fetchJson(`${creds.baseUrl}/chat/personas`, {
          method: 'GET',
          headers: buildAuthHeaders(creds.apiKey),
        });
        if (Array.isArray(refreshedPersonas)) {
          await overlayRemoteAgents(refreshedPersonas);
        }
      } catch {
        set({ busyPluginId: get().busyPluginId });
      }

      const nextInstalled = get().installed.filter((item) => item.plugin_id !== pluginId);
      const nextCatalog = get().catalog.map((item) =>
        item.id === pluginId ? { ...item, installed: false, installed_version: null } : item
      );
      set({
        installed: nextInstalled,
        catalog: nextCatalog,
        busyPluginId: null,
        error: null,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to uninstall plugin';
      set({ busyPluginId: null, error: message });
    }
  },

  resetForTest: () => {
    set({
      catalog: [],
      installed: [],
      source: null,
      loading: false,
      busyPluginId: null,
      error: null,
    });
  },
}));
