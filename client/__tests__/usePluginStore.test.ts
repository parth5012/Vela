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
  starter_cards: [{ id: 'starter-a', label: 'Teach', text: 'Teach binary search', agent: 'teacher' }],
};

const SECOND_MANIFEST: PluginManifest = {
  id: 'device-checks',
  name: 'Device Checks',
  version: '0.1.0',
  starter_cards: [{ id: 'starter-b', label: 'Device', text: 'Check the device', agent: 'analyst' }],
};

const CONNECTION = { apiUrl: ' http://vela.test/ ', apiKey: 'secret-key' };

const jsonResponse = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

const serverStarter = (id: string, pluginId: string) => ({
  id,
  label: id,
  text: `${id} text`,
  agent: 'teacher',
  pluginId,
});

const startersSnapshot = (...starters: ReturnType<typeof serverStarter>[]) =>
  jsonResponse({ starters });

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

type Deferred = { promise: Promise<unknown>; resolve: (value: unknown) => void };

function deferred(): Deferred {
  let resolve: (value: unknown) => void = () => {};
  const promise = new Promise<unknown>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function mockDeferredFetch(): Deferred[] {
  const deferreds: Deferred[] = [];
  mockFetchWithTimeout.mockImplementation(() => {
    const next = deferred();
    deferreds.push(next);
    return next.promise;
  });
  return deferreds;
}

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
    const deferreds = mockDeferredFetch();

    const pending = usePluginStore.getState().installPlugin(MANIFEST, CONNECTION);

    expect(installedIds()).toEqual(['starter-a']);
    await tick();
    expect(mockFetchWithTimeout).toHaveBeenCalledTimes(1);
    const [url, init, timeout] = mockFetchWithTimeout.mock.calls[0];
    expect(url).toBe('http://vela.test/api/plugins/suggestion-starters/install');
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer secret-key');
    expect(timeout).toBe(PLUGINS_REQUEST_TIMEOUT_MS);

    deferreds[0].resolve(startersSnapshot());
    await pending;
  });

  it('reconciles installed starters from the install response', async () => {
    mockFetchWithTimeout.mockResolvedValue(
      startersSnapshot(serverStarter('server-card', 'remote-plugin'))
    );

    await usePluginStore.getState().installPlugin(MANIFEST, CONNECTION);

    expect(usePluginStore.getState().installedStarters).toEqual([
      {
        id: 'server-card',
        label: 'server-card',
        text: 'server-card text',
        agent: 'teacher',
        pluginId: 'remote-plugin',
      },
    ]);
  });

  it('keeps the local starters when the install request fails', async () => {
    mockFetchWithTimeout.mockRejectedValue(new Error('offline'));

    await usePluginStore.getState().installPlugin(MANIFEST, CONNECTION);

    expect(installedIds()).toEqual(['starter-a']);
    expect(errorSpy).toHaveBeenCalled();
  });

  it('skips the request without a connection', async () => {
    await usePluginStore.getState().installPlugin(MANIFEST);

    expect(mockFetchWithTimeout).not.toHaveBeenCalled();
    expect(installedIds()).toEqual(['starter-a']);
  });

  it('posts uninstall for the plugin and reconciles the remaining starters', async () => {
    await usePluginStore.getState().installPlugin(MANIFEST);
    mockFetchWithTimeout.mockResolvedValue(startersSnapshot());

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

    expect(installedIds()).toEqual(['starter-a']);
  });

  it('does not let a stale GET snapshot overwrite a newer local install', async () => {
    const deferreds = mockDeferredFetch();
    const loading = usePluginStore.getState().loadFromServer('http://vela.test', 'secret-key');
    await tick();
    expect(mockFetchWithTimeout).toHaveBeenCalledTimes(1);

    const installing = usePluginStore.getState().installPlugin(MANIFEST, CONNECTION);
    expect(installedIds()).toEqual(['starter-a']);

    deferreds[0].resolve(jsonResponse({ plugins: [], starters: [] }));
    await loading;
    await tick();
    deferreds[1].resolve(startersSnapshot(serverStarter('server-card', 'remote-plugin')));
    await installing;

    expect(installedIds()).toEqual(['server-card']);
  });

  it('serializes installs so an earlier response cannot drop a later install', async () => {
    const deferreds = mockDeferredFetch();
    const first = usePluginStore.getState().installPlugin(MANIFEST, CONNECTION);
    const second = usePluginStore.getState().installPlugin(SECOND_MANIFEST, CONNECTION);
    await tick();
    expect(mockFetchWithTimeout).toHaveBeenCalledTimes(1);

    deferreds[1]?.resolve(
      startersSnapshot(serverStarter('starter-a', MANIFEST.id), serverStarter('starter-b', SECOND_MANIFEST.id))
    );
    await tick();
    deferreds[0].resolve(startersSnapshot(serverStarter('starter-a', MANIFEST.id)));
    await tick();
    deferreds[1]?.resolve(
      startersSnapshot(serverStarter('starter-a', MANIFEST.id), serverStarter('starter-b', SECOND_MANIFEST.id))
    );
    await Promise.all([first, second]);

    expect(installedIds()).toEqual(['starter-a', 'starter-b']);
  });

  it('does not resurrect uninstalled plugins when responses arrive out of order', async () => {
    const deferreds = mockDeferredFetch();
    const ops = [
      usePluginStore.getState().installPlugin(MANIFEST, CONNECTION),
      usePluginStore.getState().installPlugin(SECOND_MANIFEST, CONNECTION),
      usePluginStore.getState().uninstallPlugin(MANIFEST.id, CONNECTION),
      usePluginStore.getState().uninstallPlugin(SECOND_MANIFEST.id, CONNECTION),
    ];
    await tick();
    expect(mockFetchWithTimeout).toHaveBeenCalledTimes(1);

    deferreds[3]?.resolve(startersSnapshot());
    deferreds[2]?.resolve(startersSnapshot(serverStarter('starter-b', SECOND_MANIFEST.id)));
    await tick();
    deferreds[0].resolve(startersSnapshot(serverStarter('starter-a', MANIFEST.id)));
    await tick();
    deferreds[1]?.resolve(
      startersSnapshot(serverStarter('starter-a', MANIFEST.id), serverStarter('starter-b', SECOND_MANIFEST.id))
    );
    await tick();
    deferreds[2]?.resolve(startersSnapshot(serverStarter('starter-b', SECOND_MANIFEST.id)));
    await tick();
    deferreds[3]?.resolve(startersSnapshot());
    await Promise.all(ops);

    expect(installedIds()).toEqual([]);
  });
});
