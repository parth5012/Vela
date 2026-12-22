/**
 * Notification settings surface: quiet hours controls and channel toggles
 * render and react.
 */
import { test, expect } from '@playwright/test';
import { goTo, waitForControlHook, resetWorld } from '../e2e';

test.describe('Notification settings', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('renders quiet hours and channel controls, and toggles a channel', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);
    await goTo(page, '/settings/notifications');

    await expect(page.getByText('Quiet Hours', { exact: true })).toBeVisible();
    await expect(page.getByText('Notification Channels', { exact: true })).toBeVisible();

    // Turning quiet hours on reveals the time window controls.
    await page.getByLabel('Toggle quiet hours').click();
    await expect(page.getByText('Start Time')).toBeVisible();
    await expect(page.getByText('End Time')).toBeVisible();

    const channelSwitch = page.getByRole('switch').nth(1);
    await expect(channelSwitch).toBeVisible();
    const before = await channelSwitch.getAttribute('aria-checked');
    await channelSwitch.click();
    await expect(channelSwitch).not.toHaveAttribute('aria-checked', before ?? '');
  });
});
