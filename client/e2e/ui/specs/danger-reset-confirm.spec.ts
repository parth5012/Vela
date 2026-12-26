/**
 * Danger-zone full two-step reset confirmation (B01):
 * - Cancelling step 1 ("Are you sure?") preserves config, threads, and messages.
 * - Cancelling step 2 ("Confirm reset") preserves config, threads, and messages.
 * - Confirming final destructive "Reset" wipes config and chat stores, navigates to
 *   /setup, aborts any active stream, and stays reset across a full page reload.
 */
import { test, expect } from '@playwright/test';
import {
  BACKEND_URL,
  COMPOSER,
  chatState,
  configState,
  goTo,
  resetWorld,
  scriptBackend,
  seedTasks,
  tasksState,
  threadsState,
  waitForControlHook,
} from '../e2e';

test.describe('Danger Zone Full Two-Step Reset Confirmation', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('cancels both steps safely, then confirms reset, wipes state, and persists across reload', async ({ page }) => {
    await page.goto('/?e2e_seed=populated_threads');
    await waitForControlHook(page);

    await seedTasks(page);
    expect((await tasksState(page)).count).toBeGreaterThan(0);

    const initialConfig = await configState(page);
    expect(initialConfig.isConfigured).toBe(true);
    expect(initialConfig.apiUrl).toBe(BACKEND_URL);

    const initialThreads = await threadsState(page);
    expect(initialThreads.threads.length).toBeGreaterThan(0);

    await goTo(page, '/settings/about');
    await expect(page.getByText('Danger Zone').first()).toBeVisible();

    const resetTrigger = page.getByLabel('Reset Server Connection, requires confirmation');
    await expect(resetTrigger).toBeVisible();

    // Step 1 cancel: state remains intact.
    await resetTrigger.click();
    await expect(page.getByText('Are you sure?')).toBeVisible();
    await page.getByLabel('Cancel reset').click();
    await expect(page.getByText('Are you sure?')).toBeHidden();

    expect((await configState(page)).isConfigured).toBe(true);
    expect((await configState(page)).apiUrl).toBe(BACKEND_URL);
    expect((await threadsState(page)).threads.length).toBe(initialThreads.threads.length);

    // Step 2 cancel: state remains intact.
    await resetTrigger.click();
    await expect(page.getByText('Are you sure?')).toBeVisible();
    await page.getByLabel('Continue to final confirmation').click();
    await expect(page.getByText('Confirm reset')).toBeVisible();
    await page.getByLabel('Cancel final reset').click();
    await expect(page.getByText('Confirm reset')).toBeHidden();

    expect((await configState(page)).isConfigured).toBe(true);
    expect((await configState(page)).apiUrl).toBe(BACKEND_URL);
    expect((await threadsState(page)).threads.length).toBe(initialThreads.threads.length);

    // Final destructive reset: clears config & chat stores and routes to /setup.
    await resetTrigger.click();
    await page.getByLabel('Continue to final confirmation').click();
    await expect(page.getByText('Tap Reset to confirm.')).toBeVisible();
    await page.getByLabel('Confirm reset server connection').click();

    await expect(page).toHaveURL(/\/setup/);
    await expect(page.getByText('Welcome to Vela').first()).toBeVisible();

    const wipedConfig = await configState(page);
    expect(wipedConfig.isConfigured).toBe(false);
    expect(wipedConfig.apiUrl).toBe('');
    expect(wipedConfig.hasApiKey).toBe(false);
    expect(wipedConfig.hasCompletedOnboarding).toBe(false);

    const wipedChat = await chatState(page);
    expect(wipedChat.threadCount).toBe(0);
    expect(wipedChat.threadId).toBeNull();
    expect(wipedChat.messages).toEqual([]);
    expect(wipedChat.streaming).toBe(false);
    expect((await threadsState(page)).threads).toEqual([]);

    // Wait for AsyncStorage writes before reloading so reload reflects persisted reset.
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const rawConfig = window.localStorage.getItem('vela-config-storage');
          const rawChat = window.localStorage.getItem('vela-chat-storage');
          const parsedConfig = rawConfig ? JSON.parse(rawConfig)?.state : null;
          const parsedChat = rawChat ? JSON.parse(rawChat)?.state : null;
          return {
            isConfigured: parsedConfig?.isConfigured,
            apiUrl: parsedConfig?.apiUrl,
            threadCount: Array.isArray(parsedChat?.threads) ? parsedChat.threads.length : -1,
          };
        }),
      )
      .toEqual({ isConfigured: false, apiUrl: '', threadCount: 0 });

    await page.reload();
    await waitForControlHook(page);

    await expect(page).toHaveURL(/\/setup/);
    await expect(page.getByText('Welcome to Vela').first()).toBeVisible();

    const reloadedConfig = await configState(page);
    expect(reloadedConfig.isConfigured).toBe(false);
    expect(reloadedConfig.apiUrl).toBe('');
    expect(reloadedConfig.hasApiKey).toBe(false);
    expect(reloadedConfig.hasCompletedOnboarding).toBe(false);
    expect((await threadsState(page)).threads).toEqual([]);
  });

  test('cancels an active stream and leaves clean empty state on destructive reset', async ({ page, request }) => {
    await scriptBackend(request, [
      { kind: 'delay', ms: 400, chunks: Array(25).fill('tick ') },
    ]);
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    const composer = page.getByPlaceholder(COMPOSER);
    await expect(composer).toBeVisible();
    await composer.fill('Stream interrupted by reset');
    await page.getByLabel('Send message').first().click();

    await expect(page.getByLabel('Stop generating').first()).toBeVisible();
    expect((await chatState(page)).streaming).toBe(true);

    await goTo(page, '/settings/about');
    await page.getByLabel('Reset Server Connection, requires confirmation').click();
    await page.getByLabel('Continue to final confirmation').click();
    await page.getByLabel('Confirm reset server connection').click();

    await expect(page).toHaveURL(/\/setup/);
    await expect(page.getByText('Welcome to Vela').first()).toBeVisible();

    const postResetChat = await chatState(page);
    expect(postResetChat.streaming).toBe(false);
    expect(postResetChat.threadCount).toBe(0);
    expect(postResetChat.messages).toEqual([]);

    const postResetConfig = await configState(page);
    expect(postResetConfig.isConfigured).toBe(false);
    expect(postResetConfig.apiUrl).toBe('');
  });
});
