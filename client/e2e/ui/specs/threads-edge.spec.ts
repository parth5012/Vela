/**
 * Thread management edge cases: rename and pin through the thread options
 * modal persist in the chat store.
 */
import { test, expect } from '@playwright/test';
import { seedThreads, threadsState, waitForControlHook, resetWorld } from '../e2e';

test.describe('Thread options', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('renaming and pinning a thread persists', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);
    await seedThreads(page, [{ id: 'thread-edge-1', title: 'Alpha', is_pinned: false }], true);
    await page.getByLabel('Show navigation menu').first().click();

    const row = page.getByText('Alpha').first();
    await expect(row).toBeVisible();

    // Rename via long-press options.
    await row.click({ delay: 600 });
    await expect(page.getByLabel('Rename Thread').first()).toBeVisible();
    await page.getByLabel('Rename Thread').first().click();
    const nameField = page.getByRole('textbox').first();
    await nameField.fill('Renamed QA');
    await page.getByText('Save', { exact: true }).first().click();
    await expect(page.getByText('Renamed QA').first()).toBeVisible();

    // Pin via long-press options.
    await page.getByText('Renamed QA').first().click({ delay: 600 });
    await page.getByLabel('Pin Thread').first().click();

    await expect
      .poll(async () => (await threadsState(page)).threads[0].is_pinned)
      .toBe(true);
  });
});
