import { useConfigStore } from '../store/useConfigStore';

export type Agent = {
  id: string;
  name: string;
  description?: string;
  icon: string;
  system_prompt?: string;
  compact_prompt_instructions?: string;
  /** Legacy camelCase key still emitted by older server payloads. */
  compactPromptInstructions?: string;
  model?: string;
  is_preset?: boolean;
  allowed_tools?: string[];
  default_tools?: string[];
  selected_tools?: string[];
  disabled_tools?: string[];
  created_at?: string;
  updated_at?: string;
};

/** Shipped id of the built-in default agent (mirrors backend registry). */
export const DEFAULT_AGENT_ID = 'personal assistant';

export const DEFAULT_AGENTS: Agent[] = [
  { id: 'personal assistant', name: 'Personal Assistant', description: 'Warm, approachable, direct general assistant.', icon: '🤖' },
  { id: 'teacher', name: 'Teacher', description: 'Patient, educational instructor helper details examples.', icon: '👩🏫' },
  { id: 'analyst', name: 'Analyst', description: 'Structured, logical, data-driven analyst focusing facts risk assessment.', icon: '📊' },
  { id: 'prompt builder', name: 'Prompt Builder', description: 'Specialized assistant designed help craft, structure, refine agent prompts.', icon: '✍️' },
];

/** URL/filename-safe id derived from a human agent name. */
export function slugifyAgentId(input: string): string {
  const slug = (input || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '');
  return slug || 'agent';
}

/**
 * Agent for a brand-new thread: an explicit id (suggestion starter card)
 * wins, otherwise the configured default is read straight from the config
 * store so a new conversation never inherits the previously tapped agent.
 */
export function resolveNewThreadAgent(explicitAgentId?: string): string {
  if (explicitAgentId) return explicitAgentId;
  return useConfigStore.getState().defaultAgent || DEFAULT_AGENT_ID;
}

/**
 * System prompt for the active agent, sourced from the DB row only.
 * Prefers the row's compact instructions (standalone/local budget path);
 * falls back to the row's full system_prompt, which compileLocalPrompt
 * truncates to its system budget.
 */
export function resolveAgentPrompt(agentId: string, agents: Agent[]): string {
  const agent = agents.find((candidate) => candidate.id === agentId);
  if (!agent) return '';
  return agent.compact_prompt_instructions || agent.compactPromptInstructions || agent.system_prompt || '';
}

export type AgentPatch = Partial<Agent> & { id: string };

/** Keeps only the fields a payload actually carried so overlays never blank values. */
function definedFields(patch: AgentPatch): AgentPatch {
  const out: AgentPatch = { id: patch.id };
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined && key !== 'id') (out as any)[key] = value;
  }
  return out;
}

/** Normalizes a string array from remote payloads, deduplicating and trimming entries. */
function normalizeStringArray(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/** Normalizes one server payload row into a patch, or null when unusable. */
export function normalizeRemoteAgent(raw: unknown): AgentPatch | null {
  const candidate = raw as Record<string, unknown> | null | undefined;
  if (!candidate || typeof candidate.id !== 'string' || !candidate.id.trim()) return null;

  const patch: AgentPatch = { id: candidate.id };
  if (typeof candidate.name === 'string' && candidate.name) patch.name = candidate.name;
  if (typeof candidate.description === 'string') patch.description = candidate.description;
  if (typeof candidate.icon === 'string' && candidate.icon) patch.icon = candidate.icon;
  if (typeof candidate.system_prompt === 'string') patch.system_prompt = candidate.system_prompt;
  if (typeof candidate.compact_prompt_instructions === 'string') {
    patch.compact_prompt_instructions = candidate.compact_prompt_instructions;
  }
  if (typeof candidate.compactPromptInstructions === 'string') {
    patch.compactPromptInstructions = candidate.compactPromptInstructions;
  }
  if (typeof candidate.model === 'string') patch.model = candidate.model;
  const allowedTools = normalizeStringArray(candidate.allowed_tools);
  if (allowedTools !== undefined) patch.allowed_tools = allowedTools;
  const defaultTools = normalizeStringArray(candidate.default_tools);
  if (defaultTools !== undefined) patch.default_tools = defaultTools;
  const selectedTools = normalizeStringArray(candidate.selected_tools);
  if (selectedTools !== undefined) patch.selected_tools = selectedTools;
  const disabledTools = normalizeStringArray(candidate.disabled_tools);
  if (disabledTools !== undefined) patch.disabled_tools = disabledTools;
  return patch;
}

function overlayAgent(base: Agent | undefined, patch: AgentPatch): Agent {
  const seed: Agent = base ?? {
    id: patch.id,
    name: patch.name ?? patch.id,
    icon: '🤖',
    system_prompt: '',
  };
  const merged: Agent = { ...seed, ...definedFields(patch) };
  merged.icon = patch.icon || seed.icon || '🤖';

  // Preserve local user tool selection when remote omits selected_tools, and
  // revalidate against any narrowed allowed_tools ceiling (disabling removed tools).
  if (patch.selected_tools === undefined && seed.selected_tools !== undefined) {
    merged.selected_tools = [...seed.selected_tools];
  }
  if (patch.allowed_tools !== undefined && merged.selected_tools !== undefined) {
    const allowedSet = new Set(patch.allowed_tools);
    const kept = merged.selected_tools.filter((name) => allowedSet.has(name));
    const removed = merged.selected_tools.filter((name) => !allowedSet.has(name));
    const priorDisabled = (seed.disabled_tools ?? []).filter((name) => !allowedSet.has(name));
    merged.selected_tools = kept;
    if (removed.length > 0 || priorDisabled.length > 0 || patch.disabled_tools !== undefined) {
      const mergedDisabled = new Set<string>([
        ...(patch.disabled_tools ?? []),
        ...priorDisabled,
        ...removed,
      ]);
      merged.disabled_tools = Array.from(mergedDisabled);
    }
  }
  return merged;
}

/**
 * Server-mode merge overlay: remote rows lay over local rows by id and
 * local-only rows are never dropped. Order is preserved — remote-only rows
 * are appended.
 */
export function mergeRemoteAgents(local: Agent[], remote: unknown[]): Agent[] {
  const merged = [...local];
  const index = new Map<string, number>(merged.map((agent, position) => [agent.id, position]));

  for (const entry of remote) {
    const patch = normalizeRemoteAgent(entry);
    if (!patch) continue;
    const position = index.get(patch.id);
    if (position === undefined) {
      index.set(patch.id, merged.length);
      merged.push(overlayAgent(undefined, patch));
    } else {
      merged[position] = overlayAgent(merged[position], patch);
    }
  }
  return merged;
}
