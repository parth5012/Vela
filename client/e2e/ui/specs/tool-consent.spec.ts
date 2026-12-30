import { test, expect } from '@playwright/test';
import {
  BACKEND_API_KEY,
  BACKEND_URL,
  COMPOSER,
  backendState,
  chatState,
  resetWorld,
  safetyState,
  scriptBackend,
  seedChat,
  waitForControlHook,
  waitForIdle,
} from '../e2e';

/**
 * B13: chat tool consent.
 *
 * A real backend turn scripts a tool call that needs authorization. The
 * client safety gate must show the approval card, the deny path must feed an
 * error back into the agent loop, and a second, allowed call must run (mock
 * mode on web) and report its result. The microphone OS-permission card is
 * covered as a separate boundary: it is UI-only consent, not a tool result.
 */

/** Boot URL that points the app at this run's backend (ports vary per swarm thread). */
function appUrl(): string {
  const query = new URLSearchParams({
    e2e_seed: 'chat',
    e2e_api_url: BACKEND_URL,
    e2e_api_key: BACKEND_API_KEY,
  });
  return `/?${query.toString()}`;
}

async function sendMessage(page: import('@playwright/test').Page, text: string): Promise<void> {
  const composer = page.getByPlaceholder(COMPOSER);
  await expect(composer).toBeVisible();
  await composer.fill(text);
  await page.getByLabel('Send message').first().click();
}

test.describe('Chat tool consent (B13)', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('scripted tool call: deny once, then allow and report the tool result', async ({ page, request }) => {
    await page.goto(appUrl());
    await waitForControlHook(page);
    await seedChat(page, { agent: 'device_agent', clearFirst: true });
    await page.evaluate(() => {
      window.__VELA_E2E__?.setShizukuReadyForE2E(true);
    });

    const threadId = (await chatState(page)).threadId;
    expect(threadId).toBeTruthy();

    // --- Round 1: the user denies the action -------------------------------
    await scriptBackend(request, [
      {
        name: 'device_setting_put',
        args: {
          conversation_id: threadId,
          namespace: 'system',
          key: 'screen_brightness',
          value: '120',
        },
      },
      'Brightness change was cancelled.',
    ]);

    await sendMessage(page, 'Set brightness to 120');

    await expect(page.getByText('🛡️ Safety Authorization')).toBeVisible();
    await expect(page.getByText('device_setting_put').first()).toBeVisible();
    await expect(page.getByText(/Modify System Settings/).first()).toBeVisible();
    await expect(page.getByText('⚠️ High Risk')).toBeVisible();
    await expect(page.getByText('Allow Once', { exact: true })).toBeVisible();
    await expect(page.getByText('Deny Once', { exact: true })).toBeVisible();

    await page.getByText('Deny Once', { exact: true }).click();
    await expect(page.getByText('🛡️ Safety Authorization')).toHaveCount(0);
    expect((await safetyState(page)).hasPendingTask).toBe(false);

    await waitForIdle(page);
    await expect(page.getByText('Brightness change was cancelled.')).toBeVisible();

    // The denied call's result is fed back into the agent loop and stored on
    // the assistant turn (the block is collapsed by default, so assert both
    // the rendered block header and the persisted tool output).
    const denied = await chatState(page);
    expect(denied.messages.at(-1)?.content).toContain('Error executing device action: Cancelled by user');
    await expect(page.getByText(/Executed: device_setting_put/).first()).toBeVisible();

    // --- Round 2: the user allows the action -------------------------------
    await scriptBackend(request, [
      {
        name: 'device_setting_put',
        args: {
          conversation_id: threadId,
          namespace: 'system',
          key: 'screen_brightness',
          value: '90',
        },
      },
      'Brightness is now 90.',
    ]);

    await sendMessage(page, 'Set brightness to 90');

    await expect(page.getByText('🛡️ Safety Authorization')).toBeVisible();
    await page.getByText('Allow Once', { exact: true }).click();
    await expect(page.getByText('🛡️ Safety Authorization')).toHaveCount(0);

    await waitForIdle(page);
    await expect(page.getByText('Brightness is now 90.')).toBeVisible();

    // Web has no native device agent, so the executor reports a labelled mock.
    const allowed = await chatState(page);
    expect(allowed.messages.at(-1)?.content).toContain(
      '[Mock mode] Executed action device_setting_put on platform web',
    );

    expect((await backendState(request)).remaining_turns).toBe(0);
  });

  test('microphone permission card appears on hold-to-speak and is denied', async ({ page }) => {
    await page.goto(appUrl());
    await waitForControlHook(page);

    const mic = page.getByLabel('Hold to speak');
    await expect(mic).toBeVisible();
    const box = await mic.boundingBox();
    expect(box).not.toBeNull();

    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.mouse.down();

    await expect(page.getByText('Permission required: Microphone')).toBeVisible();
    await expect(
      page.getByText('Microphone access is only used for voice input you initiate.'),
    ).toBeVisible();

    await page.mouse.up();
    await page.getByLabel('Deny Microphone permission').click();
    await expect(page.getByText('Permission required: Microphone')).toHaveCount(0);
  });
});
