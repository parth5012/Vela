/**
 * Branching a conversation from a message creates a new thread and makes it
 * active, leaving the original thread intact.
 */
import { test, expect } from '@playwright/test';
import {
  COMPOSER,
  scriptBackend,
  threadsState,
  waitForControlHook,
  waitForIdle,
  resetWorld,
} from '../e2e';

test.describe('Branch conversation', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('branching creates a new active thread and keeps the original', async ({ page, request }) => {
    await scriptBackend(request, [['Original reply.']]);
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    await page.getByPlaceholder(COMPOSER).fill('Hello');
    await page.getByLabel('Send message').first().click();
    await waitForIdle(page);

    const before = await threadsState(page);
    const originalId = before.activeThreadId;

    const bubble = page.getByLabel(/assistant message/i).first();
    await bubble.click({ delay: 600 });
    await page.getByRole('dialog').getByLabel('Branch Conversation', { exact: true }).click();

    await expect
      .poll(async () => (await threadsState(page)).threads.length)
      .toBe(before.threads.length + 1);

    const after = await threadsState(page);
    expect(after.activeThreadId).not.toBe(originalId);
    expect(after.threads.some((t: { id: string }) => t.id === originalId)).toBe(true);
  });
});
