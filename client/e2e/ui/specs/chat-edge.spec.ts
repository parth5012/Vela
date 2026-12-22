/**
 * Chat edge cases: empty input, double-send race, stop mid-stream,
 * and reload during streaming.
 *
 * Native-boundary caveat: process death and OS-level network transitions are
 * covered by the ADB harness; this spec asserts the web-visible behavior.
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

test.describe('Chat edge cases', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('whitespace-only input cannot be sent', async ({ page, request }) => {
    await scriptBackend(request, [['unused']]);
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    await page.getByPlaceholder(COMPOSER).fill('   ');
    await expect(page.getByLabel('Send message').first()).toBeDisabled();

    const server = await backendState(request);
    expect(server.remaining_turns).toBe(1);
  });

  test('double-tapping send dispatches exactly one turn', async ({ page, request }) => {
    await scriptBackend(request, [['One ', 'reply.'], ['Second ', 'reply.']]);
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    await page.getByPlaceholder(COMPOSER).fill('Double tap');
    const send = page.getByLabel('Send message').first();
    await send.click();
    await send.click({ force: true }).catch(() => {});

    const idle = await waitForIdle(page);
    expect(idle.streaming).toBe(false);
    expect(idle.messages.filter((m) => m.role === 'user')).toHaveLength(1);

    const server = await backendState(request);
    expect(server.remaining_turns).toBe(1);
  });

  test('stop aborts a delayed stream and the thread stays usable', async ({ page, request }) => {
    await scriptBackend(request, [
      { kind: 'delay', ms: 700, chunks: Array(30).fill('tick ') },
      ['Second reply.'],
    ]);
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    const composer = page.getByPlaceholder(COMPOSER);
    const send = page.getByLabel('Send message').first();
    await composer.fill('Stop me');
    await send.click();

    const stop = page.getByLabel('Stop generating').first();
    await expect(stop).toBeVisible();
    await stop.click();

    const idle = await waitForIdle(page);
    expect(idle.streaming).toBe(false);
    const partial = transcriptOf(idle);

    // The server may finish its scripted turn after the client aborts; wait
    // until only the second turn is left, then prove no late chunks landed.
    await expect
      .poll(async () => (await backendState(request)).remaining_turns, { timeout: 90_000 })
      .toBe(1);
    expect(transcriptOf(await chatState(page))).toEqual(partial);

    await composer.fill('Second');
    await send.click();
    const idle2 = await waitForIdle(page);
    expect(transcriptOf(idle2)).toContain('assistant:Second reply.');
  });

  test('reload during streaming restores history without a stuck spinner', async ({ page, request }) => {
    await scriptBackend(request, [{ kind: 'delay', ms: 300, chunks: Array(40).fill('word ') }]);
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    await page.getByPlaceholder(COMPOSER).fill('Reload me');
    await page.getByLabel('Send message').first().click();
    await expect(page.getByLabel('Stop generating').first()).toBeVisible();

    await page.reload();
    await waitForControlHook(page);
    const idle = await waitForIdle(page);
    expect(idle.streaming).toBe(false);
    expect(idle.messages.some((m) => m.role === 'user' && m.content === 'Reload me')).toBe(true);
  });
});
