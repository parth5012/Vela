import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useConfigStore } from './useConfigStore';
import { fetchWithTimeout } from '../utils/fetchWithTimeout';
import { normalizeBaseUrl } from '../utils/url';
import { readHasShizuku } from '../utils/shizukuReadiness';
import {
  CHECKIN_PLUGIN_ID,
  DEFAULT_CHECKIN_SETTINGS,
  applyCheckinSettings,
  clearLocalCheckinSchedule,
  normalizeCheckinConfig,
  type CheckinSettings,
} from '../utils/checkIn';
import type { PluginManifest as StarterManifest, StarterCard } from '../utils/pluginStarters';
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

export type InstalledStarter = StarterCard & { pluginId: string };

export interface PluginConnection {
  apiUrl: string;
  apiKey?: string;
}

export const PLUGINS_REQUEST_TIMEOUT_MS = 15_000;

export interface PluginAgentEntry {
  id: string;
  name: string;
  description?: string;
  icon?: string;
  system_prompt?: string;
  compact_prompt_instructions?: string;
  tool_names?: string[];
}

export interface PluginSkillEntry {
  name: string;
  description: string;
  prompt: string;
  enabled?: boolean;
}

export interface PluginToolEntry {
  name: string;
  description: string;
  oauth_scopes?: string[];
  capabilities?: Record<string, boolean>;
}

export interface PluginCapabilityStatus {
  granted: boolean;
  has_shizuku: boolean;
  required_capability: string;
}

export interface PluginGrantStatus {
  granted: boolean;
  connected: boolean;
  required_scopes: string[];
  missing_scopes: string[];
}

export interface PluginEnvRequirement {
  key: string;
  tool: string;
  description?: string;
  fallback?: string | null;
  optional?: boolean;
  settings_route?: string;
}

export interface PluginToolEnvStatus {
  available: boolean;
  enabled: boolean;
  missing_keys: string[];
  required_keys: string[];
  fallback_available: boolean;
  fallback_active?: boolean;
  fallback?: string | null;
}

export interface PluginEnvStatus {
  all_satisfied: boolean;
  missing_keys: string[];
  satisfied_keys: string[];
  tools: Record<string, PluginToolEnvStatus>;
}

export interface PluginPermissionStatus {
  permission_tier: string;
  transport: string;
  shizuku_plugin_id: string;
  allowed_tools?: string[];
  tool_tiers?: Record<string, string>;
}

export interface PersonaToolGate {
  reason: string;
  label: string;
}

export interface PersonaToolConfig {
  persona_id: string;
  user_id: string;
  allowed_tools: string[];
  default_tools: string[];
  selected_tools: string[];
  disabled_tools: string[];
  effective_tools: string[];
  gated_tools: Record<string, PersonaToolGate>;
  has_overlay?: boolean;
  plugin_id?: string | null;
  plugin_version?: string | null;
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
  skills?: PluginSkillEntry[];
  tools?: PluginToolEntry[];
  oauth_scopes?: string[];
  agent?: PluginAgentEntry | null;
  grant_status?: PluginGrantStatus | null;
  capability_status?: PluginCapabilityStatus | null;
  install_config?: CheckinSettings | null;
  env_requirements?: PluginEnvRequirement[];
  env_status?: PluginEnvStatus | null;
  permission_tier?: string | null;
  permission_status?: PluginPermissionStatus | null;
}

export interface InstalledPluginSummary {
  plugin_id: string;
  version: string;
  enabled: boolean;
  installed_at?: string | null;
  updated_at?: string | null;
  agents: PluginAgentEntry[];
  skills?: PluginSkillEntry[];
  tools?: PluginToolEntry[];
  oauth_scopes?: string[];
  agent?: PluginAgentEntry | null;
  owned_agent_ids?: string[];
  install_config?: CheckinSettings | null;
}

export interface PluginState {
  catalog: CatalogPlugin[];
  installed: InstalledPluginSummary[];
  starterCatalog: StarterManifest[];
  installedStarters: InstalledStarter[];
  personaTools: Record<string, PersonaToolConfig>;
  source: string | null;
  loading: boolean;
  busyPluginId: string | null;
  busySkillName: string | null;
  error: string | null;
  loadCatalog: (refresh?: boolean) => Promise<void>;
  loadPersonaTools: (personaId: string) => Promise<PersonaToolConfig | null>;
  savePersonaTools: (personaId: string, selectedTools: string[]) => Promise<PersonaToolConfig | null>;
  installPlugin: (
    pluginOrManifest: string | StarterManifest,
    versionOrConnection?: string | PluginConnection,
    options?: { hasShizuku?: boolean }
  ) => Promise<void>;
  uninstallPlugin: (pluginId: string, connection?: PluginConnection) => Promise<void>;
  toggleSkill: (skillName: string, enabled: boolean) => Promise<void>;
  updateInstallConfig: (pluginId: string, config: CheckinSettings) => Promise<CheckinSettings | null>;
  hydrateFromServer: (plugins: unknown, starters: unknown) => void;
  loadFromServer: (apiUrl: string, apiKey: string, signal?: AbortSignal) => Promise<void>;
  reset: () => void;
  resetForTest: () => void;
}

