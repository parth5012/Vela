/**
 * Share action on assistant replies.
 *
 * `useMessageActions.handleShareText` calls React Native's `Share.share`.
 * On web, react-native-web forwards that to `navigator.share({ text })` when
 * the browser exposes it. Headless Chromium does not, so this spec installs a
 * tiny navigator.share recorder before the app loads (a browser capability
 * stub, not a fetch mock) and asserts the exact payload the OS share sheet
 * would receive: the full reply text, including markdown.
 */
import { test, expect } from '@playwright/test';
import { appUrl, resetWorld, waitForControlHook } from '../e2e';

const LONG_REPLY = [
  '# Launch recap',
  '',
  'Shipped **three** fixes and closed the flaky test.',
  '',
  '- streaming store guard',
  '- offline queue flush',
  '',
  '```ts',
  'const total = 3;',
  '```',
  '',
  'Next step: watch CI.',
].join('\n');

async function seedAssistantReply(page: import('@playwright/test').Page, content: string) {
  await page.evaluate((text) => {
    window.__VELA_E2E__!.seedChat({
      threadId: 'share-thread',
      title: 'Share Test',
      clearFirst: true,
      messages: [{ id: 'assistant-share-1', role: 'assistant', content: text }],
    });
  }, content);
}

test.describe('Share message action', () => {
  test.beforeEach(async ({ page, request }) => {
    await page.addInitScript(() => {
      const win = window as unknown as { __shareCalls: unknown[] };
      win.__shareCalls = [];
      Object.defineProperty(navigator, 'share', {
        configurable: true,
        value: async (data: unknown) => {
          win.__shareCalls.push(data);
        },
      });
    });
    await resetWorld(page, request);
  });

  test('Share hands the full assistant reply to the share sheet', async ({ page }) => {
    await page.goto(appUrl());
    await waitForControlHook(page);
    await seedAssistantReply(page, LONG_REPLY);

    const bubble = page.getByLabel(/assistant message/i).first();
    await expect(bubble).toBeVisible();

    // 600ms exceeds the long-press threshold and opens Message Options.
    await bubble.click({ delay: 600 });
    await expect(page.getByText('Message Options').first()).toBeVisible();
    await page.getByLabel('Share', { exact: true }).first().click();

    await expect
      .poll(() =>
        page.evaluate(
          () => (window as unknown as { __shareCalls: Array<{ text?: string }> }).__shareCalls[0]?.text ?? null,
        ),
      )
      .toBe(LONG_REPLY);
  });

  test('user messages do not offer Share', async ({ page }) => {
    await page.goto(appUrl());
    await waitForControlHook(page);
    await page.evaluate(() => {
      window.__VELA_E2E__!.seedChat({
        threadId: 'share-user-thread',
        title: 'Share User Test',
        clearFirst: true,
        messages: [{ id: 'user-share-1', role: 'user', content: 'Only assistant replies are shareable.' }],
      });
    });

    const userBubble = page.getByLabel(/your message/i).first();
    await expect(userBubble).toBeVisible();
    await userBubble.click({ delay: 600 });

    await expect(page.getByText('Message Options').first()).toBeVisible();
    await expect(page.getByLabel('Copy Message').first()).toBeVisible();
    await expect(page.getByLabel('Share', { exact: true })).toHaveCount(0);
  });
});
