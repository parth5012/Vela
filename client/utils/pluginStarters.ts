export interface StarterCard {
  id?: string;
  label: string;
  text: string;
  agent: string;
}

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  starter_cards: StarterCard[];
}

export function filterStartersByAgent<T extends StarterCard>(starters: T[], agentId?: string): T[] {
  if (!agentId) return [...starters];
  return starters.filter((starter) => starter.agent === agentId);
}

export function mergeStarterSources(
  configStarters: StarterCard[],
  installedStarters: StarterCard[]
): StarterCard[] {
  const merged: StarterCard[] = [];
  const seen = new Set<string>();
  for (const starter of [...configStarters, ...installedStarters]) {
    if (starter.id) {
      if (seen.has(starter.id)) continue;
      seen.add(starter.id);
    }
    merged.push(starter);
  }
  return merged;
}
