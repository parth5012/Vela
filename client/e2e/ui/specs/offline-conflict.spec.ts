/**
 * Offline queue conflict resolution (#600).
 *
 * Real flow: the device goes offline, a message is queued in SQLite
 * (`operation_log` + pending `messages` row), a newer revision of that same
 * message id lands on the server, the device reconnects and flushes, and the
 * sync pull detects the conflict. Each test resolves the modal through the UI
 * and proves the chosen version persists without duplicates or loss.
 *
 * Native-boundary caveat: OS network transitions and process-death persistence
 * stay with the ADB harness; here connectivity is seeded through the E2E hook.
 */
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import {
  BACKEND_API_KEY,
  BACKEND_URL,
  COMPOSER,
  chatState,
  flushSync,
  resetWorld,
  seedOffline,
  seedSettings,
  syncQueueState,
  waitForControlHook,
  waitForIdle,
} from '../e2e';

const UNREACHABLE_URL = 'http://127.0.0.1:9';
const CHAT_URL = `/?e2e_seed=chat&e2e_api_url=${encodeURIComponent(BACKEND_URL)}`;

interface PendingOperation {
  id: string;
  conversation_id: string;
  content: string;
  created_at: number;
}

async function openChat(page: Page): Promise<void> {
  await page.goto(CHAT_URL);
  await waitForControlHook(page);
  await expect(page.getByPlaceholder(COMPOSER)).toBeVisible();
  await expect.poll(async () => (await chatState(page)).threadId).toBeTruthy();
}

/**
 * Take the app offline (unreachable API URL), send one message so it is
 * queued locally, then restore the real backend URL without flushing yet.
 */
async function queueOfflineEdit(page: Page, localContent: string): Promise<PendingOperation> {
  await seedSettings(page, { apiUrl: UNREACHABLE_URL, apiKey: BACKEND_API_KEY });
  await seedOffline(page, { isOnline: false, isBackendReachable: false });

  await page.getByPlaceholder(COMPOSER).fill(localContent);
  await page.getByLabel('Send message').first().click();

  await expect
    .poll(async () => (await syncQueueState(page)).pendingOperations.length, { timeout: 90_000 })
    .toBe(1);
  const queued = (await syncQueueState(page)).pendingOperations[0];
  expect(queued.content).toBe(localContent);

  await waitForIdle(page);
  await seedSettings(page, { apiUrl: BACKEND_URL, apiKey: BACKEND_API_KEY });
  return queued;
}

