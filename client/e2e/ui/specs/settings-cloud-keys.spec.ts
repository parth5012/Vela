/**
 * Cloud provider key lifecycle.
 *
 * One provider (the OpenAI-compatible "Custom" entry) is driven end to end:
 * a bad key surfaces the inline model-fetch error, a good key replaces it with
 * the served model list, and the saved key stays masked and persisted across a
 * reload.
 *
 * The base URL points at the backend `/_e2e/provider` stub, so the failing and
 * succeeding `/models` requests are real HTTP against the real E2E server.
 */
import { test, expect } from '@playwright/test';
import {
  BACKEND_API_KEY,
  BACKEND_URL,
  goTo,
  resetWorld,
  waitForControlHook,
} from '../e2e';

// Point the app at the backend this run actually started (swarm ports differ).
const appUrl = (): string => `/?e2e_seed=chat&e2e_api_url=${encodeURIComponent(BACKEND_URL)}`;

const PROVIDER_NAME = 'Custom (OpenAI-Compatible)';
const KEY_PLACEHOLDER = 'Enter Custom (OpenAI-Compatible) API Key';
const BASE_URL_PLACEHOLDER = 'https://api.together.xyz/v1';

test.describe('Cloud provider key lifecycle', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('rejects a bad key inline, accepts a good key masked, and keeps it across reload', async ({ page }) => {
    await page.goto(appUrl());
    await waitForControlHook(page);

    await goTo(page, '/settings/cloud-providers');
    await expect(page.getByText('Cloud Providers').first()).toBeVisible();
    await page.getByText(PROVIDER_NAME).click();

    const baseUrlField = page.getByPlaceholder(BASE_URL_PLACEHOLDER);
    const keyField = page.getByPlaceholder(KEY_PLACEHOLDER);
    await expect(keyField).toBeVisible();
    await baseUrlField.fill(`${BACKEND_URL}/_e2e/provider`);

    // Bad key: the provider stub answers 401 and the error is shown inline.
    await keyField.fill('definitely-not-the-key');
    await page.getByText('↻ Refresh Models').click();
    await expect(page.getByText(/Server returned HTTP 401/)).toBeVisible();

    // Good key: the stub's model list replaces the error.
    await keyField.fill(BACKEND_API_KEY);
    await page.getByText('↻ Refresh Models').click();
    await expect(page.getByText('Available Models:')).toBeVisible();
    await expect(page.getByLabel('e2e-fast-model')).toBeVisible();
    await expect(page.getByLabel('e2e-deep-model')).toBeVisible();
    await expect(page.getByText(/Server returned HTTP 401/)).toHaveCount(0);

    // Masked: the field is a password input holding the key, and the raw key
    // never appears as readable text.
    await expect(keyField).toHaveAttribute('type', 'password');
    expect(await keyField.inputValue()).toBe(BACKEND_API_KEY);
    await expect(page.getByText(BACKEND_API_KEY)).toHaveCount(0);

    await page.getByText('Save Key', { exact: true }).click();
    await expect(page.getByText('CONFIGURED').first()).toBeVisible();

    // Persisted: after a reload the key (masked) and base URL are still there
    // and the provider refetches its models with the stored credentials.
    await page.reload();
    await waitForControlHook(page);
    await goTo(page, '/settings/cloud-providers');
    await expect(page.getByText('CONFIGURED').first()).toBeVisible();
    await page.getByText(PROVIDER_NAME).click();

    const persistedKeyField = page.getByPlaceholder(KEY_PLACEHOLDER);
    await expect(persistedKeyField).toHaveAttribute('type', 'password');
    expect(await persistedKeyField.inputValue()).toBe(BACKEND_API_KEY);
    await expect(page.getByPlaceholder(BASE_URL_PLACEHOLDER)).toHaveValue(`${BACKEND_URL}/_e2e/provider`);
    await expect(page.getByLabel('e2e-fast-model')).toBeVisible();
  });

  test('does not save an empty key', async ({ page }) => {
    await page.goto(appUrl());
    await waitForControlHook(page);

    await goTo(page, '/settings/cloud-providers');
    await page.getByText(PROVIDER_NAME).click();

    await page.getByText('Save Key', { exact: true }).click();

    // Save is rejected up front: no configured badge and no stored key.
    await expect(page.getByText('CONFIGURED')).toHaveCount(0);
    await expect(page.getByPlaceholder(KEY_PLACEHOLDER)).toHaveValue('');
  });
});
