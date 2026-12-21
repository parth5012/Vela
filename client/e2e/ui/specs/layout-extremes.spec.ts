/**
 * Layout extremes: a 360x640 viewport with the largest font scale must keep
 * the composer and primary controls on screen and unclipped.
 */
import { test, expect } from '@playwright/test';
import {
  COMPOSER,
  seedSettings,
  waitForControlHook,
  resetWorld,
} from '../e2e';

test.use({ viewport: { width: 360, height: 640 } });

test.describe('Layout extremes', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('composer stays fully visible on a small screen with the largest font', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);
    await seedSettings(page, { fontSize: 'large' });

    const composer = page.getByPlaceholder(COMPOSER);
    await expect(composer).toBeVisible();
    const box = await composer.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.y + box!.height).toBeLessThanOrEqual(640);
    expect(box!.x + box!.width).toBeLessThanOrEqual(360);
    await expect(page.getByLabel('Send message').first()).toBeVisible();
  });

  test('settings hub rows stay reachable on a small screen', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);
    await seedSettings(page, { fontSize: 'large' });
    await page.evaluate(() => window.__VELA_E2E__?.goTo('/settings'));

    await expect(page.getByText('Server & API Key')).toBeVisible();
    await expect(page.getByText('Theme', { exact: true })).toBeVisible();
  });
});
