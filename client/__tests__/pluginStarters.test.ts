/**
 * Suggestion starters plugin (PLG-08, issue #724) client contract.
 *
 * Store/logic level: @testing-library/react-native is not a dependency, so
 * rendered UI stays covered by the Playwright e2e suite in PLG-08-05.
 *
 * Locked seam:
 * - utils/pluginStarters: StarterCard, PluginManifest, filterStartersByAgent.
 * - store/usePluginStore: installedStarters (each card carries pluginId),
 *   installPlugin(manifest), uninstallPlugin(pluginId).
 */

import { mergeRemoteAgents } from '../utils/agents';
import { filterStartersByAgent } from '../utils/pluginStarters';
import type { PluginManifest } from '../utils/pluginStarters';
import { usePluginStore } from '../store/usePluginStore';

const STARTERS_PLUGIN: PluginManifest = {
  id: 'suggestion-starters',
  name: 'Suggestion Starters',
  version: '1.0.0',
  starter_cards: [
    {
      id: 'starter-teach-binary-search',
      label: 'Teach Concept',
      text: 'Teach the intuition behind binary search with a trace example',
      agent: 'teacher',
    },
    {
      id: 'starter-world-cup-analysis',
      label: 'Data Analyst',
      text: 'Analyze key features of 2026 FIFA World Cup matches',
      agent: 'analyst',
    },
    {
      id: 'starter-explain-big-o',
      label: 'Explain Big-O',
      text: 'Explain Big-O with a growth-rate table',
      agent: 'teacher',
    },
  ],
};

const SECOND_PLUGIN: PluginManifest = {
  id: 'device-checks',
  name: 'Device Checks',
  version: '0.1.0',
  starter_cards: [
    {
      id: 'starter-device-check',
      label: 'Device Check',
      text: 'Check battery, storage and connectivity',
      agent: 'personal assistant',
    },
  ],
};

const CATALOG: { plugins: PluginManifest[] } = { plugins: [STARTERS_PLUGIN, SECOND_PLUGIN] };

function resetPluginStore(): void {
  usePluginStore.setState({ installedStarters: [] });
}

describe('suggestion starters plugin', () => {
  beforeEach(resetPluginStore);

  it('installs every starter card from the catalog manifest', () => {
    const plugin = CATALOG.plugins[0];

    usePluginStore.getState().installPlugin(plugin);

    const { installedStarters } = usePluginStore.getState();
    expect(installedStarters.map((starter) => starter.id)).toEqual(
      plugin.starter_cards.map((card) => card.id),
    );
    expect(installedStarters[0]).toMatchObject(plugin.starter_cards[0]);
    expect(installedStarters.every((starter) => starter.pluginId === plugin.id)).toBe(true);
  });

  it('is idempotent by card id when the same plugin is installed twice', () => {
    usePluginStore.getState().installPlugin(STARTERS_PLUGIN);
    usePluginStore.getState().installPlugin(STARTERS_PLUGIN);

    const ids = usePluginStore.getState().installedStarters.map((starter) => starter.id);
    expect(ids).toHaveLength(STARTERS_PLUGIN.starter_cards.length);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('filters starter cards by agent and returns all when no agent is given', () => {
    usePluginStore.getState().installPlugin(STARTERS_PLUGIN);
    const starters = usePluginStore.getState().installedStarters;

    expect(filterStartersByAgent(starters, 'teacher').map((starter) => starter.id)).toEqual([
      'starter-teach-binary-search',
      'starter-explain-big-o',
    ]);
    expect(filterStartersByAgent(starters, 'analyst').map((starter) => starter.id)).toEqual([
      'starter-world-cup-analysis',
    ]);
    expect(filterStartersByAgent(starters, 'unknown-agent')).toEqual([]);
    expect(filterStartersByAgent(starters)).toHaveLength(starters.length);
  });

  it('uninstall removes only the cards owned by that plugin', () => {
    usePluginStore.getState().installPlugin(STARTERS_PLUGIN);
    usePluginStore.getState().installPlugin(SECOND_PLUGIN);

    usePluginStore.getState().uninstallPlugin(STARTERS_PLUGIN.id);

    const installed = usePluginStore.getState().installedStarters;
    expect(installed.map((starter) => starter.id)).toEqual(['starter-device-check']);
    expect(installed.every((starter) => starter.pluginId === SECOND_PLUGIN.id)).toBe(true);
  });

  it('keeps installed starters through an agents overlay pass', () => {
    usePluginStore.getState().installPlugin(STARTERS_PLUGIN);
    const beforeOverlay = usePluginStore.getState().installedStarters;

    const mergedAgents = mergeRemoteAgents([], [
      { id: 'teacher', name: 'Teacher (server)', compact_prompt_instructions: 'remote' },
      { id: 'plugin-provided', name: 'Plugin Agent', is_preset: true },
    ]);

    expect(mergedAgents.map((agent) => agent.id)).toEqual(['teacher', 'plugin-provided']);
    expect(usePluginStore.getState().installedStarters).toEqual(beforeOverlay);
  });
});
