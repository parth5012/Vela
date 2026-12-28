import { db } from './client';
import { agents, threads, AgentEntity } from './schema';
import { and, eq, desc, inArray, sql } from 'drizzle-orm';
import { useConfigStore } from '../store/useConfigStore';
import { useChatStore } from '../store/useChatStore';
import { instrumentQuery, instrumentWrite } from '../utils/storageMetrics';
import { PRESET_AGENTS } from '../utils/seedAgents';
import {
  Agent,
  DEFAULT_AGENTS,
  AgentPatch,
  mergeRemoteAgents,
  normalizeRemoteAgent,
  slugifyAgentId,
} from '../utils/agents';

/**
 * Local-first agent repository (#357).
 *
 * SQLite is the source of truth for agents on the device: presets are seeded
 * at launch (utils/seedAgents.ts), user-created agents are written here, and
 * server-mode payloads are merged over the local rows by id — never replacing
 * them. Every mutation refreshes the shared cache that `useAgents()` renders.
 *
 * Safe to call when the database is unavailable (test / non-native
 * environments): read functions return []/null and writes no-op.
 */

type AgentsListener = () => void;

const listeners = new Set<AgentsListener>();
let cachedAgents: Agent[] | null = null;

export function subscribeAgents(listener: AgentsListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getCachedAgents(): Agent[] {
  return cachedAgents && cachedAgents.length > 0 ? cachedAgents : DEFAULT_AGENTS;
}

function notifyAgentsChanged(): void {
  Array.from(listeners).forEach((listener) => listener());
}

function toAgent(row: AgentEntity): Agent {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? undefined,
    icon: row.icon || '🤖',
    system_prompt: row.system_prompt,
    compact_prompt_instructions: row.compact_prompt_instructions ?? undefined,
    model: row.model ?? undefined,
    is_preset: !!row.is_preset,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

async function uniqueAgentId(base: string): Promise<string> {
  const taken = new Set((await listAgents()).map((agent) => agent.id));
  if (!taken.has(base)) return base;
  let suffix = 2;
  while (taken.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

export async function listAgents(): Promise<Agent[]> {
  if (!db) return [];
  // Presets first, in seeded order, then user-created agents.
  const rows = await instrumentQuery<AgentEntity[]>('agents.list', () =>
    db.select().from(agents).orderBy(desc(agents.is_preset), sql`rowid ASC`)
  );
  return rows.map(toAgent);
}

export async function getAgent(id: string): Promise<Agent | null> {
  if (!db) return null;
  const rows = await instrumentQuery<AgentEntity[]>('agents.get', () =>
    db.select().from(agents).where(eq(agents.id, id)).limit(1)
  );
  return rows.length > 0 ? toAgent(rows[0]) : null;
}

export interface AgentInput {
  id?: string;
  name: string;
  description?: string | null;
  icon?: string | null;
  system_prompt?: string;
  compact_prompt_instructions?: string | null;
  model?: string | null;
  is_preset?: boolean;
}

export async function insertAgent(input: AgentInput): Promise<Agent | null> {
  if (!db) return null;
  const name = input.name?.trim() || 'Untitled agent';
  const id = input.id?.trim() || (await uniqueAgentId(slugifyAgentId(name)));
  if (await getAgent(id)) return null;

  const now = new Date().toISOString();
  await instrumentWrite('agents.insert', () =>
    db.insert(agents).values({
      id,
      name,
      description: input.description ?? null,
      icon: input.icon ?? DEFAULT_AGENTS.find((agent) => agent.id === id)?.icon ?? '🤖',
      system_prompt: input.system_prompt ?? '',
      compact_prompt_instructions: input.compact_prompt_instructions ?? null,
      model: input.model ?? null,
      is_preset: input.is_preset ?? false,
      created_at: now,
      updated_at: now,
    })
  );
  await refreshAgents();
  return getAgent(id);
}

export async function updateAgent(id: string, patch: Partial<AgentInput>): Promise<Agent | null> {
  if (!db) return null;
  const existing = await getAgent(id);
  if (!existing) return null;

  const set: Partial<AgentEntity> = { updated_at: new Date().toISOString() };
  if (patch.name !== undefined) set.name = patch.name;
  if (patch.description !== undefined) set.description = patch.description;
  if (patch.icon !== undefined) set.icon = patch.icon;
  if (patch.system_prompt !== undefined) set.system_prompt = patch.system_prompt;
  if (patch.compact_prompt_instructions !== undefined) {
    set.compact_prompt_instructions = patch.compact_prompt_instructions;
  }
  if (patch.model !== undefined) set.model = patch.model;
  if (patch.is_preset !== undefined) set.is_preset = patch.is_preset;

  await instrumentWrite('agents.update', () =>
    db.update(agents).set(set).where(eq(agents.id, id))
  );
  await refreshAgents();
  return getAgent(id);
}

/**
 * Deletes an agent after re-pointing every thread that used it.
 *
 * Threads are repointed at `config.defaultAgent`; if that is the agent being
 * deleted (or points at something no longer present) the first surviving
 * agent wins and becomes the new default. There is deliberately no
 * `|| 'personal assistant'` fallback here: an orphan id would be masked
 * instead of fixed, and the floor of one agent guarantees a valid target.
 */
export async function deleteAgent(id: string): Promise<boolean> {
  if (!db) return false;
  const all = await listAgents();
  if (!all.some((agent) => agent.id === id)) return false;

  const survivors = all.filter((agent) => agent.id !== id);
  if (survivors.length === 0) return false;

  const config = useConfigStore.getState();
  let target = config.defaultAgent;
  if (!target || target === id || !survivors.some((agent) => agent.id === target)) {
    target = survivors[0].id;
  }
  if (target !== config.defaultAgent) config.setDefaultAgent(target);

  await instrumentWrite('agents.delete', async () => {
    await db.update(threads).set({ agent: target }).where(eq(threads.agent, id));
    await db.delete(agents).where(eq(agents.id, id));
  });
  // Keep the in-memory store in sync with the re-point above. Otherwise the
  // next addMessage -> saveThread would write the stale, now-deleted agent id
  // back into SQLite and resurrect it.
  useChatStore.setState((state) => ({
    threads: state.threads.map((t) => (t.agent === id ? { ...t, agent: target } : t)),
  }));
  await refreshAgents();
  return true;
}

/**
 * Copies an agent as a new non-preset row: fresh slug id, "<name> copy".
 */
export async function duplicateAgent(id: string): Promise<Agent | null> {
  if (!db) return null;
  const source = await getAgent(id);
  if (!source) return null;

  const now = new Date().toISOString();
  const newId = await uniqueAgentId(slugifyAgentId(`${source.name} copy`));
  await instrumentWrite('agents.duplicate', () =>
    db.insert(agents).values({
      id: newId,
      name: `${source.name} copy`,
      description: source.description ?? null,
      icon: source.icon || '🤖',
      system_prompt: source.system_prompt ?? '',
      compact_prompt_instructions: source.compact_prompt_instructions ?? null,
      model: source.model ?? null,
      is_preset: false,
      created_at: now,
      updated_at: now,
    })
  );
  await refreshAgents();
  return getAgent(newId);
}

async function upsertAgentRow(agent: Agent): Promise<void> {
  if (!db) return;
  const now = new Date().toISOString();
  const row = {
    id: agent.id,
    name: agent.name,
    description: agent.description ?? null,
    icon: agent.icon || '🤖',
    system_prompt: agent.system_prompt ?? '',
    compact_prompt_instructions:
      agent.compact_prompt_instructions ?? agent.compactPromptInstructions ?? null,
    model: agent.model ?? null,
    is_preset: agent.is_preset ?? false,
    created_at: now,
    updated_at: now,
  };
  await instrumentWrite('agents.upsert', () =>
    db
      .insert(agents)
      .values(row)
      .onConflictDoUpdate({
        target: agents.id,
        set: {
          name: row.name,
          description: row.description,
          icon: row.icon,
          system_prompt: row.system_prompt,
          compact_prompt_instructions: row.compact_prompt_instructions,
          model: row.model,
          is_preset: row.is_preset,
          updated_at: row.updated_at,
        },
      })
  );
}

export interface OverlayRemoteAgentsOptions {
  preserveCustomNonPreset?: boolean;
}

/**
 * Server-mode merge overlay for `GET /chat/personas`.
 *
 * Remote rows overlay local rows by id; local-only rows are never dropped and
 * fields the payload does not carry (system prompt, preset flag, icon) are
 * preserved. Standalone must never call this with remote data.
 */
export async function overlayRemoteAgents(
  remote: unknown[],
  options?: OverlayRemoteAgentsOptions
): Promise<void> {
  const patches = (Array.isArray(remote) ? remote : [])
    .map(normalizeRemoteAgent)
    .filter((patch): patch is AgentPatch => patch !== null);
  if (patches.length === 0) return;

  const local = db ? await listAgents() : getCachedAgents();
  // Never trust `is_preset` from the server payload: a remote `false` would
  // demote a seeded preset (stopping the seeder from re-syncing it and exposing
  // Edit/Delete), and a remote `true` would lock a custom row as a preset.
  const localPreset = new Map(local.map((a) => [a.id, !!a.is_preset]));
  const filteredPatches = options?.preserveCustomNonPreset
    ? patches.filter((patch) => {
        const existingPreset = localPreset.get(patch.id);
        return existingPreset === undefined || existingPreset;
      })
    : patches;
  if (filteredPatches.length === 0) return;

  const remoteIds = new Set(filteredPatches.map((patch) => patch.id));
  const merged = mergeRemoteAgents(local, filteredPatches).map((agent) =>
    remoteIds.has(agent.id) ? { ...agent, is_preset: localPreset.get(agent.id) ?? false } : agent
  );

  if (!db) {
    cachedAgents = merged;
    notifyAgentsChanged();
    return;
  }

  await Promise.all(
    merged.filter((agent) => remoteIds.has(agent.id)).map((agent) => upsertAgentRow(agent))
  );
  await refreshAgents();
}

export async function refreshAgents(): Promise<Agent[]> {
  const rows = await listAgents();
  cachedAgents = rows.length > 0 ? rows : DEFAULT_AGENTS;
  notifyAgentsChanged();
  return cachedAgents;
}

const SHARED_BUILTIN_AGENT_IDS = new Set(['google_workspace', 'device_agent', 'check-in', 'coder']);

export async function installPluginAgents(
  remote: unknown[],
  priorOwnedAgentIds: string[] = [],
  knownPluginAgentIds: string[] = []
): Promise<string[]> {
  const patches = (Array.isArray(remote) ? remote : [])
    .map(normalizeRemoteAgent)
    .filter((patch): patch is AgentPatch => patch !== null);
  const protectedBuiltinIds = new Set([
    ...PRESET_AGENTS.map((preset) => preset.id),
    ...SHARED_BUILTIN_AGENT_IDS,
  ]);
  if (patches.length === 0) {
    return priorOwnedAgentIds.filter((id) => !protectedBuiltinIds.has(id));
  }

  const local = db ? await listAgents() : getCachedAgents();
  const localById = new Map(local.map((agent) => [agent.id, agent]));
  const priorOwnedSet = new Set(priorOwnedAgentIds.filter((id) => !protectedBuiltinIds.has(id)));
  const pluginManagedSet = new Set([
    ...priorOwnedSet,
    ...knownPluginAgentIds.filter((id) => !protectedBuiltinIds.has(id)),
  ]);

  const safePatches: AgentPatch[] = [];
  const ownedSet = new Set<string>(priorOwnedSet);
  for (const patch of patches) {
    const existing = localById.get(patch.id);
    if (
      existing &&
      !existing.is_preset &&
      !pluginManagedSet.has(patch.id) &&
      !SHARED_BUILTIN_AGENT_IDS.has(patch.id)
    ) {
      continue;
    }
    safePatches.push(patch);
    if (!protectedBuiltinIds.has(patch.id) && (!existing || pluginManagedSet.has(patch.id))) {
      ownedSet.add(patch.id);
    }
  }

  if (safePatches.length > 0) {
    await overlayRemoteAgents(safePatches);
  }
  return Array.from(ownedSet);
}

async function repointThreadsAfterAgentRemoval(
  removedIds: string[],
  remainingAgents: Agent[]
): Promise<void> {
  if (removedIds.length === 0 || remainingAgents.length === 0) return;
  const removedSet = new Set(removedIds);
  const config = useConfigStore.getState();
  let target = config.defaultAgent;
  if (!target || removedSet.has(target) || !remainingAgents.some((agent) => agent.id === target)) {
    target = remainingAgents[0].id;
  }
  if (target !== config.defaultAgent) {
    config.setDefaultAgent(target);
  }
  if (db) {
    await db.update(threads).set({ agent: target }).where(inArray(threads.agent, removedIds));
  }
  useChatStore.setState((state) => ({
    threads: state.threads.map((thread) =>
      thread.agent && removedSet.has(thread.agent) ? { ...thread, agent: target } : thread
    ),
  }));
}

export async function restoreAgentsAfterPluginUninstall(
  ownedAgentIds: string[],
  protectedAgentIds: string[] = []
): Promise<void> {
  const presetIds = new Set(PRESET_AGENTS.map((preset) => preset.id));
  const protectedSet = new Set([...protectedAgentIds, ...SHARED_BUILTIN_AGENT_IDS]);
  const removableIds = ownedAgentIds.filter((id) => !presetIds.has(id) && !protectedSet.has(id));
  const removableSet = new Set(removableIds);

  if (!db) {
    const base = cachedAgents && cachedAgents.length > 0 ? cachedAgents : DEFAULT_AGENTS;
    const filtered = base.filter((agent) => !removableSet.has(agent.id));
    cachedAgents = mergeRemoteAgents(
      filtered,
      PRESET_AGENTS.map((preset) => ({
        id: preset.id,
        name: preset.name,
        description: preset.description,
        icon: preset.icon,
        system_prompt: preset.system_prompt,
        compact_prompt_instructions: preset.compact_prompt_instructions,
        is_preset: true,
      }))
    );
    await repointThreadsAfterAgentRemoval(removableIds, cachedAgents);
    notifyAgentsChanged();
    return;
  }

  if (removableIds.length > 0) {
    const allBefore = await listAgents();
    const survivors = allBefore.filter((agent) => !removableSet.has(agent.id));
    await repointThreadsAfterAgentRemoval(removableIds, survivors);
    await db
      .delete(agents)
      .where(and(inArray(agents.id, removableIds), eq(agents.is_preset, false)));
  }
  const now = new Date().toISOString();
  await Promise.all(
    PRESET_AGENTS.map((preset) =>
      db
        .update(agents)
        .set({
          name: preset.name,
          description: preset.description,
          icon: preset.icon,
          system_prompt: preset.system_prompt,
          compact_prompt_instructions: preset.compact_prompt_instructions,
          updated_at: now,
        })
        .where(and(eq(agents.id, preset.id), eq(agents.is_preset, true)))
    )
  );
  await refreshAgents();
}