let mutationGeneration = 0;
let starterMutationSequence = 0;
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

async function whenPluginStoreHydrated(): Promise<void> {
  if (!pluginHydrationDone) await pluginHydration;
}

const isObjectRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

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

function normalizeApiUrl(apiUrl: string | undefined): string {
  return (apiUrl ?? '').trim().replace(/\/+$/, '');
}

function starterRequestHeaders(apiKey?: string): Record<string, string> {
  return {
    Accept: 'application/json',
    ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
  };
}

function normalizeCards(raw: unknown): StarterCard[] {
  if (!Array.isArray(raw)) return [];
  const cards: StarterCard[] = [];
  for (const entry of raw) {
    if (!isObjectRecord(entry)) continue;
    const { id, label, text, agent } = entry;
    if (typeof id !== 'string' || !id) continue;
    if (typeof label !== 'string' || typeof text !== 'string' || typeof agent !== 'string') continue;
    cards.push({ id, label, text, agent });
  }
  return cards;
}

function normalizeStarterCatalog(raw: unknown): StarterManifest[] {
  if (!Array.isArray(raw)) return [];
  const byId = new Map<string, StarterManifest>();
  for (const entry of raw) {
    if (!isObjectRecord(entry) || !Array.isArray(entry.starter_cards)) continue;
    if (entry.starter_cards.length === 0 || Array.isArray(entry.agents) || Array.isArray(entry.skills)) continue;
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
    if (!isObjectRecord(entry)) continue;
    const { id, label, text, agent, pluginId } = entry;
    if (typeof id !== 'string' || !id || typeof pluginId !== 'string' || !pluginId) continue;
    if (typeof label !== 'string' || typeof text !== 'string' || typeof agent !== 'string') continue;
    byId.set(id, { id, label, text, agent, pluginId });
  }
  return Array.from(byId.values());
}

function normalizeCatalogPlugins(raw: unknown[]): CatalogPlugin[] {
  const plugins: CatalogPlugin[] = [];
  for (const entry of raw) {
    if (
      !isObjectRecord(entry) ||
      (!Array.isArray(entry.agents) &&
        !Array.isArray(entry.skills) &&
        !Array.isArray(entry.tools) &&
        !isObjectRecord(entry.agent))
    ) {
      continue;
    }
    plugins.push({
      ...(entry as unknown as CatalogPlugin),
      agents: Array.isArray(entry.agents) ? (entry.agents as PluginAgentEntry[]) : [],
      skills: Array.isArray(entry.skills) ? (entry.skills as PluginSkillEntry[]) : [],
      tools: Array.isArray(entry.tools) ? (entry.tools as PluginToolEntry[]) : [],
      oauth_scopes: Array.isArray(entry.oauth_scopes)
        ? entry.oauth_scopes.filter((scope): scope is string => typeof scope === 'string')
        : [],
      agent: isObjectRecord(entry.agent) ? (entry.agent as unknown as PluginAgentEntry) : null,
      grant_status: isObjectRecord(entry.grant_status)
        ? (entry.grant_status as unknown as PluginGrantStatus)
        : null,
      capability_status: isObjectRecord(entry.capability_status)
        ? (entry.capability_status as unknown as PluginCapabilityStatus)
        : null,
      install_config: normalizeCheckinConfig(entry.install_config),
      env_requirements: Array.isArray(entry.env_requirements)
        ? (entry.env_requirements as PluginEnvRequirement[])
        : [],
      env_status: isObjectRecord(entry.env_status)
        ? (entry.env_status as unknown as PluginEnvStatus)
        : null,
      permission_tier:
        typeof entry.permission_tier === 'string' ? entry.permission_tier : null,
      permission_status: isObjectRecord(entry.permission_status)
        ? (entry.permission_status as unknown as PluginPermissionStatus)
        : null,
    });
  }
  return plugins;
}

