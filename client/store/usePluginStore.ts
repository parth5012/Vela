import { create } from 'zustand';
import { useConfigStore } from './useConfigStore';
import { fetchWithTimeout } from '../utils/fetchWithTimeout';
import { normalizeBaseUrl } from '../utils/url';
import {
  installPluginAgents,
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
  owned_agent_ids?: string[];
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
let mutationGeneration = 0;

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

function parseInstalledManifestPayload(manifestJson: string): {
  agents: PluginAgentEntry[];
  ownedAgentIds: string[];
} {
  try {
    const parsed: unknown = JSON.parse(manifestJson);
    if (isObjectRecord(parsed)) {
      const agents = Array.isArray(parsed.agents) ? (parsed.agents as PluginAgentEntry[]) : [];
      const ownedAgentIds = Array.isArray(parsed.owned_agent_ids)
        ? parsed.owned_agent_ids.filter((id): id is string => typeof id === 'string')
        : [];
      return { agents, ownedAgentIds };
    }
  } catch {
    return { agents: [], ownedAgentIds: [] };
  }
  return { agents: [], ownedAgentIds: [] };
}

function fromDbRecord(record: InstalledPluginRecord): InstalledPluginSummary {
  const { agents, ownedAgentIds } = parseInstalledManifestPayload(record.manifest_json);
  return {
    plugin_id: record.plugin_id,
    version: record.version,
    enabled: record.enabled,
    installed_at: record.installed_at,
    updated_at: record.updated_at,
    agents,
    owned_agent_ids: ownedAgentIds,
  };
}

function parseInstalledResponse(raw: unknown): InstalledPluginSummary {
  if (
    !isObjectRecord(raw) ||
    typeof raw.plugin_id !== 'string' ||
    !raw.plugin_id.trim() ||
    typeof raw.version !== 'string' ||
    !raw.version.trim()
  ) {
    throw new Error('Invalid plugin install response from server');
  }
  return {
    plugin_id: raw.plugin_id,
    version: raw.version,
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
    installed_at: typeof raw.installed_at === 'string' ? raw.installed_at : null,
    updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : null,
    agents: Array.isArray(raw.agents) ? (raw.agents as PluginAgentEntry[]) : [],
  };
}

async function fetchJson(
  url: string,
  options: RequestInit,
  allowNotFound = false
): Promise<unknown> {
  const response = await fetchWithTimeout(url, options, REQUEST_TIMEOUT_MS);
  if (allowNotFound && response.status === 404) {
    return { status: 'not_found' };
  }
  if (!response.ok) {
    throw new Error(`Plugin request failed (${response.status})`);
  }
  return response.json();
}

function collectProtectedAgentIds(
  remainingInstalled: InstalledPluginSummary[],
  remainingLocal: InstalledPluginRecord[]
): string[] {
  const protectedSet = new Set<string>();
  for (const item of remainingInstalled) {
    for (const agent of item.agents) protectedSet.add(agent.id);
    for (const ownedId of item.owned_agent_ids ?? []) protectedSet.add(ownedId);
  }
  for (const row of remainingLocal) {
    const parsed = parseInstalledManifestPayload(row.manifest_json);
    for (const agent of parsed.agents) protectedSet.add(agent.id);
    for (const ownedId of parsed.ownedAgentIds) protectedSet.add(ownedId);
  }
  return Array.from(protectedSet);
}

async function refreshPersonasAfterUninstall(creds: {
  baseUrl: string;
  apiKey: string;
}): Promise<void> {
  try {
    const refreshedPersonas = await fetchJson(`${creds.baseUrl}/chat/personas`, {
      method: 'GET',
      headers: buildAuthHeaders(creds.apiKey),
    });
    if (Array.isArray(refreshedPersonas)) {
      await overlayRemoteAgents(refreshedPersonas, { preserveCustomNonPreset: true });
    }
  } catch (refreshError) {
    console.warn('[usePluginStore] Persona refresh skipped after uninstall:', refreshError);
  }
}

export const usePluginStore = create<PluginState>((set, get) => ({
  catalog: [],
  installed: [],
  source: null,
  loading: false,
  busyPluginId: null,
  error: null,

  loadCatalog: async (refresh = false) => {
    if (get().loading) return;
    const startGen = mutationGeneration;
    const creds = getServerCredentials();
    if (!creds) {
      const localRows = await listInstalledPlugins();
      if (mutationGeneration !== startGen) return;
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
      if (mutationGeneration !== startGen) {
        set({ loading: false });
        return;
      }
      const parsedCatalog = parseCatalogResponse(catalogRaw);
      const installedList: InstalledPluginSummary[] = Array.isArray(installedRaw)
        ? installedRaw.flatMap((entry) => {
            try {
              return [parseInstalledResponse(entry)];
            } catch {
              return [];
            }
          })
        : [];
      const localRows = await listInstalledPlugins();
      const localOwnedById = new Map(
        localRows.map((row) => [
          row.plugin_id,
          parseInstalledManifestPayload(row.manifest_json).ownedAgentIds,
        ])
      );
      const mergedInstalled = installedList.map((item) => ({
        ...item,
        owned_agent_ids: localOwnedById.get(item.plugin_id) ?? item.owned_agent_ids,
      }));
      const installedIds = new Set(mergedInstalled.map((item) => item.plugin_id));
      const syncedCatalog = parsedCatalog.plugins.map((item) => ({
        ...item,
        installed: item.installed || installedIds.has(item.id),
      }));
      set({
        catalog: syncedCatalog,
        installed: mergedInstalled,
        source: parsedCatalog.source,
        loading: false,
        error: null,
      });
    } catch (err) {
      if (mutationGeneration !== startGen) {
        set({ loading: false });
        return;
      }
      const localRows = await listInstalledPlugins();
      if (mutationGeneration !== startGen) {
        set({ loading: false });
        return;
      }
      const message = err instanceof Error ? err.message : 'Failed to load plugins';
      set({
        installed: localRows.map(fromDbRecord),
        loading: false,
        error: message,
      });
    }
  },

  installPlugin: async (pluginId: string, version?: string) => {
    if (get().busyPluginId) return;
    const creds = getServerCredentials();
    if (!creds) {
      set({ error: 'Server connection required to install plugins' });
      return;
    }
    mutationGeneration += 1;
    set({ busyPluginId: pluginId, error: null });
    try {
      const currentEntry = get().installed.find((item) => item.plugin_id === pluginId);
      const localRows = await listInstalledPlugins();
      const localEntry = localRows.find((row) => row.plugin_id === pluginId);
      const priorOwnedIds =
        currentEntry?.owned_agent_ids ??
        (localEntry ? parseInstalledManifestPayload(localEntry.manifest_json).ownedAgentIds : []);
      const knownPluginOwnedIds = Array.from(
        new Set([
          ...get().installed.flatMap((item) => item.owned_agent_ids ?? []),
          ...localRows.flatMap((row) => parseInstalledManifestPayload(row.manifest_json).ownedAgentIds),
        ])
      );

      const raw = await fetchJson(`${creds.baseUrl}/api/plugins/installed`, {
        method: 'POST',
        headers: buildAuthHeaders(creds.apiKey),
        body: JSON.stringify(version ? { plugin_id: pluginId, version } : { plugin_id: pluginId }),
      });
      const installedEntry = parseInstalledResponse(raw);
      const ownedAgentIds = await installPluginAgents(
        installedEntry.agents,
        priorOwnedIds,
        knownPluginOwnedIds
      );
      const now = new Date().toISOString();
      await upsertInstalledPlugin({
        plugin_id: installedEntry.plugin_id,
        version: installedEntry.version,
        manifest_json: JSON.stringify({
          agents: installedEntry.agents,
          owned_agent_ids: ownedAgentIds,
        }),
        enabled: true,
        installed_at: installedEntry.installed_at ?? now,
        updated_at: installedEntry.updated_at ?? now,
      });
      const storedSummary: InstalledPluginSummary = {
        ...installedEntry,
        owned_agent_ids: ownedAgentIds,
      };
      const nextInstalled = [
        ...get().installed.filter((item) => item.plugin_id !== pluginId),
        storedSummary,
      ];
      const nextCatalog = get().catalog.map((item) =>
        item.id === pluginId
          ? { ...item, installed: true, installed_version: installedEntry.version }
          : item
      );
      mutationGeneration += 1;
      set({
        installed: nextInstalled,
        catalog: nextCatalog,
        busyPluginId: null,
        error: null,
      });
    } catch (err) {
      mutationGeneration += 1;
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
    mutationGeneration += 1;
    set({ busyPluginId: pluginId, error: null });
    try {
      const currentInstalled = get().installed.find((item) => item.plugin_id === pluginId);
      const localRows = await listInstalledPlugins();
      const localRecord = localRows.find((row) => row.plugin_id === pluginId);
      const localOwnedIds = localRecord
        ? parseInstalledManifestPayload(localRecord.manifest_json).ownedAgentIds
        : [];
      const fallbackRemoteIds = (currentInstalled?.agents ?? []).map((agent) => agent.id);
      const ownedAgentIds =
        currentInstalled?.owned_agent_ids ??
        (localRecord ? localOwnedIds : fallbackRemoteIds);

      const remainingInstalled = get().installed.filter((item) => item.plugin_id !== pluginId);
      const remainingLocal = localRows.filter((row) => row.plugin_id !== pluginId);
      const protectedAgentIds = collectProtectedAgentIds(remainingInstalled, remainingLocal);

      await fetchJson(
        `${creds.baseUrl}/api/plugins/installed/${encodeURIComponent(pluginId)}`,
        {
          method: 'DELETE',
          headers: buildAuthHeaders(creds.apiKey),
        },
        true
      );
      await removeInstalledPlugin(pluginId);
      await restoreAgentsAfterPluginUninstall(ownedAgentIds, protectedAgentIds);
      for (const survivor of remainingInstalled) {
        if (survivor.agents.length > 0) {
          await installPluginAgents(survivor.agents, survivor.owned_agent_ids ?? []);
        }
      }
      await refreshPersonasAfterUninstall(creds);

      const nextInstalled = get().installed.filter((item) => item.plugin_id !== pluginId);
      const nextCatalog = get().catalog.map((item) =>
        item.id === pluginId ? { ...item, installed: false, installed_version: null } : item
      );
      mutationGeneration += 1;
      set({
        installed: nextInstalled,
        catalog: nextCatalog,
        busyPluginId: null,
        error: null,
      });
    } catch (err) {
      mutationGeneration += 1;
      const message = err instanceof Error ? err.message : 'Failed to uninstall plugin';
      set({ busyPluginId: null, error: message });
    }
  },

  resetForTest: () => {
    mutationGeneration = 0;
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
