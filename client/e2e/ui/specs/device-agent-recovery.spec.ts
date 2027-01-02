/**
 * Device Agent web-unavailable / deny / revoke-recovery states (gap coverage).
 *
 * Covers missing deterministic states not exercised by existing specs:
 * - web-unavailable: overlay native shortcut unavailable guidance; accessibility
 *   settings launch returns a real web-unavailable error notice.
 * - recovery: dismiss/reopen resets modal after unavailable launch; re-open action
 *   keeps UI responsive.
 * - deny/revoke recovery: permission tier can be denied (Blocked) then recovered
 *   (Auto) and the recovered state persists across reload.
 *
 * Native-boundary caveat: real Android Accessibility/Shizuku intents require an
 * Android device. This spec asserts web-observable state and recovery behavior
 * via the existing e2e control hook + real UI flows. No sleeps, no external net.
 */
import { test, expect } from '@playwright/test';
import { configState, goTo, resetWorld, waitForControlHook } from '../e2e';

test.describe('Device Agent web unavailable / deny / revoke recovery', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('shows web-unavailable guidance and recovers from accessibility launch error', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);
    await goTo(page, '/settings/device-agent');

    // Web unavailable: native overlay shortcut is not available in web build.
    await expect(
      page.getByText(/Manual setup required \(native shortcut unavailable in this build\)/),
    ).toBeVisible();
    await expect(page.getByText('Manage Overlay Permission →')).toHaveCount(0);

    // Accessibility setup: opening Android settings is unavailable on web and
    // surfaces a real launch-error notice (not a silent failure).
    await page.getByLabel('Launch Accessibility Service setup flow').click();
    await expect(page.getByText('Step 1 of 3 • Device Agent Permission Flow')).toBeVisible();
    await page.getByLabel('Open Android Accessibility Settings').click();

    await expect(page.getByText('Step 2 of 3 • Device Agent Permission Flow')).toBeVisible();
    await expect(page.getByText('⚠️ Settings Launch Notice:')).toBeVisible();
    await expect(
      page.getByText(/accessibility settings are only supported on Android/i),
    ).toBeVisible();
    await expect(
      page.getByText(/Please navigate to Settings manually using the steps below\./),
    ).toBeVisible();

    // Recovery action: re-open is available and keeps the modal in a usable state.
    await page.getByLabel('Re-open Android Settings').click();
    await expect(page.getByText('Step 2 of 3 • Device Agent Permission Flow')).toBeVisible();
    await expect(page.getByLabel('Check permission status again')).toBeVisible();

    // Recovery action: dismiss resets flow; reopening returns to clean step 1.
    await page.getByLabel('Cancel accessibility setup').click();
    await expect(page.getByText('Step 2 of 3 • Device Agent Permission Flow')).toBeHidden();

    await page.getByLabel('Launch Accessibility Service setup flow').click();
    await expect(page.getByText('Step 1 of 3 • Device Agent Permission Flow')).toBeVisible();
    await expect(page.getByText('⚠️ Settings Launch Notice:')).toHaveCount(0);
    await page.getByLabel('Cancel accessibility setup').click();
  });

  test('deny then revoke/recover permission tier persists after reload', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);
    await goTo(page, '/settings/device-agent');

    const readScreenCard = page.getByText('Read Screen Content', { exact: true }).locator('xpath=..');

    // Deny (Blocked) a previously allowed action.
    await readScreenCard.getByText('Blocked', { exact: true }).click();
    await expect
      .poll(async () => (await configState(page)).deviceAgentPermissions.screen_read)
      .toBe('deny');

    // Revoke deny / recover to Auto.
    await readScreenCard.getByText('Auto', { exact: true }).click();
    await expect
      .poll(async () => (await configState(page)).deviceAgentPermissions.screen_read)
      .toBe('auto');

    // Recovered state survives reload (not just in-memory).
    await page.reload();
    await waitForControlHook(page);
    await expect
      .poll(async () => (await configState(page)).deviceAgentPermissions.screen_read)
      .toBe('auto');

    // Deny a medium-risk action and recover to Ask, proving both directions.
    await goTo(page, '/settings/device-agent');
    const sendCommsCard = page.getByText('Send Communications', { exact: true }).locator('xpath=..');
    await sendCommsCard.getByText('Blocked', { exact: true }).click();
    await expect
      .poll(async () => (await configState(page)).deviceAgentPermissions.send_communication)
      .toBe('deny');

    await sendCommsCard.getByText('Ask', { exact: true }).click();
    await expect
      .poll(async () => (await configState(page)).deviceAgentPermissions.send_communication)
      .toBe('confirm');
  });
});