function parseCatalogResponse(raw: unknown): {
  source: string | null;
  plugins: CatalogPlugin[];
  starterCatalog: StarterManifest[];
  hasStartersPayload: boolean;
  starters: InstalledStarter[];
} {
  if (Array.isArray(raw)) {
    return {
      source: null,
      plugins: normalizeCatalogPlugins(raw),
      starterCatalog: normalizeStarterCatalog(raw),
      hasStartersPayload: false,
      starters: [],
    };
  }
  if (isObjectRecord(raw) && Array.isArray(raw.plugins)) {
    return {
      source: typeof raw.source === 'string' ? raw.source : null,
      plugins: normalizeCatalogPlugins(raw.plugins),
      starterCatalog: normalizeStarterCatalog(raw.plugins),
      hasStartersPayload: Array.isArray(raw.starters),
      starters: normalizeInstalledStarters(raw.starters),
    };
  }
  return {
    source: null,
    plugins: [],
    starterCatalog: [],
    hasStartersPayload: false,
    starters: [],
  };
}

function parseInstalledManifestPayload(manifestJson: string): {
  agents: PluginAgentEntry[];
  ownedAgentIds: string[];
  installConfig: CheckinSettings | null;
} {
  try {
    const parsed: unknown = JSON.parse(manifestJson);
    if (isObjectRecord(parsed)) {
      const agents = Array.isArray(parsed.agents) ? (parsed.agents as PluginAgentEntry[]) : [];
      const ownedAgentIds = Array.isArray(parsed.owned_agent_ids)
        ? parsed.owned_agent_ids.filter((id): id is string => typeof id === 'string')
        : [];
      return { agents, ownedAgentIds, installConfig: normalizeCheckinConfig(parsed.install_config) };
    }
  } catch {
    return { agents: [], ownedAgentIds: [], installConfig: null };
  }
  return { agents: [], ownedAgentIds: [], installConfig: null };
}