/** Publish a newer server revision that reuses the queued message id. */
async function pushServerRevision(
  request: APIRequestContext,
  operation: PendingOperation,
  serverContent: string,
): Promise<void> {
  const response = await request.post(`${BACKEND_URL}/api/sync/push`, {
    headers: {
      Authorization: `Bearer ${BACKEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    data: {
      operations: [
        {
          id: operation.id,
          type: 'message',
          conversation_id: operation.conversation_id,
          payload: {
            role: 'user',
            content: serverContent,
            provider: 'remote',
            created_at: operation.created_at + 1_000,
          },
        },
      ],
    },
  });
  expect(response.ok()).toBe(true);
  const body = await response.json();
  expect(body.accepted).toContain(operation.id);
}

/** Reconnect and flush; the pull must surface the conflict modal. */
async function reconnectAndOpenConflict(
  page: Page,
  localContent: string,
  serverContent: string,
): Promise<PendingOperation> {
  const operation = await queueOfflineEdit(page, localContent);
  await pushServerRevision(page.request, operation, serverContent);

  await seedOffline(page, { isOnline: true, isBackendReachable: true });
  await flushSync(page);

  const modal = page.getByTestId('sync-conflict-modal');
  await expect(modal).toBeVisible();
  await expect(modal.getByText('⚠️ Sync Conflict Resolution')).toBeVisible();
  await expect(modal.getByText('Conflict 1 of 1')).toBeVisible();
  await expect(modal.getByText(localContent)).toBeVisible();
  await expect(modal.getByText(serverContent)).toBeVisible();
  return operation;
}

test.describe('Offline queue conflict modal', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('keep server resolution persists the server revision without duplicates', async ({ page }) => {
    const localContent = 'Offline draft kept on device';
    const serverContent = 'Newer server revision of the same message';

    await openChat(page);
    const operation = await reconnectAndOpenConflict(page, localContent, serverContent);

    await page.getByTestId(`conflict-keep-server-${operation.id}`).click();
    await expect(page.getByTestId('sync-conflict-modal')).not.toBeVisible();

    await expect
      .poll(async () => (await syncQueueState(page)).pendingOperations.length)
      .toBe(0);
    const resolved = await syncQueueState(page);
    const userMessages = resolved.messages.filter((message) => message.role === 'user');
    expect(userMessages).toHaveLength(1);
    expect(userMessages[0]).toMatchObject({
      id: operation.id,
      content: serverContent,
      pending: false,
      server_id: operation.id,
    });
    expect(resolved.messages.filter((message) => message.content === localContent)).toHaveLength(0);

    // A second flush must not recreate the conflict or duplicate the message.
    await flushSync(page);
    const after = await syncQueueState(page);
    expect(after.pendingOperations).toHaveLength(0);
    expect(after.messages.filter((message) => message.role === 'user')).toHaveLength(1);
    expect(after.messages.filter((message) => message.id === operation.id)).toHaveLength(1);
    expect(after.messages.find((message) => message.id === operation.id)?.content).toBe(serverContent);

    const chat = await chatState(page);
    const chatUserMessages = chat.messages.filter((message) => message.role === 'user');
    expect(chatUserMessages).toEqual([{ role: 'user', content: serverContent }]);
  });

  test('keep both resolution retains both versions and pushes the local copy', async ({ page }) => {
    const localContent = 'Offline version to preserve';
    const serverContent = 'Server version to preserve';
    const duplicateContent = `${localContent} *`;

    await openChat(page);
    const operation = await reconnectAndOpenConflict(page, localContent, serverContent);

    await page.getByTestId(`conflict-keep-both-${operation.id}`).click();
    await expect(page.getByTestId('sync-conflict-modal')).not.toBeVisible();

    await expect
      .poll(async () => (await syncQueueState(page)).pendingOperations.length)
      .toBe(1);
    const resolved = await syncQueueState(page);
    const resolvedUsers = resolved.messages.filter((message) => message.role === 'user');
    expect(resolvedUsers).toHaveLength(2);
    expect(
      resolvedUsers.some(
        (message) =>
          message.id === operation.id && message.content === serverContent && !message.pending,
      ),
    ).toBe(true);
    const duplicate = resolvedUsers.find((message) => message.content === duplicateContent);
    expect(duplicate).toBeTruthy();
    expect(duplicate?.pending).toBe(true);
    expect(resolved.pendingOperations.map((op) => op.id)).toEqual([duplicate?.id]);

    const pushResponse = page.waitForResponse(
      (response) => response.url().endsWith('/api/sync/push') && response.request().method() === 'POST',
    );
    await flushSync(page);
    const pushed = await pushResponse;
    expect(pushed.ok()).toBe(true);
    expect((await pushed.json()).accepted).toContain(duplicate?.id);

    const after = await syncQueueState(page);
    expect(after.pendingOperations).toHaveLength(0);
    const afterUsers = after.messages.filter((message) => message.role === 'user');
    expect(afterUsers).toHaveLength(2);
    expect(afterUsers.map((message) => message.content).sort()).toEqual(
      [serverContent, duplicateContent].sort(),
    );
    expect(afterUsers.every((message) => !message.pending)).toBe(true);
  });

  test('keep local resolution retains the draft and pushes it on the next flush', async ({ page }) => {
    const localContent = 'Draft the user chose to keep';
    const serverContent = 'Server revision that should lose';

    await openChat(page);
    const operation = await reconnectAndOpenConflict(page, localContent, serverContent);

    await page.getByTestId(`conflict-keep-local-${operation.id}`).click();
    await expect(page.getByTestId('sync-conflict-modal')).not.toBeVisible();

    const resolved = await syncQueueState(page);
    const resolvedUsers = resolved.messages.filter((message) => message.role === 'user');
    expect(resolvedUsers).toHaveLength(1);
    expect(resolvedUsers[0]).toMatchObject({
      id: operation.id,
      content: localContent,
      pending: true,
    });
    expect(resolved.pendingOperations.map((op) => op.id)).toEqual([operation.id]);

    const pushResponse = page.waitForResponse(
      (response) => response.url().endsWith('/api/sync/push') && response.request().method() === 'POST',
    );
    await flushSync(page);
    const pushed = await pushResponse;
    expect(pushed.ok()).toBe(true);
    expect((await pushed.json()).accepted).toContain(operation.id);

    const after = await syncQueueState(page);
    expect(after.pendingOperations).toHaveLength(0);
    const afterUsers = after.messages.filter((message) => message.role === 'user');
    expect(afterUsers).toHaveLength(1);
    expect(afterUsers[0]).toMatchObject({
      id: operation.id,
      content: localContent,
      pending: false,
      server_id: operation.id,
    });

    // A third flush must not duplicate the message.
    await flushSync(page);
    expect(
      (await syncQueueState(page)).messages.filter((message) => message.role === 'user'),
    ).toHaveLength(1);
  });
});
