/**
 * Navigation fallbacks: an unknown route and a push deep link to a missing
 * thread must never leave the user on a blank screen.
 */
import { test, expect } from '@playwright/test';
import {
  goTo,
  simulatePushNotification,
  waitForControlHook,
  resetWorld,
} from '../e2e';

test.describe('Navigation fallbacks', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('unknown route renders the unmatched-route page', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    await goTo(page, '/definitely-not-a-route');
    await expect(page.getByText('Unmatched Route')).toBeVisible();
    await expect(page.getByText('Page could not be found.')).toBeVisible();
  });

  test('push deep link to a missing thread falls back without a blank screen', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    await simulatePushNotification(page, {
      threadId: '00000000-0000-4000-8000-00000000dead',
      type: 'chat',
    });

    await expect(page.locator('body')).not.toBeEmpty();
    await expect(page.getByText('VELA').first()).toBeVisible();
  });
});
