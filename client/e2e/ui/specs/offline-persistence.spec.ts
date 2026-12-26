/**
 * Offline queue persistence across reload:
 * queue message(s) while every backend request fails, reload while still
 * offline, reconnect, and prove the persisted operations flush cleanly once.
 *
 * Native-boundary caveat: this spec proves the web SQL.js snapshot survives a
 * browser reload. Real process-death persistence and OS network callbacks stay
 * in the ADB harness.
 */
import { test, expect } from '@playwright/test';
import {
  BACKEND_URL,
  COMPOSER,
  backendState,
  chatState,
  configState,
  flushSync,
  offlineState,
  resetWorld,
  scriptBackend,
  syncQueueState,
  transcriptOf,
  waitForControlHook,
  waitForIdle,
} from '../e2e';

const queuedMessage = 'Queued while offline';

async function waitForSeededApp(page: Parameters<typeof waitForControlHook>[0]) {
  await waitForControlHook(page);
  await expect
    .poll(async () => {
      const [cfg, chat] = await Promise.all([configState(page), chatState(page)]);
      return cfg.apiUrl === BACKEND_URL && Boolean(chat.threadId);
    })
    .toBe(true);
}

test.describe('Offline queue persistence', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('queued message survives reload and flushes exactly once on reconnect', async ({
    page,
  }) => {
    const backendOrigin = new URL(BACKEND_URL).origin;
    const isBackend = (url: URL) => url.origin === backendOrigin;
    const abortBackend = (route: any) => route.abort('connectionrefused');

    await page.route(isBackend, abortBackend);
    await page.goto(
      `/?e2e_seed=chat&e2e_api_url=${encodeURIComponent(BACKEND_URL)}`,
    );
    await waitForSeededApp(page);

    await page.getByPlaceholder(COMPOSER).fill(queuedMessage);
    await page.getByLabel('Send message').first().click();
    await waitForIdle(page);

    // The failed send is queued locally with one pending operation.
    await expect
      .poll(async () => (await syncQueueState(page)).pendingOperations.length)
      .toBe(1);
    const queuedBeforeReload = await syncQueueState(page);
    expect(queuedBeforeReload.pendingOperations[0].content).toBe(queuedMessage);

    // Reload while the backend is still blocked; the queue must survive.
    await page.reload();
    await waitForSeededApp(page);
    await waitForIdle(page);

    const afterReload = await syncQueueState(page);
    expect(afterReload.pendingOperations).toHaveLength(1);
    expect(afterReload.pendingOperations[0].content).toBe(queuedMessage);
    expect(afterReload.pendingOperations[0].id).toBe(
      queuedBeforeReload.pendingOperations[0].id,
    );
    expect(transcriptOf(await chatState(page))).toContain(
      `user:${queuedMessage}`,
    );

    await expect
      .poll(async () => (await offlineState(page)).isBackendReachable)
      .toBe(false);

    // Count every real sync push request that reaches the backend from now on.
    const pushRequests: Array<{ operations: Array<{ id?: string; payload?: { content?: string } }> }> = [];
    page.on('request', (req) => {
      if (req.method() !== 'POST' || !req.url().endsWith('/api/sync/push')) return;
      try {
        pushRequests.push(req.postDataJSON());
      } catch {
        pushRequests.push({ operations: [] });
      }
    });

    await page.unroute(isBackend, abortBackend);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));

    // The 2s debounced health probe reconnects and flushes the queue.
    await expect
      .poll(async () => (await syncQueueState(page)).pendingOperations.length, {
        timeout: 30_000,
      })
      .toBe(0);
    await expect
      .poll(async () => (await offlineState(page)).pendingQueueCount)
      .toBe(0);
    await expect
      .poll(async () => (await offlineState(page)).syncState)
      .toBe('online');

    // Exactly one push with the single queued operation reached the backend.
    expect(pushRequests).toHaveLength(1);
    expect(pushRequests[0].operations).toHaveLength(1);
    expect(pushRequests[0].operations[0].payload?.content).toBe(queuedMessage);

    // Transcript still contains the user message after sync.
    expect(transcriptOf(await chatState(page))).toContain(
      `user:${queuedMessage}`,
    );

    // Re-running sync after flush must be a no-op (zero duplicate pushes).
    await flushSync(page);
    expect(pushRequests).toHaveLength(1);
  });

  test('multiple offline messages survive reload, flush in one batch, and leave chat usable online', async ({
    page,
    request,
  }) => {
    const backendOrigin = new URL(BACKEND_URL).origin;
    const isBackend = (url: URL) => url.origin === backendOrigin;
    const abortBackend = (route: any) => route.abort('connectionrefused');

    await scriptBackend(request, [['Back ', 'online.']]);
    await page.route(isBackend, abortBackend);
    await page.goto(
      `/?e2e_seed=chat&e2e_api_url=${encodeURIComponent(BACKEND_URL)}`,
    );
    await waitForSeededApp(page);

    const composer = page.getByPlaceholder(COMPOSER);
    const send = page.getByLabel('Send message').first();

    await composer.fill('Offline message 1');
    await send.click();
    await waitForIdle(page);

    await composer.fill('Offline message 2');
    await send.click();
    await waitForIdle(page);

    await expect
      .poll(async () => (await syncQueueState(page)).pendingOperations.length)
      .toBe(2);

    await page.reload();
    await waitForSeededApp(page);
    await waitForIdle(page);

    const afterReload = await syncQueueState(page);
    expect(afterReload.pendingOperations.map((op) => op.content)).toEqual([
      'Offline message 1',
      'Offline message 2',
    ]);

    await expect
      .poll(async () => (await offlineState(page)).isBackendReachable)
      .toBe(false);

    const pushRequests: Array<{ operations: Array<{ id?: string; payload?: { content?: string } }> }> = [];
    page.on('request', (req) => {
      if (req.method() !== 'POST' || !req.url().endsWith('/api/sync/push')) return;
      try {
        pushRequests.push(req.postDataJSON());
      } catch {
        pushRequests.push({ operations: [] });
      }
    });

    await page.unroute(isBackend, abortBackend);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));

    await expect
      .poll(async () => (await syncQueueState(page)).pendingOperations.length, {
        timeout: 30_000,
      })
      .toBe(0);
    await expect
      .poll(async () => (await offlineState(page)).syncState)
      .toBe('online');

    expect(pushRequests).toHaveLength(1);
    expect(pushRequests[0].operations.map((op) => op.payload?.content)).toEqual([
      'Offline message 1',
      'Offline message 2',
    ]);

    // Repeat flush must not re-push already-acknowledged messages.
    await flushSync(page);
    expect(pushRequests).toHaveLength(1);

    // Live chat continues working after offline queue recovery.
    await composer.fill('Online follow-up');
    await send.click();
    const idle = await waitForIdle(page);
    const lines = transcriptOf(idle);
    expect(lines).toContain('user:Offline message 1');
    expect(lines).toContain('user:Offline message 2');
    expect(lines.slice(-2)).toEqual([
      'user:Online follow-up',
      'assistant:Back online.',
    ]);
    expect((await backendState(request)).remaining_turns).toBe(0);
  });
});
