import { test, expect } from '@playwright/test';
import {
  BACKEND_API_KEY,
  BACKEND_URL,
  backendState,
  configState,
  goTo,
  resetWorld,
  scriptBackend,
  transcriptOf,
  waitForControlHook,
  waitForIdle,
} from '../e2e';

test.describe('Settings Hub & Sub-screen Navigation', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('renders settings hub categories and options', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    await goTo(page, '/settings');

    await expect(page.getByText('Settings').first()).toBeVisible();
    await expect(page.getByText('CONNECTION & ACCOUNTS').first()).toBeVisible();
    await expect(page.getByText('APPEARANCE').first()).toBeVisible();
    await expect(page.getByText('AGENT', { exact: true })).toBeVisible();
    await expect(page.getByText('Replay Onboarding').first()).toBeVisible();
  });

  test('navigates to connection settings and verifies fields', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    await goTo(page, '/settings');
    await page.getByText('Server & API Key').first().click();

    await expect(page.getByText('Connection & Mode').first()).toBeVisible();
    await expect(page.getByText('Server URL').first()).toBeVisible();
  });

  test('navigates to appearance settings from hub', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    await goTo(page, '/settings');
    await page.getByText('Theme').first().click();

    await expect(page.getByText('Color Scheme').first()).toBeVisible();
    await expect(page.getByText('Font Scale').first()).toBeVisible();
  });

  test('navigates to notification settings and displays quiet hours and channels', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    await goTo(page, '/settings/notifications');

    await expect(page.getByText('Quiet Hours', { exact: true })).toBeVisible();
    await expect(page.getByText('Enable Quiet Hours', { exact: true })).toBeVisible();
    await expect(page.getByText('Notification Channels', { exact: true })).toBeVisible();
  });

  test('installs a starter plugin, sends its starter, and uninstalls it', async ({ page, request }) => {
    await scriptBackend(request, [['Starter reply from scripted LLM.']]);
    // Welcome branch only: `default` seeds no active thread, so the starters render.
    await page.goto('/?e2e_seed=default');
    await waitForControlHook(page);

    const config = await configState(page);
    expect(config.connectionMode).toBe('server');
    expect(config.apiUrl).toBe(BACKEND_URL);

    const auth = { Authorization: `Bearer ${BACKEND_API_KEY}` };
    const installedPluginIds = async (): Promise<string[]> => {
      const response = await request.get(`${BACKEND_URL}/api/plugins`, { headers: auth });
      expect(response.ok()).toBe(true);
      const payload = await response.json();
      return (payload.starters as Array<{ pluginId: string }>).map((starter) => starter.pluginId);
    };

    // Install from the catalog (the POST is the durable backend write).
    await goTo(page, '/settings/plugins');
    await expect(page.getByText('Plugins').first()).toBeVisible();
    const installResponse = page.waitForResponse(
      (r) => r.url().includes('/api/plugins/device-checks/install') && r.request().method() === 'POST',
    );
    await page.getByTestId('plugin-toggle-device-checks').click();
    expect((await installResponse).ok()).toBe(true);
    await expect(page.getByText('Installed Starters (1)')).toBeVisible();
    expect(await installedPluginIds()).toContain('device-checks');

    // The installed starter is offered on the welcome screen and sends for real.
    await goTo(page, '/');
    await page.getByLabel('Suggestion: Device Check').click();
    const idle = await waitForIdle(page);
    expect(idle.streaming).toBe(false);
    expect(transcriptOf(idle)).toEqual([
      'user:Check battery, storage and connectivity',
      'assistant:Starter reply from scripted LLM.',
    ]);
    expect((await backendState(request)).remaining_turns).toBe(0);

    // Uninstall from the installed list; web confirms through window.confirm.
    await goTo(page, '/settings/plugins');
    await expect(page.getByTestId('plugin-remove-device-checks')).toBeVisible();
    page.once('dialog', (dialog) => dialog.accept());
    const uninstallResponse = page.waitForResponse(
      (r) => r.url().includes('/api/plugins/device-checks/uninstall') && r.request().method() === 'POST',
    );
    await page.getByTestId('plugin-remove-device-checks').click();
    expect((await uninstallResponse).ok()).toBe(true);
    await expect(page.getByText('Installed Starters (0)')).toBeVisible();
    expect(await installedPluginIds()).toEqual([]);
  });
});
