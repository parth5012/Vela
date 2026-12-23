/**
 * Quiet hours (backlog B24): the window controls persist, and the real
 * delivery gate defers alerts inside the configured window.
 *
 * The gate is exercised through `__VELA_E2E__.evaluateNotification()`, which
 * calls the shipping `evaluateNotificationDelivery()` in `utils/notificationGate.ts`.
 * Actual OS notification delivery stays an ADB-harness item.
 */
import { test, expect } from '@playwright/test';
import {
  evaluateNotification,
  goTo,
  notificationState,
  resetWorld,
  waitForControlHook,
} from '../e2e';

test.describe('Quiet hours', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('window persists across reload and mutes alerts inside it', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);
    await goTo(page, '/settings/notifications');

    // Defaults: disabled, 22:00-07:00.
    await page.getByLabel('Toggle quiet hours').click();
    await expect(page.getByLabel('Start Time: 22:00')).toBeVisible();
    await expect(page.getByLabel('End Time: 07:00')).toBeVisible();

    // Move the window to 23:00-06:00 through the steppers.
    await page.getByLabel('Increase Start Time hour').click();
    await page.getByLabel('Decrease End Time hour').click();
    await expect(page.getByLabel('Start Time: 23:00')).toBeVisible();
    await expect(page.getByLabel('End Time: 06:00')).toBeVisible();

    const windowState = await notificationState(page);
    expect(windowState.quietHours).toEqual({
      enabled: true,
      startHour: 23,
      startMinute: 0,
      endHour: 6,
      endMinute: 0,
    });

    // Inside the window (02:30): the alert is deferred to the window end.
    const inside = await evaluateNotification(page, 'task_completion', '2026-06-15T02:30:00');
    expect(inside.channel).toBe('task_completion');
    expect(inside.shouldDeliver).toBe(true);
    expect(inside.isDeferred).toBe(true);
    expect(inside.reason).toBe('deferred_due_to_quiet_hours');
    expect(inside.deferredDate).not.toBeNull();
    expect(new Date(inside.deferredDate as string).getHours()).toBe(6);

    // Outside the window (12:00): delivered immediately.
    const outside = await evaluateNotification(page, 'task_completion', '2026-06-15T12:00:00');
    expect(outside.isDeferred).toBe(false);
    expect(outside.reason).toBe('immediate_delivery');

    // A deferred notification firing at the end of the window is pre-approved.
    const firing = await evaluateNotification(
      page,
      'task_completion',
      '2026-06-15T06:00:00',
      true,
    );
    expect(firing.reason).toBe('pre_approved_deferred_delivery');

    // Zustand persist (AsyncStorage -> localStorage) keeps the window on reload.
    await page.reload();
    await waitForControlHook(page);
    await goTo(page, '/settings/notifications');
    await expect(page.getByLabel('Start Time: 23:00')).toBeVisible();
    await expect(page.getByLabel('End Time: 06:00')).toBeVisible();
    const restored = await notificationState(page);
    expect(restored.quietHours.enabled).toBe(true);
  });

  test('a zero-duration window never mutes', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);
    await goTo(page, '/settings/notifications');
    await page.getByLabel('Toggle quiet hours').click();

    // 22:00 -> 07:00, nine +1h clicks lands the start on the end (07:00).
    for (let i = 0; i < 9; i++) {
      await page.getByLabel('Increase Start Time hour').click();
    }
    await expect(page.getByLabel('Start Time: 07:00')).toBeVisible();
    await expect(page.getByLabel('End Time: 07:00')).toBeVisible();
    await expect(
      page.getByText('Start and end times are identical (0-duration window: inactive)'),
    ).toBeVisible();

    const gate = await evaluateNotification(page, 'task_completion', '2026-06-15T07:30:00');
    expect(gate.isDeferred).toBe(false);
  });

  test('a disabled channel is dropped even outside quiet hours', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);
    await goTo(page, '/settings/notifications');

    await page.getByLabel('Toggle Task Updates').click();

    const dropped = await evaluateNotification(page, 'task_completion', '2026-06-15T12:00:00');
    expect(dropped.shouldDeliver).toBe(false);
    expect(dropped.reason).toBe('channel_task_completion_disabled');

    // Other channels are unaffected.
    const briefing = await evaluateNotification(page, 'briefing', '2026-06-15T12:00:00');
    expect(briefing.shouldDeliver).toBe(true);
    expect(briefing.isDeferred).toBe(false);
  });
});
