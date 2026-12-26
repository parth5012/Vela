/**
 * In-app browser: quick links and history state.
 *
 * On web the WebView is a placeholder, so the real web-visible behavior is the
 * browser store <-> URL bar sync (including its persisted URL) and the enabled
 * state of the Back/Forward controls. History flags are seeded through the
 * `__VELA_E2E__` hook, never through fetch mocks.
 */
import { test, expect } from '@playwright/test';
import { browserState, goTo, resetWorld, seedBrowser, waitForControlHook } from '../e2e';

test.describe('In-app browser quick links', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('a quick link is saved, reopens after reload, and the URL bar follows navigation', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);
    await goTo(page, '/browser');

    await expect(
      page.getByText('Enter a URL above or pick a quick link to start browsing.').first(),
    ).toBeVisible();

    // "Save" a quick link: navigating through it writes the URL to the store.
    await page.getByLabel('Open GitHub').click();
    const urlInput = page.getByPlaceholder('Enter URL...');
    await expect(urlInput).toHaveValue('https://github.com');
    expect((await browserState(page)).url).toBe('https://github.com');

    // "Reopen" it: the persisted URL is restored into the bar after a reload.
    await page.reload();
    await waitForControlHook(page);
    await expect(page.getByPlaceholder('Enter URL...')).toHaveValue('https://github.com');

    // Navigate away (scheme is normalized) ...
    await page.getByPlaceholder('Enter URL...').fill('example.com');
    await page.getByLabel('Go', { exact: true }).click();
    await expect(page.getByPlaceholder('Enter URL...')).toHaveValue('https://example.com');
    expect((await browserState(page)).url).toBe('https://example.com');

    // ... and back.
    await page.getByPlaceholder('Enter URL...').fill('https://github.com');
    await page.getByLabel('Go', { exact: true }).click();
    await expect(page.getByPlaceholder('Enter URL...')).toHaveValue('https://github.com');
    expect((await browserState(page)).url).toBe('https://github.com');
  });

  test('back and forward controls follow the browser history flags', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);
    await goTo(page, '/browser');

    const back = page.getByLabel('Back', { exact: true });
    const forward = page.getByLabel('Forward', { exact: true });
    const urlInput = page.getByPlaceholder('Enter URL...');

    await expect(back).toHaveAttribute('aria-disabled', 'true');
    await expect(forward).toHaveAttribute('aria-disabled', 'true');

    await seedBrowser(page, { url: 'https://github.com', canGoBack: true, canGoForward: false });
    await expect(urlInput).toHaveValue('https://github.com');
    await expect(back).not.toHaveAttribute('aria-disabled', 'true');
    await expect(forward).toHaveAttribute('aria-disabled', 'true');

    await seedBrowser(page, { url: 'https://example.com', canGoBack: true, canGoForward: true });
    await expect(urlInput).toHaveValue('https://example.com');
    await expect(back).not.toHaveAttribute('aria-disabled', 'true');
    await expect(forward).not.toHaveAttribute('aria-disabled', 'true');

    await seedBrowser(page, { url: 'about:blank', canGoBack: false, canGoForward: false });
    await expect(back).toHaveAttribute('aria-disabled', 'true');
    await expect(forward).toHaveAttribute('aria-disabled', 'true');
  });
});
