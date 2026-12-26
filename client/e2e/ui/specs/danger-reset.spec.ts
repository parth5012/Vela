/**
 * Danger-zone reset: cancelling each confirmation step keeps all data.
 */
import { test, expect } from '@playwright/test';
import { configState, goTo, waitForControlHook, resetWorld } from '../e2e';

test.describe('Danger zone reset', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('cancel at both steps keeps the configuration', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);
    const before = await configState(page);

    await goTo(page, '/settings/about');
    await page.getByText('Reset Server Connection', { exact: true }).click();
    await expect(page.getByText('Are you sure?')).toBeVisible();
    await page.getByLabel('Cancel reset').click();
    await expect(page.getByText('Are you sure?')).not.toBeVisible();

    await page.getByText('Reset Server Connection', { exact: true }).click();
    await page.getByLabel('Continue to final confirmation').click();
    await expect(page.getByLabel('Confirm reset server connection')).toBeVisible();
    await page.getByLabel('Cancel final reset').click();

    const after = await configState(page);
    expect(after.apiUrl).toBe(before.apiUrl);
    expect(after.isConfigured).toBe(before.isConfigured);
  });
});
