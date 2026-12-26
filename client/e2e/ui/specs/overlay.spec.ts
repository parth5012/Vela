/**
 * Floating overlay quick chat (backlog B10).
 *
 * The overlay is the real FloatingOverlayRoot mounted in the root layout:
 * a draggable bubble that expands into the MiniChatPanel. Quick Chat writes
 * into the same chat store and thread list as the main conversation, so this
 * spec proves the whole round trip and not just the panel pixels:
 *
 *   bubble -> send (delayed reply shows TypingIndicator) -> minimise ->
 *   reopen -> close -> thread is pinned in the main list and renders in the
 *   main feed.
 *
 * The overlay is enabled through the existing `seedSettings` seam rather than
 * a new overlay-only hook; the bubble itself has no testID, so the accessible
 * labels are the contract.
 */
import { test, expect } from '@playwright/test';
import {
  chatState,
  resetWorld,
  scriptBackend,
  seedSettings,
  threadsState,
  waitForControlHook,
  waitForIdle,
} from '../e2e';
import { QUICK_CHAT_THREAD_ID } from '../../../utils/quickChatConstants';

const BUBBLE = 'Open Quick Chat floating overlay';
const QUICK_INPUT = 'Message Quick Chat...';

test.describe('Floating overlay quick chat', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('sends a quick message, survives minimise/reopen, and syncs into the main thread', async ({
    page,
    request,
  }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    await seedSettings(page, { floatingOverlay: { enabled: true } });
    const bubble = page.getByLabel(BUBBLE);
    await expect(bubble).toBeVisible();
    await bubble.click();

    // Expanded panel, with its own sync badge.
    await expect(page.getByTestId('mini-chat-panel')).toBeVisible();
    await expect(page.getByText('Synced')).toBeVisible();

    // A delayed scripted turn keeps the panel streaming long enough to see
    // the branded typing indicator, then resolves to the real reply.
    await scriptBackend(request, [
      { kind: 'delay', ms: 1000, chunks: ['Quick ', 'reply ', 'here.'] },
    ]);
    await page.getByPlaceholder(QUICK_INPUT).fill('Note from the bubble');
    await page.getByTestId('mini-chat-send').click();

    await expect(page.getByTestId('typing-indicator')).toBeVisible();

    const idle = await waitForIdle(page);
    expect(idle.streaming).toBe(false);
    await expect(page.getByText('Quick reply here.')).toBeVisible();

    // Minimise returns the bubble and keeps the transcript.
    await page.getByLabel('Minimize Quick Chat panel').click();
    await expect(page.getByTestId('mini-chat-panel')).not.toBeVisible();
    await expect(bubble).toBeVisible();

    await bubble.click();
    await expect(page.getByText('Quick reply here.')).toBeVisible();

    // Close (X) disables the overlay entirely.
    await page.getByLabel('Close Quick Chat overlay').click();
    await expect(bubble).not.toBeVisible();

    // The quick chat thread is part of the main thread list...
    const threads = await threadsState(page);
    const quick = threads.threads.find((t: any) => t.id === QUICK_CHAT_THREAD_ID);
    expect(quick).toBeDefined();
    expect(quick.title).toBe('Quick Chat');
    expect(quick.is_pinned).toBe(true);
    expect(quick.messageCount).toBeGreaterThanOrEqual(2);

    // ...and selecting it in the main UI renders the same transcript.
    await page.evaluate((threadId) => {
      window.__VELA_E2E__?.seedChat({ threadId, clearFirst: false });
    }, QUICK_CHAT_THREAD_ID);

    const main = await chatState(page);
    expect(main.threadId).toBe(QUICK_CHAT_THREAD_ID);
    await expect(page.getByText('Note from the bubble')).toBeVisible();
    await expect(page.getByText('Quick reply here.')).toBeVisible();
  });

  test('backdrop tap minimises the panel without disabling the overlay', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);
    await seedSettings(page, { floatingOverlay: { enabled: true } });

    const bubble = page.getByLabel(BUBBLE);
    await bubble.click();
    await expect(page.getByTestId('mini-chat-panel')).toBeVisible();

    // Corner of the backdrop: the panel occupies the bottom half.
    await page.getByLabel('Close overlay backdrop').click({ position: { x: 8, y: 8 } });

    await expect(page.getByTestId('mini-chat-panel')).not.toBeVisible();
    await expect(bubble).toBeVisible();
  });
});
