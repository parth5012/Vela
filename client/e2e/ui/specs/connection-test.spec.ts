/**
 * Connection settings: an unreachable server shows an inline error and does
 * not silently succeed.
 */
import { test, expect } from '@playwright/test';
import { goTo, waitForControlHook, resetWorld } from '../e2e';

test.describe('Connection test', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('an unreachable server shows an inline error', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);
    await goTo(page, '/settings/connection');

    const urlField = page.getByRole('textbox').first();
    await urlField.fill('http://127.0.0.1:1');
    await page.getByText('Save & Test Connection', { exact: true }).click();

    await expect(page.getByText(/Failed to fetch|Connection failed|Failed to connect/).first()).toBeVisible({
      timeout: 60_000,
    });
  });
});
