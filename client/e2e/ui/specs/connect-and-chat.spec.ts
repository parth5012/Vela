/**
 * Full loop against the running backend: configure through the real setup UI,
 * finish the wizard, then send a chat turn and verify the reply came back from
 * the real FastAPI route (only the LLM is scripted by /_e2e/script).
 */
import { expect, test } from '@playwright/test';
import {
  BACKEND_API_KEY,
  BACKEND_URL,
  COMPOSER,
  backendState,
  configState,
  resetWorld,
  scriptBackend,
  transcriptOf,
  waitForControlHook,
  waitForIdle,
} from '../e2e';

test.describe('Connect to a running backend and chat', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('setup UI connects to the backend, then a chat turn round-trips', async ({ page, request }) => {
    await scriptBackend(request, [['Connected ', 'to the ', 'running backend.']]);
    await page.goto('/?e2e_unconfigured=1');
    await waitForControlHook(page);

    // Welcome -> Connect through the UI (exercises /health check and config save).
    await page.getByText('Get started').click();
    await page.getByText('Connect to Server').click();
    await page.getByPlaceholder('https://api.vela.local').fill(BACKEND_URL);
    await page.getByPlaceholder('Enter your API access token').fill(BACKEND_API_KEY);
    await page.getByText('Connect & Save').click();
    await expect(page.getByText(/Connected/).first()).toBeVisible({ timeout: 30_000 });

    // Permissions -> Integrations -> Local Model -> Feature Tour -> Done.
    await expect(page.getByText('Continue')).toBeVisible();
    await page.getByText('Continue').click();
    await expect(page.getByLabel('Continue to local model download')).toBeVisible();
    await page.getByLabel('Continue to local model download').click();

    await expect(page.getByLabel('Confirm web runtime')).toBeVisible();
    await page.getByLabel('Confirm web runtime').click();
    await page.getByLabel('Continue to feature tour').click();

    await expect(page.getByText('Skip tour')).toBeVisible();
    await page.getByText('Skip tour').click();

    await expect(page.getByRole('button', { name: 'Open Vela Chat' })).toBeVisible();
    await page.getByRole('button', { name: 'Open Vela Chat' }).click();

    const config = await configState(page);
    expect(config.connectionMode).toBe('server');
    expect(config.apiUrl).toBe(BACKEND_URL);
    expect(config.isConfigured).toBe(true);
    expect(config.hasCompletedOnboarding).toBe(true);

    // Chat against the live backend, not a seeded store.
    const composer = page.getByPlaceholder(COMPOSER);
    await expect(composer).toBeVisible();
    await composer.fill('Can you hear the backend?');
    await page.getByLabel('Send message').first().click();

    const idle = await waitForIdle(page);
    expect(transcriptOf(idle).slice(-2)).toEqual([
      'user:Can you hear the backend?',
      'assistant:Connected to the running backend.',
    ]);
    expect((await backendState(request)).remaining_turns).toBe(0);
  });
});
