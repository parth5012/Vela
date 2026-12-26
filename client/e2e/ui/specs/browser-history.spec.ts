/**
 * Browser history: URL-bar navigation updates the browser state, and the
 * back control's enabled state stays consistent with it.
 *
 * Native-boundary caveat: real WebView history is verified in the ADB harness.
 */
import { test, expect } from '@playwright/test';
import { browserState, goTo, waitForControlHook, resetWorld } from '../e2e';

test.describe('Browser history', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('URL bar navigation updates state and back availability', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);
    await goTo(page, '/browser');

    const urlInput = page.getByPlaceholder('Enter URL...');
    await urlInput.fill('https://example.com');
    await page.getByText('Go', { exact: true }).click();
    await expect.poll(async () => (await browserState(page)).url).toContain('example.com');

    await urlInput.fill('https://example.org');
    await page.getByText('Go', { exact: true }).click();
    await expect.poll(async () => (await browserState(page)).url).toContain('example.org');

    const state = await browserState(page);
    const back = page.getByLabel('Back', { exact: true });
    if (state.canGoBack) {
      await back.click();
      await expect.poll(async () => (await browserState(page)).url).toContain('example.com');
    } else {
      // Web iframe keeps no history; the control must reflect that.
      await expect(back).toBeDisabled();
    }
  });
});
