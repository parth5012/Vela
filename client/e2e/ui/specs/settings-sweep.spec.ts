/**
 * Settings screen sweep: every settings sub-screen renders its heading
 * without a crash.
 */
import { test, expect } from '@playwright/test';
import { goTo, waitForControlHook, resetWorld } from '../e2e';

const SCREENS: Array<[string, RegExp]> = [
  ['/settings/permissions', /Permissions/],
  ['/settings/multimodal', /Multimodal Chat/],
  ['/settings/extract', /JSON Extraction/],
  ['/settings/cloud-providers', /Cloud Providers/],
  ['/settings/checkin', /Daily Check-in/],
  ['/settings/about', /About/],
];

test.describe('Settings screens sweep', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('every settings sub-screen renders', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    for (const [route, heading] of SCREENS) {
      await goTo(page, route);
      await expect(page.getByText(heading).first()).toBeVisible({ timeout: 30_000 });
    }
  });
});
