/**
 * Thread lifecycle: deleting the active thread from the drawer asks for
 * confirmation. Cancelling keeps the thread (locally and on the server);
 * confirming removes it and the chat falls back to the empty state.
 */
import { test, expect } from '@playwright/test';
import {
  SEEDED_THREAD_ID,
  backendState,
  resetWorld,
  seedThreads,
  threadsState,
  waitForControlHook,
} from '../e2e';

// The swarm assigns non-default ports per worktree, so derive the API origin
// from the same env the Playwright webServer uses (defaults match CI).
const BACKEND_URL =
  process.env.E2E_BACKEND_URL || `http://127.0.0.1:${process.env.E2E_BACKEND_PORT || 8123}`;
const SEED_URL = `/?e2e_seed=chat&e2e_api_url=${encodeURIComponent(BACKEND_URL)}`;

test.describe('Thread lifecycle', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('deleting the active thread requires confirmation', async ({ page, request }) => {
    await page.goto(SEED_URL);
    await waitForControlHook(page);

    // Reuse the backend-seeded thread id so the DELETE hits a real server row.
    await seedThreads(
      page,
      [
        {
          id: SEEDED_THREAD_ID,
          title: 'Lifecycle Thread',
          messages: [{ role: 'user', content: 'Delete me' }],
        },
      ],
      true,
    );
    expect((await threadsState(page)).activeThreadId).toBe(SEEDED_THREAD_ID);

    await page.getByLabel('Show navigation menu').first().click();
    const row = page.getByLabel(/Chat thread: Lifecycle Thread/).first();
    await expect(row).toBeVisible();

    await row.click({ delay: 600 });
    await expect(page.getByLabel('Delete Thread').first()).toBeVisible();

    // Cancel once: the confirm dialog is dismissed and nothing is deleted.
    page.once('dialog', (dialog) => dialog.dismiss());
    await page.getByLabel('Delete Thread').first().click();
    expect((await threadsState(page)).threads.map((thread: any) => thread.id)).toEqual([
      SEEDED_THREAD_ID,
    ]);
    expect(
      (await backendState(request)).threads.some((thread) => thread.id === SEEDED_THREAD_ID),
    ).toBe(true);

    // Confirm: the same action now deletes the thread locally and on the server.
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByLabel('Delete Thread').first().click();

    await expect.poll(async () => (await threadsState(page)).threads.length).toBe(0);
    await expect.poll(async () => (await threadsState(page)).activeThreadId).toBeNull();
    await expect
      .poll(async () =>
        (await backendState(request)).threads.some((thread) => thread.id === SEEDED_THREAD_ID),
      )
      .toBe(false);

    // Closing the drawer lands on the empty chat state.
    await page.getByText('💬 Chat').first().click();
    await expect(page.getByTestId('empty-state-root')).toBeVisible();
  });
});
