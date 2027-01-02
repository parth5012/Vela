/**
 * Notification settings surface: quiet hours controls and channel toggles
 * render and react.
 */
import { test, expect } from '@playwright/test';
import { appUrl, goTo, notificationState, resetWorld, waitForControlHook } from '../e2e';

test.describe('Notification settings', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('renders quiet hours and channel controls, and toggles a channel', async ({ page }) => {
    await page.goto(appUrl('chat'));
    await waitForControlHook(page);
    await goTo(page, '/settings/notifications');

    await expect(page.getByText('Quiet Hours', { exact: true })).toBeVisible();
    await expect(page.getByText('Notification Channels', { exact: true })).toBeVisible();

    // Turning quiet hours on reveals the time window controls.
    await page.getByLabel('Toggle quiet hours').click();
    await expect(page.getByText('Start Time')).toBeVisible();
    await expect(page.getByText('End Time')).toBeVisible();
    await expect
      .poll(async () => (await notificationState(page)).quietHours.enabled)
      .toBe(true);

    // Target a named channel switch (stable label) instead of positional nth().
    const channelSwitch = page.getByLabel('Toggle Task Updates');
    await expect(channelSwitch).toBeVisible();
    const beforeState = await notificationState(page);
    const beforeEnabled = beforeState.channels.task_completion;
    expect(typeof beforeEnabled).toBe('boolean');

    await channelSwitch.click();

    await expect
      .poll(async () => (await notificationState(page)).channels.task_completion)
      .toBe(!beforeEnabled);
    if (beforeEnabled) {
      await expect(channelSwitch).not.toBeChecked();
    } else {
      await expect(channelSwitch).toBeChecked();
    }
  });
});
