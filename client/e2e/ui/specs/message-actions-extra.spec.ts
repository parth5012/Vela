/**
 * Remaining message actions (backlog B14).
 *
 * For one assistant message this spec covers the options that no other spec
 * owns: Download as MD, Response Info and Copy Code Blocks Only. Regenerate,
 * branch, share and raw markdown are covered elsewhere.
 *
 * `Alert.alert` is a no-op in react-native-web, so the E2E loader records the
 * calls and `recordedAlerts()` is used for the app's success/error surface.
 */
import { test, expect } from '@playwright/test';
import { recordedAlerts, resetWorld, waitForControlHook } from '../e2e';

const ASSISTANT_REPLY = [
  'Here is the fix.',
  '',
  '```ts',
  'const answer = 42;',
  '```',
].join('\n');
// The copy-code action strips the fences and joins blocks with a blank line.
const EXPECTED_CODE_CLIPBOARD = 'const answer = 42;\n';

async function seedAssistantReply(page: import('@playwright/test').Page): Promise<void> {
  await page.evaluate((content) => {
    window.__VELA_E2E__!.seedChat({
      threadId: 'msg-actions-extra',
      title: 'Actions Extra',
      clearFirst: true,
      messages: [{ id: 'assistant-extra-1', role: 'assistant', content }],
    });
  }, ASSISTANT_REPLY);
}

async function openMessageOptions(page: import('@playwright/test').Page): Promise<void> {
  const bubble = page.getByLabel(/assistant message/i).first();
  await expect(bubble).toBeVisible();
  // 600ms exceeds the long-press threshold and opens Message Options.
  await bubble.click({ delay: 600 });
  await expect(page.getByText('Message Options').first()).toBeVisible();
}

test.describe('Remaining message actions', () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);
    await seedAssistantReply(page);
  });

  test('copies a rendered code block from the fence header', async ({ page }) => {
    await page.getByLabel('Copy code block').first().click();

    await expect
      .poll(async () => page.evaluate(() => navigator.clipboard.readText()))
      .toContain('const answer = 42;');
    const clipboard = await page.evaluate(() => navigator.clipboard.readText());
    expect(clipboard.trim()).toBe('const answer = 42;');
  });

  test('copies only the code block to the clipboard', async ({ page }) => {
    await openMessageOptions(page);
    await page.getByLabel('Copy Code Blocks Only').click();

    await expect
      .poll(async () => (await recordedAlerts(page)).map((alert) => alert.message))
      .toContain('Copied code blocks to clipboard.');

    const clipboard = await page.evaluate(() => navigator.clipboard.readText());
    expect(clipboard).toBe(EXPECTED_CODE_CLIPBOARD);
  });

  test('response info reports the model, word and character counts', async ({ page }) => {
    await openMessageOptions(page);
    await page.getByLabel('Response Info').click();

    await expect
      .poll(async () => (await recordedAlerts(page)).map((alert) => alert.title))
      .toContain('Response Metadata');

    const info = (await recordedAlerts(page)).find(
      (alert) => alert.title === 'Response Metadata',
    );
    // 10 whitespace-separated tokens, 46 characters in ASSISTANT_REPLY.
    expect(info?.message).toContain('Words: 10');
    expect(info?.message).toContain(`Characters: ${ASSISTANT_REPLY.length}`);
    expect(info?.message).toMatch(/Model: .+/);
    await expect(page.getByText('Message Options')).not.toBeVisible();
  });

  test('download as MD closes the sheet and reports the web sharing failure', async ({ page }) => {
    await openMessageOptions(page);
    await page.getByLabel('Download as MD').click();

    // expo-sharing has no web implementation, so the handler's error surface
    // is what web can observe; it must not crash or leave the sheet open.
    await expect
      .poll(async () => (await recordedAlerts(page)).map((alert) => alert.title))
      .toContain('Error');
    const error = (await recordedAlerts(page)).find((alert) => alert.title === 'Error');
    expect(error?.message).toBe('Failed to save markdown file.');
    await expect(page.getByText('Message Options')).not.toBeVisible();
  });
});
