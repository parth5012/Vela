/**
 * Chat race conditions on web:
 * - Double-tap Send, Stop mid-stream, Retry twice (asserting 1 request per
 *   action, no duplicated/interleaved messages, and recoverable state).
 * - Rapid same-tick double-tap Send & rapid double-tap Retry guards.
 * - Cross-thread abort race (start stream in Thread A, switch to Thread B,
 *   exercise B, abort A so A keeps only its partial reply while B stays usable).
 * - Stop mid-stream followed immediately by a new Send.
 *
 * Native-boundary caveat: app backgrounding/process-kill abort lifecycles stay
 * in the ADB harness; this spec asserts the web-visible race behavior.
 */
import { test, expect } from '@playwright/test';
import {
  BACKEND_URL,
  COMPOSER,
  backendState,
  chatState,
  configState,
  resetWorld,
  scriptBackend,
  seedThreads,
  transcriptOf,
  waitForControlHook,
  waitForIdle,
} from '../e2e';

const appUrl = (seed = 'chat') =>
  seed
    ? `/?e2e_seed=${seed}&e2e_api_url=${encodeURIComponent(BACKEND_URL)}`
    : `/?e2e_api_url=${encodeURIComponent(BACKEND_URL)}`;

async function waitForSeededApp(page: Parameters<typeof waitForControlHook>[0]) {
  await waitForControlHook(page);
  await expect
    .poll(async () => {
      const [cfg, chat] = await Promise.all([configState(page), chatState(page)]);
      return cfg.apiUrl === BACKEND_URL && Boolean(chat.threadId);
    })
    .toBe(true);
}

