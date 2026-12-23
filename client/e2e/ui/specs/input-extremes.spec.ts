/**
 * Input extremes: very long text, emoji ZWJ sequences, and RTL text must
 * round-trip exactly through the composer, the store, and SQLite persistence.
 */
import { test, expect } from '@playwright/test';
import {
  COMPOSER,
  scriptBackend,
  waitForControlHook,
  waitForIdle,
  resetWorld,
} from '../e2e';

const LONG_TEXT = 'The quick brown fox jumps over the lazy dog. '.repeat(180).trim();
const MIXED_TEXT = 'Family 👨‍👩‍👧 and work 👩🏽‍💻 then مرحبا بالعالم and שלום עולם end';

test.describe('Input extremes', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('very long input round-trips intact', async ({ page, request }) => {
    await scriptBackend(request, [['ok']]);
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    await page.getByPlaceholder(COMPOSER).fill(LONG_TEXT);
    await page.getByLabel('Send message').first().click();
    const idle = await waitForIdle(page);

    const user = idle.messages.find((m) => m.role === 'user');
    expect(user?.content).toBe(LONG_TEXT);
    expect(LONG_TEXT.length).toBeGreaterThan(7000);
  });

  test('emoji ZWJ and RTL text round-trip intact', async ({ page, request }) => {
    await scriptBackend(request, [['ok']]);
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    await page.getByPlaceholder(COMPOSER).fill(MIXED_TEXT);
    await page.getByLabel('Send message').first().click();
    const idle = await waitForIdle(page);

    const user = idle.messages.find((m) => m.role === 'user');
    expect(user?.content).toBe(MIXED_TEXT);
  });
});
