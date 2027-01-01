/**
 * Shizuku setup screen: renders its status card and actions without a crash.
 * Native-boundary caveat: actual Shizuku binding is verified in the ADB harness.
 */
import { test, expect } from '@playwright/test';
import { appUrl, goTo, resetWorld, waitForControlHook } from '../e2e';

test.describe('Shizuku setup screen', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('renders the Shizuku guide with a status and an action', async ({ page }) => {
    await page.goto(appUrl('chat'));
    await waitForControlHook(page);
    await goTo(page, '/settings/shizuku');

    await expect(page.getByText('Shizuku Setup').first()).toBeVisible();
    await expect(page.getByText('Status unavailable').first()).toBeVisible();
    // Web E2E has no native Shizuku module; unknown state exposes Recheck status.
    await expect(page.getByText('Recheck status').first()).toBeVisible();
  });
});
