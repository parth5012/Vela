/**
 * Native-boundary caveat: This spec asserts web/mock plumbing and UI state for
 * Device Agent permissions and safety-tier controls. Real Android Accessibility,
 * Shizuku, and JNI actions require an Android device and are verified via ADB harness.
 */
import { test, expect } from '@playwright/test';
import {
  appUrl,
  configState,
  goTo,
  resetWorld,
  waitForControlHook,
} from '../e2e';

test.describe('Device Agent Permissions & Safety Tiers', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('renders device agent permissions screen and action risk categories', async ({ page }) => {
    await page.goto(appUrl('chat'));
    await waitForControlHook(page);

    await goTo(page, '/settings/device-agent');

    await expect(page.getByText('Device Agent Permissions').first()).toBeVisible();
    await expect(page.getByText('Low Risk Actions').first()).toBeVisible();
    await expect(page.getByText('Medium Risk Actions').first()).toBeVisible();
    await expect(page.getByText('High Risk Actions').first()).toBeVisible();

    // Verify key action rows are rendered
    await expect(page.getByText('Read Screen Content').first()).toBeVisible();
    await expect(page.getByText('Send Communications').first()).toBeVisible();
    await expect(page.getByText('Root & Shizuku Operations').first()).toBeVisible();
  });

  test('toggles action permission tier and updates config store', async ({ page }) => {
    await page.goto(appUrl('chat'));
    await waitForControlHook(page);

    await goTo(page, '/settings/device-agent');

    // Scope to the Read Screen Content card (default: auto) so we click a specific pill.
    await expect(page.getByText('Read Screen Content', { exact: true })).toBeVisible();
    const card = page.getByText('Read Screen Content', { exact: true }).locator('xpath=..');
    await card.getByText('Ask', { exact: true }).click();

    await expect
      .poll(async () => (await configState(page)).deviceAgentPermissions?.screen_read ?? null)
      .toBe('confirm');
  });
});
