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

    const urlInput = page.getByPlaceholder('Enter URL...');
    await urlInput.fill('javascript:alert(1)');
    await page.getByLabel('Go', { exact: true }).click();

    // Go must have been processed: input is normalized, never kept as a javascript: scheme.
    await expect(urlInput).toHaveValue('https://javascript:alert(1)');
    const state = await browserState(page);
    expect(state.url).toBe('https://javascript:alert(1)');
    expect(state.url).not.toMatch(/^javascript:/i);
  });
});
