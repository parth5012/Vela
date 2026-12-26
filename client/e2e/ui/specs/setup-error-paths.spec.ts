/**
 * Setup wizard error paths, driven through the real UI against the real
 * deterministic backend:
 *
 *   1. an unreachable/invalid server URL surfaces the HTTP error inline,
 *   2. a valid URL with a wrong API key surfaces the 401 inline (and editing
 *      the field clears it),
 *   3. valid credentials recover, and the wizard continues: permissions →
 *      integrations → local-model step (skipped on web) → tour → chat.
 */
import { test, expect } from '@playwright/test';
import {
  BACKEND_API_KEY,
  BACKEND_URL,
  COMPOSER,
  configState,
  resetWorld,
  waitForControlHook,
} from '../e2e';

test.describe('Setup wizard error paths', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('invalid URL and wrong key error inline, valid values recover to chat, local model skips', async ({ page }) => {
    await page.goto('/?e2e_unconfigured=1');
    await waitForControlHook(page);

    await page.getByText('Get started').click();
    await page.getByText('Connect to Server').click();

    const urlInput = page.getByPlaceholder('https://api.vela.local');
    const keyInput = page.getByPlaceholder('Enter your API access token');
    const connectButton = page.getByText('Connect & Save');

    // 1. A path that is not a Vela server: the real backend answers 404.
    await urlInput.fill(`${BACKEND_URL}/not-a-vela-server`);
    await keyInput.fill(BACKEND_API_KEY);
    await connectButton.click();
    await expect(page.getByText('Failed to connect. Server returned status: 404')).toBeVisible();
    // No false success while the error is showing.
    await expect(page.getByText('✓ Credentials verified.')).toHaveCount(0);

    // 2. Correct URL, wrong key: the real backend answers 401.
    await urlInput.fill(BACKEND_URL);
    await keyInput.fill('definitely-wrong-api-key');
    await connectButton.click();
    await expect(page.getByText('Failed to connect. Server returned status: 401')).toBeVisible();

    // Editing the key clears the stale error before the next attempt.
    await keyInput.fill(BACKEND_API_KEY);
    await expect(page.getByText('Failed to connect. Server returned status: 401')).toHaveCount(0);

    // 3. Valid values recover.
    await connectButton.click();
    await expect(page.getByText('✓ Credentials verified.')).toBeVisible();

    // Permissions step (the wizard advances after verifying).
    await expect(page.getByText('Set Up Permissions')).toBeVisible();
    await page.getByText('Continue', { exact: true }).click();

    // Integrations step.
    await page.getByLabel('Continue to local model download').click();

    // Local-model step: on web, continue is gated until the runtime is confirmed.
    const continueToTour = page.getByLabel('Continue to feature tour');
    await expect(continueToTour).toBeDisabled();
    await page.getByLabel('Confirm web runtime').click();
    await expect(continueToTour).toBeEnabled();
    await continueToTour.click();

    // Feature tour is skippable; finishing lands back on chat.
    await page.getByText('Skip tour').click();
    await page.getByRole('button', { name: 'Open Vela Chat' }).click();

    await expect(page.getByPlaceholder(COMPOSER)).toBeVisible();
    const config = await configState(page);
    expect(config.isConfigured).toBe(true);
    expect(config.hasCompletedOnboarding).toBe(true);
    expect(config.apiUrl).toBe(BACKEND_URL);
  });

  test('missing API key is reported after the URL is filled', async ({ page }) => {
    await page.goto('/?e2e_unconfigured=1');
    await waitForControlHook(page);

    await page.getByText('Get started').click();
    await page.getByText('Connect to Server').click();

    await page.getByPlaceholder('https://api.vela.local').fill(BACKEND_URL);
    await page.getByText('Connect & Save').click();

    await expect(page.getByText('API Key is required')).toBeVisible();
  });
});
