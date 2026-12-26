import { test, expect } from '@playwright/test';
import {
  BACKEND_URL,
  COMPOSER,
  backendState,
  resetWorld,
  scriptBackend,
  transcriptOf,
  waitForControlHook,
  waitForIdle,
} from '../e2e';

const ERROR_TEXT = 'Deterministic simulated backend failure';

async function gotoSeeded(page: import('@playwright/test').Page): Promise<void> {
  await page.goto(`/?e2e_seed=chat&e2e_api_url=${encodeURIComponent(BACKEND_URL)}`);
  await waitForControlHook(page);
}

async function regenerateLastAssistantMessage(page: import('@playwright/test').Page): Promise<void> {
  const assistantBubble = page.getByLabel(/assistant message/i).first();
  await expect(assistantBubble).toBeVisible();
  // MessageOptionsModal opens on a 500ms long press.
  await assistantBubble.click({ delay: 600 });
  await expect(page.getByText('Message Options').first()).toBeVisible();
  await page.getByRole('dialog').getByLabel('Regenerate Response', { exact: true }).click();
}

test.describe('Regenerate a turn', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
    await gotoSeeded(page);
  });

  test('regenerating a failed turn replaces the error with a fresh reply', async ({
    page,
    request,
  }) => {
    await scriptBackend(request, [{ kind: 'error', message: ERROR_TEXT, ms: 50 }]);
    await page.getByPlaceholder(COMPOSER).fill('Will this fail?');
    await page.getByLabel('Send message').first().click();

    const failed = await waitForIdle(page);
    expect(transcriptOf(failed)).toEqual([
      'user:Will this fail?',
      `assistant:\n\n⚠️ **Error:** ${ERROR_TEXT}`,
    ]);
    await expect(page.getByText(new RegExp(ERROR_TEXT))).toBeVisible();

    await scriptBackend(request, [['Fresh ', 'reply after retry.']]);
    await regenerateLastAssistantMessage(page);

    await expect
      .poll(async () => (await backendState(request)).remaining_turns, { timeout: 60_000 })
      .toBe(0);
    const regenerated = await waitForIdle(page);
    expect(regenerated.streaming).toBe(false);
    expect(transcriptOf(regenerated)).toEqual([
      'user:Will this fail?',
      'assistant:Fresh reply after retry.',
    ]);
    await expect(page.getByText(new RegExp(ERROR_TEXT))).toHaveCount(0);

    const server = await backendState(request);
    expect(server.remaining_turns).toBe(0);
  });

  test('regenerating a successful turn swaps the old reply for a new one', async ({
    page,
    request,
  }) => {
    await scriptBackend(request, [['First ', 'answer.']]);
    await page.getByPlaceholder(COMPOSER).fill('Ask once');
    await page.getByLabel('Send message').first().click();
    const first = await waitForIdle(page);
    expect(transcriptOf(first)).toEqual(['user:Ask once', 'assistant:First answer.']);

    await scriptBackend(request, [['Second ', 'answer.']]);
    await regenerateLastAssistantMessage(page);

    await expect
      .poll(async () => (await backendState(request)).remaining_turns, { timeout: 60_000 })
      .toBe(0);
    const second = await waitForIdle(page);
    expect(transcriptOf(second)).toEqual(['user:Ask once', 'assistant:Second answer.']);
    await expect(page.getByText('First answer.')).toHaveCount(0);

    const server = await backendState(request);
    expect(server.remaining_turns).toBe(0);
  });
});
