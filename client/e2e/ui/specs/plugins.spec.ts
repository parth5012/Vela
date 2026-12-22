import { test, expect } from '@playwright/test';
import {
  BACKEND_API_KEY,
  BACKEND_URL,
  waitForControlHook,
  resetWorld,
  goTo,
} from '../e2e';

test.describe('Plugins Catalog & Install Lifecycle (PLG-01)', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('browse catalog, view details, install personas plugin, and uninstall', async ({ page, request }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    await goTo(page, '/settings');
    await page.getByText('Plugins', { exact: true }).first().click();

    await expect(page.getByText('Catalog (2)').first()).toBeVisible();
    await expect(page.getByText('Vela Personas Pack').first()).toBeVisible();
    await expect(page.getByText('Vela Skills Pack').first()).toBeVisible();
    await expect(page.getByText('Installed (0)').first()).toBeVisible();

    await page.getByTestId('plugin-row-vela-personas').click();
    await expect(page.getByText(/Bundled Agents \(\d+\)/)).toBeVisible();

    await page.getByText('Install Plugin', { exact: true }).click();
    await expect(page.getByText('Installed (1)').first()).toBeVisible();
    await expect(page.getByText('Uninstall Plugin', { exact: true }).first()).toBeVisible();

    const installedRes = await request.get(`${BACKEND_URL}/api/plugins/installed`, {
      headers: { Authorization: `Bearer ${BACKEND_API_KEY}` },
    });
    expect(installedRes.ok()).toBe(true);
    const installedBody = await installedRes.json();
    expect(installedBody.some((item: { plugin_id: string }) => item.plugin_id === 'vela-personas')).toBe(true);

    await page.getByText('Uninstall Plugin', { exact: true }).click();
    await expect(page.getByText('Installed (0)').first()).toBeVisible();
    await expect(page.getByText('Install Plugin', { exact: true }).first()).toBeVisible();

    const afterRes = await request.get(`${BACKEND_URL}/api/plugins/installed`, {
      headers: { Authorization: `Bearer ${BACKEND_API_KEY}` },
    });
    expect(afterRes.ok()).toBe(true);
    const afterBody = await afterRes.json();
    expect(afterBody).toHaveLength(0);
  });

  test('install skills pack, verify prompt preview and skill toggle, then uninstall', async ({ page, request }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    await goTo(page, '/settings');
    await page.getByText('Plugins', { exact: true }).first().click();

    await expect(page.getByText('Catalog (2)').first()).toBeVisible();
    await page.getByTestId('plugin-row-vela-skills').click();
    await expect(page.getByText(/Bundled Skills \(\d+\)/)).toBeVisible();
    await expect(page.getByTestId('skill-prompt-preview-BrainstormingSkill')).toContainText(
      '### Brainstorming Ideas Into Designs'
    );

    await page.getByText('Install Plugin', { exact: true }).click();
    await expect(page.getByText('Installed (1)').first()).toBeVisible();
    await expect(page.getByTestId('skill-toggle-BrainstormingSkill')).toContainText('Enabled');

    const afterInstallRes = await request.get(`${BACKEND_URL}/api/plugins/skills`, {
      headers: { Authorization: `Bearer ${BACKEND_API_KEY}` },
    });
    expect(afterInstallRes.ok()).toBe(true);
    const afterInstallSkills = (await afterInstallRes.json()) as Array<{
      name: string;
      enabled: boolean;
    }>;
    expect(afterInstallSkills.find((s) => s.name === 'BrainstormingSkill')?.enabled).toBe(true);

    await page.getByTestId('skill-toggle-BrainstormingSkill').click();
    await expect(page.getByTestId('skill-toggle-BrainstormingSkill')).toContainText('Disabled');

    const afterToggleRes = await request.get(`${BACKEND_URL}/api/plugins/skills`, {
      headers: { Authorization: `Bearer ${BACKEND_API_KEY}` },
    });
    expect(afterToggleRes.ok()).toBe(true);
    const afterToggleSkills = (await afterToggleRes.json()) as Array<{
      name: string;
      enabled: boolean;
    }>;
    expect(afterToggleSkills.find((s) => s.name === 'BrainstormingSkill')?.enabled).toBe(false);

    await page.getByText('Uninstall Plugin', { exact: true }).click();
    await expect(page.getByText('Installed (0)').first()).toBeVisible();

    const afterUninstallRes = await request.get(`${BACKEND_URL}/api/plugins/skills`, {
      headers: { Authorization: `Bearer ${BACKEND_API_KEY}` },
    });
    expect(afterUninstallRes.ok()).toBe(true);
    const afterUninstallSkills = (await afterUninstallRes.json()) as Array<{
      name: string;
      enabled: boolean;
    }>;
    expect(afterUninstallSkills.every((s) => s.enabled === false)).toBe(true);
  });
});
