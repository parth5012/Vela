import { test, expect } from '@playwright/test';
import {
  BACKEND_URL,
  BACKEND_API_KEY,
  COMPOSER,
  appUrl,
  configState,
  goTo,
  waitForControlHook,
  resetWorld,
} from '../e2e';

function unconfiguredUrl(): string {
  const params = new URLSearchParams({
    e2e_unconfigured: '1',
    e2e_api_url: BACKEND_URL,
    e2e_api_key: BACKEND_API_KEY,
  });
  return `/?${params.toString()}`;
}

test.describe('Server Setup & Onboarding Flow', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('redirects unconfigured client to onboarding welcome step', async ({ page }) => {
    await page.goto(unconfiguredUrl());
    await waitForControlHook(page);

    await expect(page.getByText('VELA').first()).toBeVisible();
    await expect(page.getByText('Welcome to Vela').first()).toBeVisible();
    await expect(page.getByText('Step 1 of 5').first()).toBeVisible();

    const config = await configState(page);
    expect(config.isConfigured).toBe(false);
    expect(config.hasCompletedOnboarding).toBe(false);
  });

  test('validates required fields on server setup', async ({ page }) => {
    await page.goto(unconfiguredUrl());
    await waitForControlHook(page);

    await page.getByText('Get started').click();
    await page.getByText('Connect to Server').click();
    await expect(page.getByPlaceholder('https://api.vela.local')).toBeVisible();

    await page.getByText('Connect & Save').click();
    await expect(page.getByText('API URL is required')).toBeVisible();
  });

  test('connects successfully to backend server', async ({ page }) => {
    await page.goto(unconfiguredUrl());
    await waitForControlHook(page);

    await page.getByText('Get started').click();
    await page.getByText('Connect to Server').click();
    const urlInput = page.getByPlaceholder('https://api.vela.local');
    const keyInput = page.getByPlaceholder('Enter your API access token');

    await urlInput.fill(BACKEND_URL);
    await keyInput.fill(BACKEND_API_KEY);
    await page.getByText('Connect & Save').click();

    await expect(page.getByText(/Credentials verified|Connected/i).first()).toBeVisible();
  });

  test('seeded-config deep link bypasses setup wizard to main chat', async ({ page }) => {
    await page.goto(appUrl('chat'));
    await waitForControlHook(page);

    const composer = page.getByPlaceholder(COMPOSER);
    await expect(composer).toBeVisible();

    const config = await configState(page);
    expect(config.isConfigured).toBe(true);
    expect(config.hasCompletedOnboarding).toBe(true);
    expect(config.hasApiKey).toBe(true);
  });

  test('replays onboarding from Settings without clearing saved config', async ({ page }) => {
    await page.goto(appUrl('chat'));
    await waitForControlHook(page);

    await goTo(page, '/settings');
    await page.getByText('Replay Onboarding').first().click();

    await expect(page.getByText('Welcome to Vela').first()).toBeVisible();
    await page.getByText('Get started').click();
    await expect(page.getByText('Current connection').first()).toBeVisible();
    await page.getByLabel('Keep current connection and continue').click();

    await expect(page.getByText('Step 3 of 5').first()).toBeVisible();
    await page.getByLabel('Continue to feature tour').click();

    await expect(page.getByText('Step 4 of 5').first()).toBeVisible();
    await page.getByText('Skip tour').click();

    await expect(page.getByText('Step 5 of 5').first()).toBeVisible();
    await page.getByText('Finish replay').click();

    await expect(page.getByPlaceholder(COMPOSER)).toBeVisible();
    const config = await configState(page);
    expect(config.isConfigured).toBe(true);
    expect(config.apiUrl).toBe(BACKEND_URL);
  });
});
