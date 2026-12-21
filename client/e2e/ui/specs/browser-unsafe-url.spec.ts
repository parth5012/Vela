/**
 * In-app browser input hardening: a javascript: URL must never be navigated to.
 */
import { test, expect } from '@playwright/test';
import { browserState, goTo, waitForControlHook, resetWorld } from '../e2e';

test.describe('Browser URL hardening', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('javascript: URLs are rejected by the URL bar', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);
    await goTo(page, '/browser');

    await page.getByPlaceholder('Enter URL...').fill('javascript:alert(1)');
    await page.getByText('Go', { exact: true }).click();

    await expect
      .poll(async () => (await browserState(page)).url as string)
      .not.toMatch(/^javascript:/i);
  });
});
