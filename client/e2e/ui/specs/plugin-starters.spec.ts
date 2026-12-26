/**
 * Starter plugin packs: catalog install, starter cards in chat, uninstall.
 *
 * Starter packs (#723) add suggestion cards to the welcome screen on top of
 * the configured starters. The bundled "Suggestion Starters" pack is the
 * multi-card case: its three cards share labels with the default config
 * starters, so the spec counts rendered suggestions (1 -> 2 -> 1) and checks
 * the unambiguous `Installed Starters` card and backend truth.
 */
import { test, expect, type APIRequestContext } from '@playwright/test';
import {
  BACKEND_API_KEY,
  BACKEND_URL,
  resetWorld,
  scriptBackend,
  transcriptOf,
  waitForControlHook,
  waitForIdle,
  goTo,
} from '../e2e';

const WELCOME_URL = `/?e2e_seed=default&e2e_api_url=${encodeURIComponent(BACKEND_URL)}`;

const AUTH = { Authorization: `Bearer ${BACKEND_API_KEY}` };

const STARTER_IDS = [
  'starter-teach-binary-search',
  'starter-world-cup-analysis',
  'starter-prompt-architect',
];

async function serverStarters(
  request: APIRequestContext,
): Promise<Array<{ id: string; pluginId: string; label: string; text: string }>> {
  const response = await request.get(`${BACKEND_URL}/api/plugins`, { headers: AUTH });
  expect(response.ok()).toBe(true);
  const body = await response.json();
  return body.starters;
}

test.describe('Starter plugin packs', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('installs a starter pack, shows its starters in chat, and removes them on uninstall', async ({ page, request }) => {
    await page.goto(WELCOME_URL);
    await waitForControlHook(page);

    // Baseline: only the three configured starters are offered.
    await expect(page.getByLabel(/Suggestion: .*Teach Concept/)).toHaveCount(1);

    await goTo(page, '/settings/plugins');
    await expect(page.getByText(/Starter Packs \(2\)/)).toBeVisible();
    await expect(page.getByText('Suggestion Starters').first()).toBeVisible();

    const installResponse = page.waitForResponse(
      (response) =>
        response.url().includes('/api/plugins/suggestion-starters/install') &&
        response.request().method() === 'POST',
    );
    await page.getByTestId('plugin-toggle-suggestion-starters').click();
    expect((await installResponse).ok()).toBe(true);

    await expect(page.getByText('Installed Starters (3)')).toBeVisible();
    for (const starterId of STARTER_IDS) {
      await expect(page.getByTestId(`plugin-row-${starterId}`)).toBeVisible();
    }
    expect((await serverStarters(request)).map((starter) => starter.id).sort()).toEqual(
      [...STARTER_IDS].sort(),
    );

    // The pack's cards join the welcome screen in chat.
    await goTo(page, '/');
    await expect(page.getByLabel(/Suggestion: .*Teach Concept/)).toHaveCount(2);
    await expect(page.getByLabel(/Suggestion: .*Data Analyst/)).toHaveCount(2);
    await expect(page.getByLabel(/Suggestion: .*Prompt Architect/)).toHaveCount(2);

    // Uninstall from the installed-starters card; web confirms via window.confirm.
    await goTo(page, '/settings/plugins');
    page.once('dialog', (dialog) => dialog.accept());
    const uninstallResponse = page.waitForResponse(
      (response) =>
        response.url().includes('/api/plugins/suggestion-starters/uninstall') &&
        response.request().method() === 'POST',
    );
    await page.getByTestId('plugin-remove-suggestion-starters').first().click();
    expect((await uninstallResponse).ok()).toBe(true);

    await expect(page.getByText('Installed Starters (0)')).toBeVisible();
    await expect(page.getByTestId('plugin-toggle-suggestion-starters')).toBeVisible();
    await expect(page.getByLabel('Install Suggestion Starters')).toBeVisible();
    expect(await serverStarters(request)).toEqual([]);

    // Back on the welcome screen only the configured starters remain.
    await goTo(page, '/');
    await expect(page.getByLabel(/Suggestion: .*Teach Concept/)).toHaveCount(1);
    await expect(page.getByLabel(/Suggestion: .*Data Analyst/)).toHaveCount(1);
    await expect(page.getByLabel(/Suggestion: .*Prompt Architect/)).toHaveCount(1);
  });

  test('a starter from an installed pack sends its card text through the real backend', async ({ page, request }) => {
    await scriptBackend(request, [['Starter reply from scripted LLM.']]);
    await page.goto(WELCOME_URL);
    await waitForControlHook(page);

    await goTo(page, '/settings/plugins');
    await page.getByTestId('plugin-toggle-suggestion-starters').click();
    await expect(page.getByText('Installed Starters (3)')).toBeVisible();

    await goTo(page, '/');
    // Installed starters are merged after the configured ones.
    await page.getByLabel(/Suggestion: .*Teach Concept/).last().click();

    const idle = await waitForIdle(page);
    expect(idle.streaming).toBe(false);
    expect(transcriptOf(idle)).toEqual([
      'user:Teach intuition behind binary search with trace example',
      'assistant:Starter reply from scripted LLM.',
    ]);
  });
});
