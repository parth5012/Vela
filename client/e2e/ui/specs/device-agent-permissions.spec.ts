/**
 * Device-agent permission tiers: changing a capability from Blocked to
 * another tier must persist in the config store.
 */
import { test, expect } from '@playwright/test';
import { configState, goTo, waitForControlHook, resetWorld } from '../e2e';

test.describe('Device agent permissions', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('changing a capability tier updates the stored permissions', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);
    await goTo(page, '/settings/device-agent');

    await expect(page.getByText('Auto').first()).toBeVisible();
    await expect(page.getByText('Blocked').first()).toBeVisible();

    const before = JSON.stringify((await configState(page)).deviceAgentPermissions);

    const blocked = page.getByText('Blocked', { exact: true }).first();
    await blocked.click();

    await expect
      .poll(async () => JSON.stringify((await configState(page)).deviceAgentPermissions))
      .not.toBe(before);
  });
});
