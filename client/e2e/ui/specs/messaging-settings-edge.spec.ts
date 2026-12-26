/**
 * /settings/messaging validation, persistence, chat surfacing, and plugin
 * starter management (web).
 *
 * Distinct from `suggestion-starters.spec.ts` (basic add) and
 * `settings.spec.ts` (plugin install/send/uninstall on `/settings/plugins`).
 *
 * Native-boundary caveat: incomplete starter validation and custom starter
 * removal currently call `Alert.alert`, which is a no-op on react-native-web;
 * this spec verifies the guarded state (count/inputs unchanged) while native
 * Alert presentation remains an ADB-lane check. Plugin starter removal uses
 * `confirmDestructive` (`window.confirm` on web) and is exercised directly.
 */
import { test, expect } from '@playwright/test';
import {
  BACKEND_API_KEY,
  BACKEND_URL,
  goTo,
  resetWorld,
  waitForControlHook,
} from '../e2e';

test.describe('Messaging settings validation & plugin starters', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('blocks incomplete starter submissions (empty label, empty prompt, whitespace-only)', async ({
    page,
  }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);
    await goTo(page, '/settings/messaging');

    await expect(page.getByText(/Current Starters \(3\)/)).toBeVisible();

    const labelInput = page.getByPlaceholder('e.g. Teach Concept');
    const promptInput = page.getByPlaceholder('What should Vela do?');
    const addBtn = page.getByText('Add Starter', { exact: true }).last();

    // 1. Both empty
    await addBtn.click();
    await expect(page.getByText(/Current Starters \(3\)/)).toBeVisible();

    // 2. Label filled, prompt empty
    await labelInput.fill('Missing Prompt');
    await addBtn.click();
    await expect(page.getByText(/Current Starters \(3\)/)).toBeVisible();
    await expect(labelInput).toHaveValue('Missing Prompt');

    // 3. Prompt filled, label empty
    await labelInput.fill('');
    await promptInput.fill('Do something useful');
    await addBtn.click();
    await expect(page.getByText(/Current Starters \(3\)/)).toBeVisible();
    await expect(promptInput).toHaveValue('Do something useful');

    // 4. Whitespace-only in both fields
    await labelInput.fill('   ');
    await promptInput.fill('   ');
    await addBtn.click();
    await expect(page.getByText(/Current Starters \(3\)/)).toBeVisible();
  });

  test('adds custom starter with agent selection, persists across reload, and appears on chat welcome screen', async ({
    page,
  }) => {
    // Seed without an active thread so welcome-screen starter cards render.
    await page.goto('/?e2e_seed=default');
    await waitForControlHook(page);
    await goTo(page, '/settings/messaging');

    await expect(page.getByText(/Current Starters \(3\)/)).toBeVisible();

    await page.getByPlaceholder('e.g. Teach Concept').fill('Release Notes');
    await page.getByPlaceholder('What should Vela do?').fill('Draft concise release notes from git log');

    // Select a non-default agent pill (Analyst).
    const analystPill = page.getByText('Analyst', { exact: true });
    await expect(analystPill).toBeVisible();
    await analystPill.click();

    await page.getByText('Add Starter', { exact: true }).last().click();

    // Verify immediately in the Current Starters card (background welcome screen also mounts starters).
    const currentCard = page.getByText(/Current Starters \(4\)/).locator('xpath=..');
    await expect(currentCard).toBeVisible();
    const addedRow = currentCard.getByText('Release Notes', { exact: true }).locator('xpath=..');
    await expect(addedRow).toBeVisible();
    await expect(
      addedRow.getByText('Draft concise release notes from git log', { exact: true }),
    ).toBeVisible();
    await expect(addedRow.getByText('analyst', { exact: true })).toBeVisible();

    // Inputs reset after successful add.
    await expect(page.getByPlaceholder('e.g. Teach Concept')).toHaveValue('');
    await expect(page.getByPlaceholder('What should Vela do?')).toHaveValue('');

    // Reload and confirm AsyncStorage persistence on /settings/messaging.
    await page.reload();
    await waitForControlHook(page);
    const reloadedCard = page.getByText(/Current Starters \(4\)/).locator('xpath=..');
    await expect(reloadedCard).toBeVisible();
    await expect(reloadedCard.getByText('Release Notes', { exact: true })).toBeVisible();

    // Navigate to chat welcome screen and confirm the custom starter renders.
    await goTo(page, '/');
    await expect(page.getByLabel('Suggestion: Release Notes')).toBeVisible();
  });

  test('renders installed plugin starters and gates removal behind web confirm dialog', async ({
    page,
    request,
  }) => {
    const auth = { Authorization: `Bearer ${BACKEND_API_KEY}` };

    // Install starter plugin via real backend endpoint before opening settings.
    const installRes = await request.post(`${BACKEND_URL}/api/plugins/device-checks/install`, {
      headers: auth,
    });
    expect(installRes.ok()).toBe(true);

    await page.goto('/?e2e_seed=default');
    await waitForControlHook(page);
    await goTo(page, '/settings/messaging');

    // Plugin starter loaded from server renders in the Plugin Starters card.
    const pluginCard = page.getByText('Plugin Starters (1)').locator('xpath=..');
    await expect(pluginCard).toBeVisible();
    await expect(pluginCard.getByText('Device Check', { exact: true })).toBeVisible();
    await expect(pluginCard.getByText('personal assistant · device-checks', { exact: true })).toBeVisible();

    const removeBtn = page.getByLabel('Remove device-checks starters');
    await expect(removeBtn).toBeVisible();

    // Dismiss confirm dialog: starter must remain rendered and installed on backend.
    let dismissedMessage = '';
    page.once('dialog', async (dialog) => {
      dismissedMessage = dialog.message();
      await dialog.dismiss();
    });
    await removeBtn.click();
    await expect.poll(() => dismissedMessage).toContain('device-checks');
    await expect(page.getByText('Plugin Starters (1)')).toBeVisible();

    const afterDismissRes = await request.get(`${BACKEND_URL}/api/plugins`, { headers: auth });
    expect(afterDismissRes.ok()).toBe(true);
    const afterDismiss = await afterDismissRes.json();
    expect(afterDismiss.starters.some((s: { pluginId: string }) => s.pluginId === 'device-checks')).toBe(true);

    // Accept confirm dialog: plugin uninstalled on backend and empty state returns.
    page.once('dialog', (dialog) => dialog.accept());
    const uninstallResponse = page.waitForResponse(
      (r) => r.url().includes('/api/plugins/device-checks/uninstall') && r.request().method() === 'POST',
    );
    await removeBtn.click();
    expect((await uninstallResponse).ok()).toBe(true);

    await expect(page.getByText('Plugin Starters (0)')).toBeVisible();
    await expect(
      page.getByText('No plugin starters installed. Manage starter packs in Settings → Plugins.'),
    ).toBeVisible();

    const afterAcceptRes = await request.get(`${BACKEND_URL}/api/plugins`, { headers: auth });
    expect(afterAcceptRes.ok()).toBe(true);
    const afterAccept = await afterAcceptRes.json();
    expect(afterAccept.starters).toEqual([]);
  });
});
