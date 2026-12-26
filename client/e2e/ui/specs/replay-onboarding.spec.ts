/**
 * Replaying onboarding: the wizard reopens but the saved configuration
 * survives the replay.
 */
import { test, expect } from '@playwright/test';
import { configState, goTo, waitForControlHook, resetWorld } from '../e2e';

test.describe('Replay onboarding', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('replaying the wizard keeps the saved configuration', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    const before = await configState(page);
    expect(before.isConfigured).toBe(true);

    await goTo(page, '/setup?replay=true');
    await expect(page.getByText('Welcome to Vela').first()).toBeVisible();
    await expect(page.getByText('Step 1 of 5').first()).toBeVisible();

    const after = await configState(page);
    expect(after.isConfigured).toBe(true);
    expect(after.apiUrl).toBe(before.apiUrl);
  });
});
