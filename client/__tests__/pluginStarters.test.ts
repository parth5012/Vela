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
import { usePluginStore } from '../store/usePluginStore';
import PluginsScreen from '../app/settings/plugins';

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({}),
}));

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

  it('renders installed starter labels on the plugins screen', async () => {
    usePluginStore.getState().installPlugin(STARTERS_PLUGIN);

    let component: any;
    await act(async () => {
      component = renderer.create(React.createElement(PluginsScreen));
      await Promise.resolve();
    });

    const text = component.root
      .findAllByType('Text')
      .map((node: any) => node.props.children)
      .flat(Infinity)
      .join(' ');

    expect(text).toContain('Teach Concept');
    expect(text).toContain('Explain Big-O');

    act(() => component.unmount());
  });
});
