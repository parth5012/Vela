/**
 * Suggestion starters plugin (PLG-08, issue #724) client contract.
 *
 * Locked seams:
 * - utils/pluginStarters: StarterCard, PluginManifest, filterStartersByAgent,
 *   mergeStarterSources(configStarters, installedStarters) deduped by card id.
 * - store/usePluginStore: installedStarters (each card carries pluginId),
 *   installPlugin(manifest), uninstallPlugin(pluginId).
 * - app/settings/plugins: catalog screen that renders installed starter cards.
 */

import React from 'react';
import renderer, { act } from 'react-test-renderer';

import { filterStartersByAgent, mergeStarterSources } from '../utils/pluginStarters';
import type { PluginManifest } from '../utils/pluginStarters';
import { mergeRemoteAgents } from '../utils/agents';
import type { Agent } from '../utils/agents';
import { usePluginStore } from '../store/usePluginStore';
import PluginsScreen from '../app/settings/plugins';

jest.mock('expo-router', () => {
  const router = {
    push: jest.fn(),
    back: jest.fn(),
    navigate: jest.fn(),
    replace: jest.fn(),
  };
  return {
    router,
    useRouter: () => router,
    useLocalSearchParams: () => ({}),
    useFocusEffect: (effect: () => void | (() => void)) => {
      const ReactLib = require('react');
      ReactLib.useEffect(() => {
        const cleanup = effect();
        return typeof cleanup === 'function' ? cleanup : undefined;
      }, [effect]);
    },
    Stack: { Screen: () => null },
  };
});

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));

jest.mock('../db/client', () => ({
  db: null,
  expoDb: null,
  initializeDatabase: jest.fn(async () => {}),
  default: null,
}));

jest.mock('../db/agentRepository', () => ({
  getCachedAgents: () => [],
  subscribeAgents: () => () => {},
  refreshAgents: jest.fn(async () => []),
  overlayRemoteAgents: jest.fn(async () => {}),
  listAgents: jest.fn(async () => []),
  getAgent: jest.fn(async () => null),
  insertAgent: jest.fn(async () => null),
  updateAgent: jest.fn(async () => null),
  deleteAgent: jest.fn(async () => true),
  duplicateAgent: jest.fn(async () => null),
}));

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

const CONFIG_STARTERS = [
  {
    label: 'Summarize',
    text: 'Summarize the open thread',
    agent: 'personal assistant',
  },
];

function resetPluginStore(): void {
  // zustand 5 exposes getInitialState; replace the whole state, not one field.
  usePluginStore.setState(usePluginStore.getInitialState(), true);
}