function fromDbRecord(record: InstalledPluginRecord): InstalledPluginSummary {
  const { agents, ownedAgentIds, installConfig } = parseInstalledManifestPayload(record.manifest_json);
  return {
    plugin_id: record.plugin_id,
    version: record.version,
    enabled: record.enabled,
    installed_at: record.installed_at,
    updated_at: record.updated_at,
    agents,
    owned_agent_ids: ownedAgentIds,
    install_config: installConfig,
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
  const agentsList = Array.isArray(raw.agents) ? (raw.agents as PluginAgentEntry[]) : [];
  const singularAgent = isObjectRecord(raw.agent) ? (raw.agent as unknown as PluginAgentEntry) : null;
  return {
    plugin_id: raw.plugin_id,
    version: raw.version,
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
    installed_at: typeof raw.installed_at === 'string' ? raw.installed_at : null,
    updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : null,
    agents: collectManifestAgents({ agents: agentsList, agent: singularAgent }),
    skills: Array.isArray(raw.skills) ? (raw.skills as PluginSkillEntry[]) : [],
    tools: Array.isArray(raw.tools) ? (raw.tools as PluginToolEntry[]) : [],
    oauth_scopes: Array.isArray(raw.oauth_scopes)
      ? raw.oauth_scopes.filter((scope): scope is string => typeof scope === 'string')
      : [],
    agent: singularAgent,
    install_config: normalizeCheckinConfig(raw.install_config),
  };
}

async function fetchJson(
  url: string,
  options: RequestInit,
  allowNotFound = false
): Promise<unknown> {
  const response = await fetchWithTimeout(url, options, PLUGINS_REQUEST_TIMEOUT_MS);
  if (allowNotFound && response.status === 404) {
    return { status: 'not_found' };
  }
  if (!response.ok) {
    throw new Error(`Plugin request failed (${response.status})`);
  }
  return response.json();
}

function collectManifestAgents(entry: {
  agents: PluginAgentEntry[];
  agent?: PluginAgentEntry | null;
}): PluginAgentEntry[] {
  const combined = [...entry.agents];
  if (entry.agent && !combined.some((item) => item.id === entry.agent!.id)) {
    combined.push(entry.agent);
  }
  return combined;
}

function collectProtectedAgentIds(
  remainingInstalled: InstalledPluginSummary[],
  remainingLocal: InstalledPluginRecord[]
): string[] {
  const protectedSet = new Set<string>();
  for (const item of remainingInstalled) {
    for (const agent of collectManifestAgents(item)) protectedSet.add(agent.id);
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

type StoreSet = (
  partial: Partial<PluginState> | ((state: PluginState) => Partial<PluginState>)
) => void;
type StoreGet = () => PluginState;

async function syncStarterAction(
  set: StoreSet,
  pluginId: string,
  action: 'install' | 'uninstall',
  connection?: PluginConnection
): Promise<void> {
  const apiUrl = normalizeApiUrl(connection?.apiUrl);
  if (!apiUrl) return;
  try {
    const response = await fetchWithTimeout(
      `${apiUrl}/api/plugins/${encodeURIComponent(pluginId)}/${action}`,
      {
        method: 'POST',
        headers: starterRequestHeaders(connection?.apiKey),
      },
      PLUGINS_REQUEST_TIMEOUT_MS
    );
    if (!response.ok) {
      throw new Error(`Plugin ${action} failed: HTTP ${response.status}`);
    }
    const payload = await response.json();
    const record = isObjectRecord(payload) ? payload : {};
    if (Array.isArray(record.starters)) {
      set({ installedStarters: normalizeInstalledStarters(record.starters) });
    }
  } catch (err) {
    console.error(`[usePluginStore] Failed to ${action} plugin ${pluginId}:`, err);
  }
}

async function runLoadCatalog(set: StoreSet, get: StoreGet, refresh: boolean): Promise<void> {
  if (get().loading) return;
  const startGen = mutationGeneration;
  const starterStartSeq = starterMutationSequence;
  const creds = getServerCredentials();
  if (!creds) {
    const localRows = await listInstalledPlugins();
    if (mutationGeneration !== startGen) return;
    set({ installed: localRows.map(fromDbRecord), loading: false, error: null });
    return;
  }

  set({ loading: true, error: null });
  try {
    const headers = buildAuthHeaders(creds.apiKey);
    const hasShizuku = await readHasShizuku();
    const params = new URLSearchParams();
    if (refresh) params.set('refresh', 'true');
    if (hasShizuku) params.set('has_shizuku', 'true');
    const query = params.toString() ? `?${params.toString()}` : '';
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
    const starterPatch: Partial<PluginState> =
      parsedCatalog.starterCatalog.length > 0 ? { starterCatalog: parsedCatalog.starterCatalog } : {};
    if (parsedCatalog.hasStartersPayload && starterStartSeq === starterMutationSequence) {
      starterPatch.installedStarters = parsedCatalog.starters;
    }
    set({
      catalog: syncedCatalog,
      installed: mergedInstalled,
      source: parsedCatalog.source,
      loading: false,
      error: null,
      ...starterPatch,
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
    set({ installed: localRows.map(fromDbRecord), loading: false, error: message });
  }
}

async function runInstallPersonaPlugin(
  set: StoreSet,
  get: StoreGet,
  pluginId: string,
  version?: string,
  options?: { hasShizuku?: boolean }
): Promise<void> {
  if (get().busyPluginId || get().busySkillName) return;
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

    const requestBody: Record<string, unknown> = { plugin_id: pluginId };
    if (version) requestBody.version = version;
    if (typeof options?.hasShizuku === 'boolean') requestBody.has_shizuku = options.hasShizuku;

    const raw = await fetchJson(`${creds.baseUrl}/api/plugins/installed`, {
      method: 'POST',
      headers: buildAuthHeaders(creds.apiKey),
      body: JSON.stringify(requestBody),
    });
    const installedEntry = parseInstalledResponse(raw);
    const installAgentsList = collectManifestAgents(installedEntry);
    const ownedAgentIds =
      installAgentsList.length > 0 || priorOwnedIds.length > 0
        ? await installPluginAgents(installAgentsList, priorOwnedIds, knownPluginOwnedIds)
        : [];
    const now = new Date().toISOString();
    await upsertInstalledPlugin({
      plugin_id: installedEntry.plugin_id,
      version: installedEntry.version,
      manifest_json: JSON.stringify({
        agents: installAgentsList,
        skills: installedEntry.skills ?? [],
        owned_agent_ids: ownedAgentIds,
        ...(installedEntry.install_config ? { install_config: installedEntry.install_config } : {}),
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
        ? {
            ...item,
            installed: true,
            installed_version: installedEntry.version,
            skills: item.skills?.map((skill) => ({ ...skill, enabled: true })),
            ...(installedEntry.install_config ? { install_config: installedEntry.install_config } : {}),
          }
        : item
    );
    if (pluginId === CHECKIN_PLUGIN_ID) {
      try {
        await applyCheckinSettings(installedEntry.install_config ?? DEFAULT_CHECKIN_SETTINGS);
      } catch (scheduleErr) {
        console.warn('[usePluginStore] Failed to schedule check-in reminder on install:', scheduleErr);
      }
    }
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
}

async function runUninstallPersonaPlugin(
  set: StoreSet,
  get: StoreGet,
  pluginId: string
): Promise<void> {
  if (get().busyPluginId || get().busySkillName) return;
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
    const fallbackRemoteIds = (
      currentInstalled ? collectManifestAgents(currentInstalled) : []
    ).map((agent) => agent.id);
    const ownedAgentIds =
      currentInstalled?.owned_agent_ids ?? (localRecord ? localOwnedIds : fallbackRemoteIds);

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
    const currentAgents = currentInstalled ? collectManifestAgents(currentInstalled) : [];
    const hasAgents =
      currentAgents.length > 0 ||
      (localRecord ? parseInstalledManifestPayload(localRecord.manifest_json).agents.length > 0 : false);
    await removeInstalledPlugin(pluginId);
    if (pluginId === CHECKIN_PLUGIN_ID) {
      try {
        await clearLocalCheckinSchedule();
      } catch (cleanupErr) {
        console.warn('[usePluginStore] Failed to clear local check-in schedule on uninstall:', cleanupErr);
      }
    }
    if (hasAgents || ownedAgentIds.length > 0) {
      await restoreAgentsAfterPluginUninstall(ownedAgentIds, protectedAgentIds);
      for (const survivor of remainingInstalled) {
        const survivorAgents = collectManifestAgents(survivor);
        if (survivorAgents.length > 0) {
          await installPluginAgents(survivorAgents, survivor.owned_agent_ids ?? []);
        }
      }
      await refreshPersonasAfterUninstall(creds);
    }

    const nextInstalled = get().installed.filter((item) => item.plugin_id !== pluginId);
    const nextCatalog = get().catalog.map((item) =>
      item.id === pluginId
        ? {
            ...item,
            installed: false,
            installed_version: null,
            skills: item.skills?.map((skill) => ({ ...skill, enabled: false })),
            ...(pluginId === CHECKIN_PLUGIN_ID
              ? { install_config: { ...DEFAULT_CHECKIN_SETTINGS, weekdays: [] } }
              : { install_config: null }),
          }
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
    const message = err instanceof Error ? err.message : 'Failed to uninstall plugin';
    set({ busyPluginId: null, error: message });
  }
}

async function runInstallStarterPlugin(
  set: StoreSet,
  manifest: StarterManifest,
  connection?: PluginConnection
): Promise<void> {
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
  await enqueueStarterSync(() => syncStarterAction(set, manifest.id, 'install', connection));
}

async function runUninstallStarterPlugin(
  set: StoreSet,
  pluginId: string,
  connection?: PluginConnection
): Promise<void> {
  starterMutationSequence++;
  set((state) => ({
    installedStarters: state.installedStarters.filter((starter) => starter.pluginId !== pluginId),
  }));
  if (!normalizeApiUrl(connection?.apiUrl)) return;
  await enqueueStarterSync(() => syncStarterAction(set, pluginId, 'uninstall', connection));
}

async function runLoadStartersFromServer(
  get: StoreGet,
  apiUrl: string,
  apiKey: string,
  signal?: AbortSignal
): Promise<void> {
  const base = normalizeApiUrl(apiUrl);
  if (!base) return;
  await whenPluginStoreHydrated();
  const sequence = starterMutationSequence;
  await enqueueStarterSync(async () => {
    const response = await fetchWithTimeout(
      `${base}/api/plugins`,
      {
        method: 'GET',
        headers: starterRequestHeaders(apiKey),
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
    const record = isObjectRecord(payload) ? payload : {};
    get().hydrateFromServer(record.plugins, record.starters);
  });
}

function patchSkillEnabled<T extends { skills?: PluginSkillEntry[] }>(
  items: T[],
  skillName: string,
  enabled: boolean
): T[] {
  return items.map((item) =>
    Array.isArray(item.skills)
      ? {
          ...item,
          skills: item.skills.map((skill) =>
            skill.name === skillName ? { ...skill, enabled } : skill
          ),
        }
      : item
  );
}

async function runToggleSkill(
  set: StoreSet,
  get: StoreGet,
  skillName: string,
  enabled: boolean
): Promise<void> {
  if (get().busySkillName || get().busyPluginId) return;
  const creds = getServerCredentials();
  if (!creds) {
    set({ error: 'Server connection required to toggle skills' });
    return;
  }
  mutationGeneration += 1;
  set({ busySkillName: skillName, error: null });
  try {
    const raw = await fetchJson(
      `${creds.baseUrl}/api/plugins/skills/${encodeURIComponent(skillName)}`,
      {
        method: 'PUT',
        headers: buildAuthHeaders(creds.apiKey),
        body: JSON.stringify({ enabled }),
      }
    );
    const nextEnabled =
      isObjectRecord(raw) && typeof raw.enabled === 'boolean' ? raw.enabled : enabled;
    const nextCatalog = patchSkillEnabled(get().catalog, skillName, nextEnabled);
    const nextInstalled = patchSkillEnabled(get().installed, skillName, nextEnabled);
    mutationGeneration += 1;
    set({ catalog: nextCatalog, installed: nextInstalled, busySkillName: null, error: null });
  } catch (err) {
    mutationGeneration += 1;
    const message = err instanceof Error ? err.message : 'Failed to toggle skill';
    set({ busySkillName: null, error: message });
  }
}

async function runUpdateInstallConfig(
  set: StoreSet,
  get: StoreGet,
  pluginId: string,
  config: CheckinSettings
): Promise<CheckinSettings | null> {
  if (get().busyPluginId || get().busySkillName) return null;
  const creds = getServerCredentials();
  if (!creds) {
    set({ error: 'Server connection required to update plugin config' });
    return null;
  }
  mutationGeneration += 1;
  set({ busyPluginId: pluginId, error: null });
  try {
    const raw = await fetchJson(
      `${creds.baseUrl}/api/plugins/installed/${encodeURIComponent(pluginId)}/install-config`,
      {
        method: 'PUT',
        headers: buildAuthHeaders(creds.apiKey),
        body: JSON.stringify(config),
      }
    );
    const currentInstalled = get().installed.find((item) => item.plugin_id === pluginId);
    if (!currentInstalled || !currentInstalled.enabled) {
      mutationGeneration += 1;
      set({ busyPluginId: null });
      return null;
    }
    const saved =
      (isObjectRecord(raw) ? normalizeCheckinConfig(raw.install_config) : null) ?? config;
    const localRows = await listInstalledPlugins();
    const localRow = localRows.find((row) => row.plugin_id === pluginId);
    if (localRow) {
      let manifestPayload: Record<string, unknown> = {};
      try {
        const parsed: unknown = JSON.parse(localRow.manifest_json);
        if (isObjectRecord(parsed)) manifestPayload = parsed;
      } catch {
        manifestPayload = {};
      }
      await upsertInstalledPlugin({
        ...localRow,
        manifest_json: JSON.stringify({ ...manifestPayload, install_config: saved }),
        updated_at: new Date().toISOString(),
      });
    }
    const nextInstalled = get().installed.map((item) =>
      item.plugin_id === pluginId ? { ...item, install_config: saved } : item
    );
    const nextCatalog = get().catalog.map((item) =>
      item.id === pluginId ? { ...item, install_config: saved } : item
    );
    mutationGeneration += 1;
    set({ installed: nextInstalled, catalog: nextCatalog, busyPluginId: null, error: null });
    return saved;
  } catch (err) {
    mutationGeneration += 1;
    const message = err instanceof Error ? err.message : 'Failed to update plugin config';
    set({ busyPluginId: null, error: message });
    return null;
  }
}

function normalizePersonaToolConfig(raw: unknown, personaId: string): PersonaToolConfig | null {
  if (!isObjectRecord(raw)) return null;
  const toStringList = (val: unknown): string[] =>
    Array.isArray(val) ? val.filter((item): item is string => typeof item === 'string') : [];
  const rawGates = isObjectRecord(raw.gated_tools) ? raw.gated_tools : {};
  const gated_tools: Record<string, PersonaToolGate> = {};
  for (const [toolName, meta] of Object.entries(rawGates)) {
    if (isObjectRecord(meta) && typeof meta.reason === 'string' && typeof meta.label === 'string') {
      gated_tools[toolName] = { reason: meta.reason, label: meta.label };
    }
  }
  return {
    persona_id: typeof raw.persona_id === 'string' ? raw.persona_id : personaId,
    user_id: typeof raw.user_id === 'string' ? raw.user_id : 'owner',
    allowed_tools: toStringList(raw.allowed_tools),
    default_tools: toStringList(raw.default_tools),
    selected_tools: toStringList(raw.selected_tools),
    disabled_tools: toStringList(raw.disabled_tools),
    effective_tools: toStringList(raw.effective_tools),
    gated_tools,
    has_overlay: typeof raw.has_overlay === 'boolean' ? raw.has_overlay : undefined,
    plugin_id: typeof raw.plugin_id === 'string' ? raw.plugin_id : null,
    plugin_version: typeof raw.plugin_version === 'string' ? raw.plugin_version : null,
  };
}

const personaToolsRequestSeq = new Map<string, number>();
const personaToolsSaveQueue = new Map<string, Promise<PersonaToolConfig | null>>();
const lastConfirmedPersonaTools = new Map<string, PersonaToolConfig>();
const lastConfirmedPersonaToolsSeq = new Map<string, number>();

function nextPersonaToolsSeq(personaId: string): number {
  const next = (personaToolsRequestSeq.get(personaId) ?? 0) + 1;
  personaToolsRequestSeq.set(personaId, next);
  return next;
}

function getActiveDevicePermissionTier(get: StoreGet): string | null {
  const entry = get().catalog.find((item) => item.id === 'vela-device-agent');
  return entry?.permission_status?.permission_tier ?? entry?.permission_tier ?? null;
}

async function resolveDevicePermissionTier(
  get: StoreGet,
  creds: { baseUrl: string; apiKey: string },
  personaId: string
): Promise<string | null> {
  const cached = getActiveDevicePermissionTier(get);
  if (cached || personaId !== 'device_agent') return cached;
  try {
    const response = await fetchWithTimeout(
      `${creds.baseUrl}/api/plugins/vela-device-agent/permission-status`,
      {
        method: 'GET',
        headers: buildAuthHeaders(creds.apiKey),
      },
      PLUGINS_REQUEST_TIMEOUT_MS
    );
    if (!response.ok) return null;
    const text = await response.text();
    const parsed: unknown = text ? JSON.parse(text) : null;
    if (isObjectRecord(parsed) && typeof parsed.permission_tier === 'string') {
      return parsed.permission_tier;
    }
    return null;
  } catch {
    return null;
  }
}

async function runLoadPersonaTools(
  set: StoreSet,
  get: StoreGet,
  personaId: string
): Promise<PersonaToolConfig | null> {
  const creds = getServerCredentials();
  if (!creds || !personaId) return null;
  const seq = nextPersonaToolsSeq(personaId);
  try {
    const hasShizuku = await readHasShizuku();
    const permissionTier = await resolveDevicePermissionTier(get, creds, personaId);
    const params = new URLSearchParams({ has_shizuku: String(hasShizuku) });
    if (permissionTier) {
      params.set('permission_tier', permissionTier);
    }
    const response = await fetchWithTimeout(
      `${creds.baseUrl}/api/personas/${encodeURIComponent(personaId)}/tools?${params.toString()}`,
      {
        method: 'GET',
        headers: buildAuthHeaders(creds.apiKey),
      },
      PLUGINS_REQUEST_TIMEOUT_MS
    );
    if (!response.ok) {
      throw new Error(`Failed to load persona tools (${response.status})`);
    }
    const text = await response.text();
    const parsed: unknown = text ? JSON.parse(text) : null;
    const config = normalizePersonaToolConfig(parsed, personaId);
    if (!config) return null;
    if (
      personaToolsRequestSeq.has(personaId) &&
      seq > (lastConfirmedPersonaToolsSeq.get(personaId) ?? 0)
    ) {
      lastConfirmedPersonaTools.set(personaId, config);
      lastConfirmedPersonaToolsSeq.set(personaId, seq);
    }
    if (personaToolsRequestSeq.get(personaId) !== seq) {
      return null;
    }
    set({ personaTools: { ...get().personaTools, [personaId]: config }, error: null });
    return config;
  } catch (err) {
    if (personaToolsRequestSeq.get(personaId) === seq) {
      const message = err instanceof Error ? err.message : 'Failed to load persona tools';
      set({ error: message });
    }
    return null;
  }
}

function runSavePersonaTools(
  set: StoreSet,
  get: StoreGet,
  personaId: string,
  selectedTools: string[]
): Promise<PersonaToolConfig | null> {
  const creds = getServerCredentials();
  if (!creds || !personaId) {
    set({ error: 'Server connection required to save persona tool selection' });
    return Promise.resolve(null);
  }
  const previousConfig = get().personaTools[personaId];
  const seq = nextPersonaToolsSeq(personaId);
  if (previousConfig) {
    if (!lastConfirmedPersonaTools.has(personaId)) {
      lastConfirmedPersonaTools.set(personaId, previousConfig);
    }
    set({
      personaTools: {
        ...get().personaTools,
        [personaId]: {
          ...previousConfig,
          selected_tools: [...selectedTools],
        },
      },
      error: null,
    });
  } else {
    set({ error: null });
  }

  const priorTask = personaToolsSaveQueue.get(personaId) ?? Promise.resolve(null);
  const task = priorTask
    .catch(() => null)
    .then(async (): Promise<PersonaToolConfig | null> => {
      try {
        const hasShizuku = await readHasShizuku();
        const permissionTier = await resolveDevicePermissionTier(get, creds, personaId);
        const bodyPayload: Record<string, unknown> = {
          selected_tools: selectedTools,
          has_shizuku: hasShizuku,
        };
        if (permissionTier) {
          bodyPayload.permission_tier = permissionTier;
        }
        const response = await fetchWithTimeout(
          `${creds.baseUrl}/api/personas/${encodeURIComponent(personaId)}/tools`,
          {
            method: 'PUT',
            headers: buildAuthHeaders(creds.apiKey),
            body: JSON.stringify(bodyPayload),
          },
          PLUGINS_REQUEST_TIMEOUT_MS
        );
        if (!response.ok) {
          throw new Error(`Failed to save persona tools (${response.status})`);
        }
        const text = await response.text();
        const parsed: unknown = text ? JSON.parse(text) : null;
        const config = normalizePersonaToolConfig(parsed, personaId);
        if (!config) return null;
        if (
          personaToolsRequestSeq.has(personaId) &&
          seq > (lastConfirmedPersonaToolsSeq.get(personaId) ?? 0)
        ) {
          lastConfirmedPersonaTools.set(personaId, config);
          lastConfirmedPersonaToolsSeq.set(personaId, seq);
        }
        if (personaToolsRequestSeq.get(personaId) !== seq) {
          return null;
        }
        set({ personaTools: { ...get().personaTools, [personaId]: config }, error: null });
        return config;
      } catch (err) {
        if (personaToolsRequestSeq.get(personaId) === seq) {
          const message = err instanceof Error ? err.message : 'Failed to save persona tools';
          const rollbackConfig = lastConfirmedPersonaTools.get(personaId) ?? previousConfig;
          if (rollbackConfig) {
            set({
              personaTools: { ...get().personaTools, [personaId]: rollbackConfig },
              error: message,
            });
          } else {
            set({ error: message });
          }
        }
        return null;
      }
    });
  personaToolsSaveQueue.set(personaId, task);
  return task;
}

const INITIAL_RESET_STATE = {
  catalog: [] as CatalogPlugin[],
  installed: [] as InstalledPluginSummary[],
  starterCatalog: [] as StarterManifest[],
  installedStarters: [] as InstalledStarter[],
  personaTools: {} as Record<string, PersonaToolConfig>,
  source: null as string | null,
  loading: false,
  busyPluginId: null as string | null,
  busySkillName: null as string | null,
  error: null as string | null,
};

export const usePluginStore = create<PluginState>()(
  persist(
    (set, get) => ({
      ...INITIAL_RESET_STATE,
      loadCatalog: (refresh = false) => runLoadCatalog(set, get, refresh),
      loadPersonaTools: (personaId) => runLoadPersonaTools(set, get, personaId),
      savePersonaTools: (personaId, selectedTools) =>
        runSavePersonaTools(set, get, personaId, selectedTools),
      installPlugin: (pluginOrManifest, versionOrConnection, options) => {
        if (typeof pluginOrManifest === 'string') {
          const version = typeof versionOrConnection === 'string' ? versionOrConnection : undefined;
          return runInstallPersonaPlugin(set, get, pluginOrManifest, version, options);
        }
        const connection =
          typeof versionOrConnection === 'object' && versionOrConnection !== null
            ? versionOrConnection
            : undefined;
        return runInstallStarterPlugin(set, pluginOrManifest, connection);
      },
      uninstallPlugin: (pluginId, connection) => {
        const isInstalledStarter = get().installedStarters.some(
          (starter) => starter.pluginId === pluginId
        );
        const isStarterPack = get().starterCatalog.some((pack) => pack.id === pluginId);
        if (connection !== undefined || isInstalledStarter || isStarterPack) {
          return runUninstallStarterPlugin(set, pluginId, connection);
        }
        return runUninstallPersonaPlugin(set, get, pluginId);
      },
      toggleSkill: (skillName, enabled) => runToggleSkill(set, get, skillName, enabled),
      updateInstallConfig: (pluginId, config) => runUpdateInstallConfig(set, get, pluginId, config),
      hydrateFromServer: (plugins, starters) =>
        set({
          starterCatalog: normalizeStarterCatalog(plugins),
          installedStarters: normalizeInstalledStarters(starters),
        }),
      loadFromServer: (apiUrl, apiKey, signal) =>
        runLoadStartersFromServer(get, apiUrl, apiKey, signal),
      reset: () => {
        mutationGeneration = 0;
        starterMutationSequence++;
        personaToolsRequestSeq.clear();
        personaToolsSaveQueue.clear();
        lastConfirmedPersonaTools.clear();
        lastConfirmedPersonaToolsSeq.clear();
        set(INITIAL_RESET_STATE);
      },
      resetForTest: () => {
        mutationGeneration = 0;
        starterMutationSequence++;
        personaToolsRequestSeq.clear();
        personaToolsSaveQueue.clear();
        lastConfirmedPersonaTools.clear();
        lastConfirmedPersonaToolsSeq.clear();
        set(INITIAL_RESET_STATE);
      },
    }),
    {
      name: 'vela-plugin-starters',
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (state) => ({ installedStarters: state.installedStarters }),
      onRehydrateStorage: () => () => markPluginHydrationDone(),
    }
  )
);
