/**
 * Device-agent permission tiers: changing a capability tier must update the
 * config store (deterministic: scoped to a specific action card + value check).
 */
import { test, expect } from '@playwright/test';
import { appUrl, configState, goTo, waitForControlHook, resetWorld } from '../e2e';

test.describe('Device agent permissions', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('changing a capability tier updates the stored permissions', async ({ page }) => {
    await page.goto(appUrl('chat'));
    await waitForControlHook(page);
    await goTo(page, '/settings/device-agent');

    await expect(page.getByText('Read Screen Content', { exact: true })).toBeVisible();

    const before = (await configState(page)).deviceAgentPermissions;
    expect(before?.screen_read).toBe('auto');

    const card = page.getByText('Read Screen Content', { exact: true }).locator('xpath=..');
    await card.getByText('Blocked', { exact: true }).click();

    await expect
      .poll(async () => (await configState(page)).deviceAgentPermissions?.screen_read ?? null)
      .toBe('deny');
  });
});
