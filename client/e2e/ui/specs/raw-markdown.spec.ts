/**
 * Raw markdown view for assistant replies.
 *
 * Message Options -> Show Raw Markdown flips `showRawMap[message.id]`, which
 * makes MessageItem render the untouched source instead of the parsed
 * markdown tree. The spec asserts both directions: raw source appears (and
 * the rendered heading text is replaced), then Show Rendered Markdown restores
 * the rich view. A second test proves the toggle is per message.
 */
import { test, expect, type Page } from '@playwright/test';
import { appUrl, resetWorld, waitForControlHook } from '../e2e';

const RICH = '# Release notes\n\nSome **bold** claim and `inline code`.';
const OTHER = '## Other message\n\nStays rendered.';

async function seedReplies(
  page: Page,
  messages: Array<{ id: string; content: string }>,
): Promise<void> {
  await page.evaluate((items) => {
    window.__VELA_E2E__!.seedChat({
      threadId: 'raw-thread',
      title: 'Raw Markdown Test',
      clearFirst: true,
      messages: items.map((item) => ({ id: item.id, role: 'assistant' as const, content: item.content })),
    });
  }, messages);
}

async function openOptions(page: Page, messageText: string): Promise<void> {
  await page
    .getByLabel(/assistant message/i)
    .filter({ hasText: messageText })
    .click({ delay: 600 });
  await expect(page.getByText('Message Options').first()).toBeVisible();
}

test.describe('Raw markdown view', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
    await page.goto(appUrl());
    await waitForControlHook(page);
  });

  test('shows the raw source then restores the rendered view', async ({ page }) => {
    await seedReplies(page, [{ id: 'assistant-rich-1', content: RICH }]);

    // Rendered first: heading text without the leading hash.
    await expect(page.getByText('Release notes', { exact: true })).toBeVisible();
    await expect(page.getByText('# Release notes', { exact: false })).toHaveCount(0);

    await openOptions(page, 'Release notes');
    await page.getByLabel('Show Raw Markdown').click();

    // Raw source is back verbatim, including markdown syntax.
    await expect(page.getByText('# Release notes', { exact: false }).first()).toBeVisible();
    await expect(page.getByText('**bold**', { exact: false }).first()).toBeVisible();
    await expect(page.getByText('Release notes', { exact: true })).toHaveCount(0);

    // The option now offers the inverse; closing it restores rendering.
    await openOptions(page, 'Release notes');
    await page.getByLabel('Show Rendered Markdown').click();
    await expect(page.getByText('Release notes', { exact: true })).toBeVisible();
    await expect(page.getByText('# Release notes', { exact: false })).toHaveCount(0);
  });

  test('raw toggle only affects the message it was opened on', async ({ page }) => {
    await seedReplies(page, [
      { id: 'assistant-raw-a', content: RICH },
      { id: 'assistant-raw-b', content: OTHER },
    ]);

    await openOptions(page, 'Release notes');
    await page.getByLabel('Show Raw Markdown').click();
    await expect(page.getByText('# Release notes', { exact: false }).first()).toBeVisible();

    // The second message keeps its rendered heading.
    await expect(page.getByText('Other message', { exact: true })).toBeVisible();
    await expect(page.getByText('## Other message', { exact: false })).toHaveCount(0);
  });
});
