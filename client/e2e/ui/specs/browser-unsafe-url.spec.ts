/**
 * In-app browser input hardening: a javascript: URL must never be navigated to.
 */
import { test, expect } from '@playwright/test';
import { appUrl, browserState, goTo, resetWorld, waitForControlHook } from '../e2e';

test.describe('Browser URL hardening', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('javascript: URLs are rejected by the URL bar', async ({ page }) => {
    await page.goto(appUrl('chat'));
    await waitForControlHook(page);
    await goTo(page, '/browser');

    const urlInput = page.getByPlaceholder('Enter URL...');
    await urlInput.fill('javascript:alert(1)');
    await page.getByLabel('Go', { exact: true }).click();

    // Go must have been processed: javascript: scheme must never be navigated/executed.
    await expect.poll(async () => (await browserState(page)).url).not.toMatch(/^javascript:/i);
    const state = await browserState(page);
    expect(state.url).not.toBe('javascript:alert(1)');
    await expect(urlInput).not.toHaveValue('javascript:alert(1)');
  });
});
