/**
 * Regenerating a reply: the old assistant text is replaced by a fresh turn.
 */
import { test, expect } from '@playwright/test';
import {
  COMPOSER,
  scriptBackend,
  backendState,
  chatState,
  waitForControlHook,
  waitForIdle,
  transcriptOf,
  resetWorld,
} from '../e2e';

test.describe('Chat regenerate', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('regenerate replaces the reply with a fresh turn', async ({ page, request }) => {
    await scriptBackend(request, [['First reply.'], ['Second reply.']]);
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    await page.getByPlaceholder(COMPOSER).fill('Hello');
    await page.getByLabel('Send message').first().click();
    const idle = await waitForIdle(page);
    expect(transcriptOf(idle)).toContain('assistant:First reply.');

    const bubble = page.getByLabel(/assistant message/i).first();
    await bubble.click({ delay: 600 });
    await expect(page.getByText('Message Options').first()).toBeVisible();
    await page.getByRole('dialog').getByLabel('Regenerate Response', { exact: true }).click();

    await expect
      .poll(async () => (await backendState(request)).remaining_turns, { timeout: 30_000 })
      .toBe(0);
    await expect
      .poll(async () => {
        const s = await chatState(page);
        if (s.streaming) return [];
        return s.messages.filter((m) => m.role === 'assistant').map((m) => m.content);
      }, { timeout: 30_000 })
      .toContain('Second reply.');
    const idle2 = await waitForIdle(page);
    const assistantTexts = idle2.messages.filter((m) => m.role === 'assistant').map((m) => m.content);
    expect(assistantTexts).toContain('Second reply.');
    expect(assistantTexts).not.toContain('First reply.');

    const server = await backendState(request);
    expect(server.remaining_turns).toBe(0);
  });
});