test.describe('Chat race conditions', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('double-tap Send, Stop mid-stream, and Retry twice dispatch one request per action without duplication', async ({
    page,
    request,
  }) => {
    const chatMessageRequests: string[] = [];
    const stopRequests: string[] = [];
    page.on('request', (req) => {
      if (req.method() !== 'POST') return;
      if (req.url().endsWith('/chat/message')) {
        chatMessageRequests.push(req.url());
      } else if (/\/chat\/threads\/[^/]+\/stop$/.test(req.url())) {
        stopRequests.push(req.url());
      }
    });

    await scriptBackend(request, [
      { kind: 'delay', ms: 350, chunks: Array(30).fill('partial ') },
      ['Retry ', 'first ', 'pass.'],
      ['Retry ', 'second ', 'pass.'],
      ['Final ', 'recovery.'],
    ]);
    await page.goto(appUrl('chat'));
    await waitForSeededApp(page);

    const composer = page.getByPlaceholder(COMPOSER);
    const send = page.getByLabel('Send message').first();

    // 1. Double-tap Send -> only one /chat/message request and one user message.
    await composer.fill('Race question');
    await send.click();
    await send.click({ timeout: 250 }).catch(() => {});

    await expect(page.getByLabel('Stop generating').first()).toBeVisible();
    await expect(page.getByText(/partial/).first()).toBeVisible();
    expect(chatMessageRequests).toHaveLength(1);

    // 2. Tap Stop mid-stream -> keeps partial reply and stops cleanly.
    await page.getByLabel('Stop generating').first().click();
    const afterStop = await waitForIdle(page);
    expect(afterStop.streaming).toBe(false);
    expect(stopRequests).toHaveLength(1);
    expect(chatMessageRequests).toHaveLength(1);

    const stoppedTranscript = transcriptOf(afterStop);
    expect(stoppedTranscript).toHaveLength(2);
    expect(stoppedTranscript[0]).toBe('user:Race question');
    expect(stoppedTranscript[1]).toMatch(/^assistant:partial /);
    expect(stoppedTranscript[1].length).toBeLessThan('assistant:'.length + 30 * 'partial '.length);

    await expect
      .poll(async () => (await backendState(request)).remaining_turns, { timeout: 90_000 })
      .toBe(3);
    expect(transcriptOf(await chatState(page))).toEqual(stoppedTranscript);

    // 3. Retry #1 via Message Options modal.
    await page.getByLabel(/assistant message/i).first().click({ delay: 600 });
    await expect(page.getByText('Message Options').first()).toBeVisible();
    await page.getByRole('dialog').getByLabel('Regenerate Response', { exact: true }).click();

    await expect.poll(() => chatMessageRequests.length).toBe(2);
    const afterRetry1 = await waitForIdle(page);
    expect(afterRetry1.streaming).toBe(false);
    expect(chatMessageRequests).toHaveLength(2);
    expect(transcriptOf(afterRetry1)).toEqual([
      'user:Race question',
      'assistant:Retry first pass.',
    ]);
    await expect(composer).toBeEnabled();

    // 4. Retry #2 via Message Options modal.
    await page.getByLabel(/assistant message/i).first().click({ delay: 600 });
    await expect(page.getByText('Message Options').first()).toBeVisible();
    await page.getByRole('dialog').getByLabel('Regenerate Response', { exact: true }).click();

    await expect.poll(() => chatMessageRequests.length).toBe(3);
    const afterRetry2 = await waitForIdle(page);
    expect(afterRetry2.streaming).toBe(false);
    expect(chatMessageRequests).toHaveLength(3);
    expect(transcriptOf(afterRetry2)).toEqual([
      'user:Race question',
      'assistant:Retry second pass.',
    ]);
    await expect(composer).toBeEnabled();

    // 5. Thread stays usable after repeated races.
    await composer.fill('Follow up after retries');
    await send.click();
    await expect.poll(() => chatMessageRequests.length).toBe(4);
    const afterFollowUp = await waitForIdle(page);
    expect(chatMessageRequests).toHaveLength(4);
    expect(transcriptOf(afterFollowUp)).toEqual([
      'user:Race question',
      'assistant:Retry second pass.',
      'user:Follow up after retries',
      'assistant:Final recovery.',
    ]);
    expect((await backendState(request)).remaining_turns).toBe(0);
  });

  test('same-tick double-tap Send and double-tap Retry dispatch only one request each', async ({
    page,
    request,
  }) => {
    const chatMessageRequests: string[] = [];
    page.on('request', (req) => {
      if (req.method() === 'POST' && req.url().endsWith('/chat/message')) {
        chatMessageRequests.push(req.url());
      }
    });

    await scriptBackend(request, [
      ['First ', 'answer.'],
      ['Regenerated ', 'once.'],
      ['Unused'],
    ]);
    await page.goto(appUrl('chat'));
    await waitForSeededApp(page);

    const composer = page.getByPlaceholder(COMPOSER);
    await composer.fill('Burst send');

    // Trigger two DOM clicks synchronously before React re-renders Send -> Stop.
    await page.getByLabel('Send message').first().evaluate((el) => {
      (el as HTMLElement).click();
      (el as HTMLElement).click();
    });

    const afterSend = await waitForIdle(page);
    expect(chatMessageRequests).toHaveLength(1);
    expect(transcriptOf(afterSend)).toEqual([
      'user:Burst send',
      'assistant:First answer.',
    ]);

    // Trigger two DOM clicks on Regenerate Response while modal dismiss & truncate run.
    await page.getByLabel(/assistant message/i).first().click({ delay: 600 });
    await expect(page.getByText('Message Options').first()).toBeVisible();
    await page.getByRole('dialog').getByLabel('Regenerate Response', { exact: true }).evaluate((el) => {
      (el as HTMLElement).click();
      (el as HTMLElement).click();
    });

    await expect.poll(() => chatMessageRequests.length).toBe(2);
    const afterRetry = await waitForIdle(page);
    expect(chatMessageRequests).toHaveLength(2);
    expect(transcriptOf(afterRetry)).toEqual([
      'user:Burst send',
      'assistant:Regenerated once.',
    ]);
    expect((await backendState(request)).remaining_turns).toBe(1);
  });

  test('cross-thread abort race: Thread A keeps only its partial reply while Thread B stays usable', async ({
    page,
    request,
  }) => {
    await scriptBackend(request, [
      { kind: 'delay', ms: 350, chunks: Array(30).fill('alpha ') },
      ['Reply ', 'in B.'],
      ['Second ', 'in B.'],
    ]);
    await page.goto(appUrl('chat'));
    await waitForSeededApp(page);

    await seedThreads(page, [
      { id: 'thread-a', title: 'Thread A', messages: [{ role: 'user', content: 'Hi A' }] },
      { id: 'thread-b', title: 'Thread B', messages: [{ role: 'user', content: 'Hi B' }] },
    ]);

    const composer = page.getByPlaceholder(COMPOSER);
    await expect(composer).toBeVisible();
    await composer.fill('Stream A');
    await page.getByLabel('Send message').first().click();

    await expect(page.getByLabel('Stop generating').first()).toBeVisible();
    await expect(page.getByText(/alpha/).first()).toBeVisible();

    // Switch to Thread B while Thread A is actively streaming.
    await page.getByLabel('Show navigation menu').first().click();
    await expect(
      page.locator('[aria-label*="Chat thread: Thread A"][aria-label*="streaming response"]').first(),
    ).toBeVisible();
    await page.locator('[aria-label*="Chat thread: Thread B"]').first().click();

    await expect
      .poll(async () => (await chatState(page)).threadId)
      .toBe('thread-b');
    await expect(page.getByLabel('Send message').first()).toBeVisible();
    await expect(composer).toBeEnabled();

    // Exercise Thread B (also forces overlay fold-back from Thread A -> Thread B).
    await composer.fill('Ping B');
    await page.getByLabel('Send message').first().click();
    await expect(page.getByText('Reply in B.')).toBeVisible();

    const stateB1 = await chatState(page);
    expect(transcriptOf(stateB1)).toEqual([
      'user:Hi B',
      'user:Ping B',
      'assistant:Reply in B.',
    ]);

    // Switch back to Thread A and abort its in-flight stream mid-flight.
    await page.getByLabel('Show navigation menu').first().click();
    await page.locator('[aria-label*="Chat thread: Thread A"]').first().click();
    await expect
      .poll(async () => (await chatState(page)).threadId)
      .toBe('thread-a');

    await page.getByLabel('Stop generating').first().click();
    const idleA = await waitForIdle(page);
    const partialA = transcriptOf(idleA);
    expect(partialA).toHaveLength(3);
    expect(partialA[0]).toBe('user:Hi A');
    expect(partialA[1]).toBe('user:Stream A');
    expect(partialA[2]).toMatch(/^assistant:alpha /);
    expect(partialA[2].length).toBeLessThan('assistant:'.length + 30 * 'alpha '.length);

    // Wait for backend to finish releasing Turn 1, then verify A didn't gain late chunks.
    await expect
      .poll(async () => (await backendState(request)).remaining_turns, { timeout: 90_000 })
      .toBe(1);
    expect(transcriptOf(await chatState(page))).toEqual(partialA);

    // Thread B remains usable with zero cross-thread message leakage.
    // Note: Thread B's first completed backend turn renames it to "Mock Title".
    await page.getByLabel('Show navigation menu').first().click();
    await page.locator('[aria-label^="Chat thread:"]:not([aria-label*="Thread A"])').first().click();
    await expect
      .poll(async () => (await chatState(page)).threadId)
      .toBe('thread-b');

    await composer.fill('Still usable');
    await page.getByLabel('Send message').first().click();
    const idleB2 = await waitForIdle(page);
    expect(transcriptOf(idleB2)).toEqual([
      'user:Hi B',
      'user:Ping B',
      'assistant:Reply in B.',
      'user:Still usable',
      'assistant:Second in B.',
    ]);
    expect((await backendState(request)).remaining_turns).toBe(0);
  });

  test('stop mid-stream followed immediately by a new send keeps partial reply and delivers follow-up cleanly', async ({
    page,
    request,
  }) => {
    await scriptBackend(request, [
      { kind: 'delay', ms: 300, chunks: Array(30).fill('tick ') },
      ['Follow ', 'up.'],
    ]);
    await page.goto(appUrl('chat'));
    await waitForSeededApp(page);

    const composer = page.getByPlaceholder(COMPOSER);
    await composer.fill('Stop me');
    await page.getByLabel('Send message').first().click();

    await expect(page.getByLabel('Stop generating').first()).toBeVisible();
    await expect(page.getByText(/tick/).first()).toBeVisible();

    await page.getByLabel('Stop generating').first().click();
    await composer.fill('Follow up');
    await page.getByLabel('Send message').first().click();

    const idle = await waitForIdle(page);
    expect(idle.streaming).toBe(false);
    const lines = transcriptOf(idle);
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe('user:Stop me');
    expect(lines[1]).toMatch(/^assistant:tick /);
    expect(lines[2]).toBe('user:Follow up');
    expect(lines[3]).toBe('assistant:Follow up.');
    expect((await backendState(request)).remaining_turns).toBe(0);
  });
});
