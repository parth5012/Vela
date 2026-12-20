import { fetchWithTimeout } from '../utils/fetchWithTimeout';
import { PLUGINS_REQUEST_TIMEOUT_MS, usePluginStore } from '../store/usePluginStore';
import type { PluginManifest } from '../utils/pluginStarters';

jest.mock('../utils/fetchWithTimeout', () => ({
  fetchWithTimeout: jest.fn(),
}));

const mockFetchWithTimeout = fetchWithTimeout as jest.Mock;

const MANIFEST: PluginManifest = {
  id: 'suggestion-starters',
  name: 'Suggestion Starters',
  version: '1.0.0',
  starter_cards: [
    { id: 'starter-a', label: 'Teach', text: 'Teach binary search', agent: 'teacher' },
    { id: 'starter-b', label: 'Analyze', text: 'Analyze the data', agent: 'analyst' },
  ],
};

const CONNECTION = { apiUrl: ' http://vela.test/ ', apiKey: 'secret-key' };

const jsonResponse = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

const installedIds = () =>
  usePluginStore.getState().installedStarters.map((starter) => starter.id);

let errorSpy: jest.SpyInstance;

beforeEach(() => {
  usePluginStore.setState(usePluginStore.getInitialState(), true);
  mockFetchWithTimeout.mockReset();
  errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  errorSpy.mockRestore();
});

describe('usePluginStore server sync', () => {
  it('applies the install locally before the request resolves and posts to the catalog', async () => {
    let resolveFetch: (value: unknown) => void = () => {};
    mockFetchWithTimeout.mockReturnValue(
      new Promise((resolve) => {
        resolveFetch = resolve;
      })
    );

    const pending = usePluginStore.getState().installPlugin(MANIFEST, CONNECTION);

    expect(installedIds()).toEqual(['starter-a', 'starter-b']);
    expect(mockFetchWithTimeout).toHaveBeenCalledTimes(1);
    const [url, init, timeout] = mockFetchWithTimeout.mock.calls[0];
    expect(url).toBe('http://vela.test/api/plugins/suggestion-starters/install');
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer secret-key');
    expect(timeout).toBe(PLUGINS_REQUEST_TIMEOUT_MS);

    resolveFetch(jsonResponse({ starters: [] }));
    await pending;
  });

  it('reconciles installed starters from the install response', async () => {
    mockFetchWithTimeout.mockResolvedValue(
      jsonResponse({
        starters: [
          {
            id: 'server-card',
            label: 'Server',
            text: 'From server',
            agent: 'teacher',
            pluginId: 'remote-plugin',
          },
        ],
      })
    );

    await usePluginStore.getState().installPlugin(MANIFEST, CONNECTION);

    expect(usePluginStore.getState().installedStarters).toEqual([
      {
        id: 'server-card',
        label: 'Server',
        text: 'From server',
        agent: 'teacher',
        pluginId: 'remote-plugin',
      },
    ]);
  });

  it('keeps the local starters when the install request fails', async () => {
    mockFetchWithTimeout.mockRejectedValue(new Error('offline'));

    await usePluginStore.getState().installPlugin(MANIFEST, CONNECTION);

    expect(installedIds()).toEqual(['starter-a', 'starter-b']);
    expect(errorSpy).toHaveBeenCalled();
  });

  it('skips the request without a connection', async () => {
    await usePluginStore.getState().installPlugin(MANIFEST);

    expect(mockFetchWithTimeout).not.toHaveBeenCalled();
    expect(installedIds()).toEqual(['starter-a', 'starter-b']);
  });

  it('posts uninstall for the plugin and reconciles the remaining starters', async () => {
    await usePluginStore.getState().installPlugin(MANIFEST);
    mockFetchWithTimeout.mockResolvedValue(jsonResponse({ starters: [] }));

    await usePluginStore.getState().uninstallPlugin('suggestion-starters', CONNECTION);

    const [url, init] = mockFetchWithTimeout.mock.calls[0];
    expect(url).toBe('http://vela.test/api/plugins/suggestion-starters/uninstall');
    expect(init.method).toBe('POST');
    expect(usePluginStore.getState().installedStarters).toEqual([]);
  });

  it('does not hydrate a response for a torn-down request', async () => {
    await usePluginStore.getState().installPlugin(MANIFEST);
    const controller = new AbortController();
    mockFetchWithTimeout.mockImplementation(async () => {
      controller.abort();
      return jsonResponse({ plugins: [], starters: [] });
    });

    await usePluginStore
      .getState()
      .loadFromServer('http://vela.test', 'secret-key', controller.signal);

    expect(installedIds()).toEqual(['starter-a', 'starter-b']);
  });
});