describe('suggestion starters plugin', () => {
  beforeEach(resetPluginStore);

  it('installs every starter card from the catalog manifest', () => {
    const plugin = STARTERS_PLUGIN;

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

    const beforeUninstall = usePluginStore.getState().installedStarters.map((starter) => starter.id);
    expect(beforeUninstall).toEqual(
      expect.arrayContaining([
        ...STARTERS_PLUGIN.starter_cards.map((card) => card.id),
        ...SECOND_PLUGIN.starter_cards.map((card) => card.id),
      ]),
    );

    usePluginStore.getState().uninstallPlugin(STARTERS_PLUGIN.id);

    const installed = usePluginStore.getState().installedStarters;
    expect(installed.map((starter) => starter.id)).toEqual(['starter-device-check']);
    expect(installed.every((starter) => starter.pluginId === SECOND_PLUGIN.id)).toBe(true);
  });

  it('keeps every installed starter agent resolvable through the server overlay', () => {
    usePluginStore.getState().installPlugin(STARTERS_PLUGIN);
    const starters = usePluginStore.getState().installedStarters;
    const starterAgentIds: string[] = Array.from(
      new Set(starters.map((starter) => starter.agent).filter((id): id is string => Boolean(id))),
    );
    expect(starterAgentIds).toEqual(expect.arrayContaining(['teacher', 'analyst']));

    // Local DB rows mirror the agent ids the installed starters point at,
    // plus one custom agent no server payload knows about.
    const localAgents: Agent[] = [
      ...starterAgentIds.map((id) => ({
        id,
        name: `Local ${id}`,
        icon: '🤖',
        ...(id === 'teacher' ? { is_preset: true } : {}),
      })),
      { id: 'my-custom', name: 'My Custom', icon: '✨' },
    ];

    const merged = mergeRemoteAgents(localAgents, [
      { id: 'teacher', name: 'Teacher (server)', is_preset: true },
      { id: 'remote-only', name: 'Remote Only' },
    ]);
    const mergedIds = merged.map((agent) => agent.id);

    // Local-only rows survive the overlay pass untouched.
    expect(mergedIds).toEqual(expect.arrayContaining(localAgents.map((agent) => agent.id)));
    expect(merged.find((agent) => agent.id === 'my-custom')).toEqual(
      localAgents.find((agent) => agent.id === 'my-custom'),
    );

    // The same-id remote row overlays in place and the new row is appended.
    expect(merged.find((agent) => agent.id === 'teacher')).toMatchObject({
      name: 'Teacher (server)',
      is_preset: true,
    });
    expect(mergedIds).toContain('remote-only');

    // Property under test: the overlay pass never drops local agents the
    // installed starters depend on.
    for (const agentId of starterAgentIds) {
      expect(mergedIds).toContain(agentId);
    }
  });

  it('merges config starters with installed plugin starters for the messaging screen', () => {
    usePluginStore.getState().installPlugin(STARTERS_PLUGIN);
    const installed = usePluginStore.getState().installedStarters;
    const installedSnapshot = installed.map((starter) => ({ ...starter }));

    const merged = mergeStarterSources(CONFIG_STARTERS, installed);

    expect(merged.map((starter) => starter.label)).toEqual(
      expect.arrayContaining(['Summarize', 'Teach Concept', 'Data Analyst', 'Explain Big-O']),
    );

    // Dedupe by card id: the same installed cards passed twice collapse.
    expect(mergeStarterSources(installed, installed)).toHaveLength(installed.length);

    // The agent filter narrows the merged list across both sources.
    expect(filterStartersByAgent(merged, 'teacher').map((starter) => starter.label)).toEqual([
      'Teach Concept',
      'Explain Big-O',
    ]);
    expect(
      filterStartersByAgent(merged, 'personal assistant').map((starter) => starter.label),
    ).toContain('Summarize');

    // Merging is pure: the live store array is neither aliased nor mutated.
    expect(installed).toEqual(installedSnapshot);
    expect(usePluginStore.getState().installedStarters).toEqual(installedSnapshot);
  });

  it('dedupes config starters by id and keeps config starters without ids', () => {
    usePluginStore.getState().installPlugin(STARTERS_PLUGIN);
    const installed = usePluginStore.getState().installedStarters;

    // Config starters are {label, text, agent}: an optional id may collide
    // with an installed card, and most have no id at all.
    const configStarters = [
      {
        id: 'starter-teach-binary-search',
        label: 'Config Duplicate',
        text: 'Same id as an installed card',
        agent: 'teacher',
      },
      {
        label: 'Summarize',
        text: 'Summarize the open thread',
        agent: 'personal assistant',
      },
    ];

    const merged = mergeStarterSources(configStarters, installed);

    expect(merged.filter((starter) => starter.id === 'starter-teach-binary-search')).toHaveLength(1);
    expect(merged).toHaveLength(installed.length + 1);
    expect(merged.some((starter) => starter.label === 'Summarize')).toBe(true);
  });

  it('renders installed starter labels from the store', async () => {
    usePluginStore.getState().installPlugin(STARTERS_PLUGIN);

    let component: any;
    await act(async () => {
      component = renderer.create(React.createElement(PluginsScreen));
      await Promise.resolve();
    });

    const readText = () =>
      component.root
        .findAllByType('Text')
        .map((node: any) => node.props.children)
        .flat(Infinity)
        .join(' ');

    expect(readText()).toContain('Teach Concept');
    expect(readText()).toContain('Explain Big-O');

    await act(async () => {
      usePluginStore.getState().uninstallPlugin(STARTERS_PLUGIN.id);
      await Promise.resolve();
    });
    await act(async () => {
      component.update(React.createElement(PluginsScreen));
      await Promise.resolve();
    });

    expect(readText()).not.toContain('Teach Concept');
    expect(readText()).not.toContain('Explain Big-O');

    act(() => component.unmount());
  });
});
