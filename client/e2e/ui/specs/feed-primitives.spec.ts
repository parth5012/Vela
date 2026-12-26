/**
 * Chat feed primitives (backlog B18): DateDividerPill, SourceCard and the
 * delayed-reply composing state.
 *
 * Everything is asserted on the real inverted feed rendered by the app:
 * - multi-day history is seeded through `seedThreads` (created_at per message),
 * - a URL in an assistant turn drives the real source parser + SourceCard,
 * - a delayed scripted turn shows the empty-assistant composing line before
 *   the reply lands.
 *
 * TypingIndicator has no call site in the main feed by design (WF-447-06:
 * authored silence, no competing motion while the answer composes). It is
 * covered where it now really renders: the Quick Chat streaming row in
 * `overlay.spec.ts`.
 */
import { test, expect } from '@playwright/test';
import {
  COMPOSER,
  resetWorld,
  scriptBackend,
  seedThreads,
  transcriptOf,
  waitForControlHook,
  waitForIdle,
} from '../e2e';

const DAY_MS = 24 * 60 * 60 * 1000;

test.describe('Chat feed primitives', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('renders a date divider per day and a source card for assistant links', async ({
    page,
  }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    const now = new Date();
    const yesterday = new Date(now.getTime() - DAY_MS);

    await seedThreads(page, [
      {
        id: 'feed-primitives-thread',
        title: 'Feed Primitives',
        messages: [
          {
            role: 'user',
            content: 'What changed yesterday?',
            created_at: yesterday.toISOString(),
          },
          {
            role: 'assistant',
            content: 'Yesterday: read more at https://vela.example.com/digest',
            created_at: yesterday.toISOString(),
          },
          { role: 'user', content: 'And today?', created_at: now.toISOString() },
          {
            role: 'assistant',
            content: 'Today: overlay polish.',
            created_at: now.toISOString(),
          },
        ],
      },
    ]);

    // One pill per day cluster, labelled by the real date formatter.
    await expect(page.getByLabel('Date divider: Yesterday')).toBeVisible();
    await expect(page.getByLabel('Date divider: Today')).toBeVisible();

    // The URL in the assistant turn becomes a reference source card. The card
    // title is the parsed domain; the site name falls back to "Web Page".
    await expect(page.getByText('Reference Sources')).toBeVisible();
    await expect(page.getByText('Web Page')).toBeVisible();
    await expect(page.getByText('vela.example.com', { exact: true })).toBeVisible();
  });

  test('shows the composing line while a reply is delayed, then the reply', async ({
    page,
    request,
  }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    await scriptBackend(request, [
      { kind: 'delay', ms: 1200, chunks: ['Delayed ', 'answer.'] },
    ]);

    await page.getByPlaceholder(COMPOSER).fill('Hold that thought');
    await page.getByLabel('Send message').first().click();

    // Empty assistant placeholder is on screen while the provider is delayed.
    await expect(page.getByText('Writing your answer.')).toBeVisible();

    const idle = await waitForIdle(page);
    expect(idle.streaming).toBe(false);
    expect(transcriptOf(idle)).toEqual([
      'user:Hold that thought',
      'assistant:Delayed answer.',
    ]);
    await expect(page.getByText('Writing your answer.')).not.toBeVisible();
  });
});
