/**
 * Cloud provider routing (backlog B02).
 *
 * Covers the settings screen at `/settings/cloud-providers` against the real
 * config store: adding a custom OpenAI-compatible endpoint, switching the
 * active provider, and proving the choice survives a cold reload.
 *
 * Key lifecycle (bad key, model fetch, connection test) is owned by another
 * swarm thread; this spec stays on endpoint + routing persistence.
 */
import { test, expect } from '@playwright/test';
import {
  configState,
  goTo,
  recordedAlerts,
  resetWorld,
  waitForControlHook,
} from '../e2e';

// The swarm assigns non-default ports per worktree, so derive the API origin
// from the same environment the Playwright webServer uses.
const BACKEND_URL =
  process.env.E2E_BACKEND_URL || `http://127.0.0.1:${process.env.E2E_BACKEND_PORT || 8123}`;
const SEED_URL = `/?e2e_seed=chat&e2e_api_url=${encodeURIComponent(BACKEND_URL)}`;

const CUSTOM_BASE_URL = 'https://api.example.test/v1';
const CUSTOM_KEY = 'sk-e2e-custom';
const CUSTOM_MODEL = 'e2e-custom-model';

async function openCustomProvider(page: import('@playwright/test').Page): Promise<void> {
  await goTo(page, '/settings/cloud-providers');
  await expect(page.getByText('Cloud Providers').first()).toBeVisible();
  await page.getByText('Custom (OpenAI-Compatible)').click();
  await expect(page.getByPlaceholder('https://api.together.xyz/v1')).toBeVisible();
}

test.describe('Cloud provider routing', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('adds a custom endpoint, activates it, and persists the routing config', async ({ page }) => {
    await page.goto(SEED_URL);
    await waitForControlHook(page);

    await openCustomProvider(page);
    await expect(page.getByText('Cloud Mode Inactive')).toBeVisible();

    await page.getByPlaceholder('https://api.together.xyz/v1').fill(CUSTOM_BASE_URL);
    await page.getByPlaceholder('Enter Custom (OpenAI-Compatible) API Key').fill(CUSTOM_KEY);
    await page.getByPlaceholder('e.g. gpt-4o, gemini-1.5-flash').fill(CUSTOM_MODEL);
    await page.getByLabel('Save Key').click();

    // The screen wrote the endpoint into the real config store.
    await expect
      .poll(async () => (await configState(page)).cloudProviders?.custom?.baseUrl)
      .toBe(CUSTOM_BASE_URL);
    const saved = await configState(page);
    expect(saved.cloudProviders?.custom?.model).toBe(CUSTOM_MODEL);
    expect(saved.cloudApiKeys?.custom).toBe(CUSTOM_KEY);

    // Routing: make it the active provider. The screen also flips cloud mode.
    await page.getByLabel('Set Active').click();
    const active = await configState(page);
    expect(active.activeCloudProvider).toBe('custom');
    expect(active.connectionMode).toBe('cloud');
    await expect(page.getByText('ACTIVE', { exact: true })).toBeVisible();
    await expect(page.getByText('Cloud Mode Inactive')).toHaveCount(0);

    // Cold reload without seed params: the routing choice comes back from
    // persisted storage, not from the in-memory store. (The E2E loader's
    // configure() re-pins connection mode on boot, so only the provider
    // routing fields are asserted here.)
    await page.goto('/');
    await waitForControlHook(page);
    await page.waitForFunction(
      () => window.__VELA_E2E__?.getConfigState().hasHydrated === true,
    );
    const persisted = await configState(page);
    expect(persisted.activeCloudProvider).toBe('custom');
    expect(persisted.cloudProviders?.custom?.baseUrl).toBe(CUSTOM_BASE_URL);
    expect(persisted.cloudProviders?.custom?.model).toBe(CUSTOM_MODEL);
    expect(persisted.cloudApiKeys?.custom).toBe(CUSTOM_KEY);
  });

  test('saving an empty custom key is refused and changes nothing', async ({ page }) => {
    await page.goto(SEED_URL);
    await waitForControlHook(page);

    await openCustomProvider(page);
    await page.getByLabel('Save Key').click();

    await expect
      .poll(async () => (await recordedAlerts(page)).map((alert) => alert.title))
      .toContain('Key Required');
    const state = await configState(page);
    expect(state.cloudApiKeys?.custom).toBeUndefined();
    expect(state.cloudProviders?.custom?.baseUrl).toBe('');
    expect(state.activeCloudProvider).toBe('gemini');
  });
});
