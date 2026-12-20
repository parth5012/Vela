/**
 * Shizuku setup screen: renders its status card and actions without a crash.
 * Native-boundary caveat: actual Shizuku binding is verified in the ADB harness.
 */
import { test, expect } from '@playwright/test';
import { goTo, waitForControlHook, resetWorld } from '../e2e';

test.describe('Shizuku setup screen', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('renders the Shizuku guide with a status and an action', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);
    await goTo(page, '/settings/shizuku');

    await expect(page.getByText(/Shizuku/).first()).toBeVisible();
    await expect(
      page.getByText(/Install Shizuku|Request permission|Recheck/).first(),
    ).toBeVisible();
  });
});
