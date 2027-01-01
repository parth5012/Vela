import { test, expect } from '@playwright/test';
import {
  BACKEND_API_KEY,
  BACKEND_URL,
  appUrl,
  waitForControlHook,
  resetWorld,
  goTo,
} from '../e2e';

test.describe('Plugins Catalog & Install Lifecycle (PLG-01)', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('browse catalog, view details, install personas plugin, and uninstall', async ({ page, request }) => {
    await page.goto(appUrl('chat'));
    await waitForControlHook(page);

    await goTo(page, '/settings');
    await page.getByText('Plugins', { exact: true }).first().click();

    await expect(page.getByText('Catalog (6)').first()).toBeVisible();
    await expect(page.getByText('Vela Personas Pack').first()).toBeVisible();
    await expect(page.getByText('Vela Skills Pack').first()).toBeVisible();
    await expect(page.getByTestId('plugin-row-vela-google-workspace')).toBeVisible();
    await expect(page.getByTestId('plugin-row-vela-shizuku')).toBeVisible();
    await expect(page.getByTestId('plugin-row-vela-checkin')).toBeVisible();
    await expect(page.getByTestId('plugin-row-vela-utilities')).toBeVisible();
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
    await page.goto(appUrl('chat'));
    await waitForControlHook(page);

    await goTo(page, '/settings');
    await page.getByText('Plugins', { exact: true }).first().click();

    await expect(page.getByText('Catalog (6)').first()).toBeVisible();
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

  test('google workspace plugin shows OAuth badge, scope chips, connect link, and gates invoke', async ({
    page,
    request,
  }) => {
    await page.goto(appUrl('chat'));
    await waitForControlHook(page);

    await goTo(page, '/settings');
    await page.getByText('Plugins', { exact: true }).first().click();

    await expect(page.getByText('Catalog (6)').first()).toBeVisible();
    await expect(page.getByTestId('plugin-oauth-badge-vela-google-workspace')).toContainText(
      'OAuth required'
    );

    await page.getByTestId('plugin-row-vela-google-workspace').click();
    await expect(page.getByText('Bundled Tools (4)')).toBeVisible();
    await expect(page.getByTestId('oauth-scope-chip-gmail.modify')).toBeVisible();
    await expect(page.getByTestId('oauth-scope-chip-calendar.events')).toBeVisible();
    await expect(page.getByTestId('plugin-oauth-connect-vela-google-workspace')).toBeVisible();

    await page.getByText('Install Plugin', { exact: true }).click();
    await expect(page.getByText('Installed (1)').first()).toBeVisible();

    // Without an OAuth grant, backend hides workspace tools from manifest and blocks invoke.
    const manifestRes = await request.get(
      `${BACKEND_URL}/api/tools/manifest?agent_id=google_workspace`,
      { headers: { Authorization: `Bearer ${BACKEND_API_KEY}` } }
    );
    expect(manifestRes.ok()).toBe(true);
    const manifestBody = (await manifestRes.json()) as { tools: Array<{ name: string }> };
    expect(manifestBody.tools.some((t) => t.name === 'gmail_read_emails')).toBe(false);

    const invokeRes = await request.post(`${BACKEND_URL}/api/tools/invoke`, {
      headers: { Authorization: `Bearer ${BACKEND_API_KEY}` },
      data: {
        conversation_id: 'e2e-gw-missing-grant',
        agent_id: 'google_workspace',
        tool_name: 'gmail_read_emails',
        arguments: { max_results: 5 },
        request_id: 'req-e2e-gw-missing-grant',
      },
    });
    expect(invokeRes.ok()).toBe(true);
    const invokeBody = (await invokeRes.json()) as {
      status: string;
      error?: { code?: string };
    };
    expect(invokeBody.status).toBe('error');
    expect(invokeBody.error?.code).toBe('AUTH_REQUIRED');

    await page.getByTestId('plugin-oauth-connect-vela-google-workspace').click();
    await expect(page).toHaveURL(/\/settings\/connection/);
    // Connection screen rendered (stable visible marker); Google Workspace card is on this screen.
    await expect(page.getByText('Performance & Diagnostics', { exact: true }).first()).toBeVisible();
  });

  test('shizuku plugin shows capability badges, blocks install without Shizuku, and gates backend', async ({
    page,
    request,
  }) => {
    await page.goto(appUrl('chat'));
    await waitForControlHook(page);

    await goTo(page, '/settings');
    await page.getByText('Plugins', { exact: true }).first().click();

    await expect(page.getByText('Catalog (6)').first()).toBeVisible();
    await expect(page.getByTestId('plugin-shizuku-badge-vela-shizuku')).toContainText(
      'Shizuku required'
    );
    await expect(page.getByTestId('plugin-action-vela-shizuku')).toHaveAttribute(
      'aria-disabled',
      'true'
    );

    await page.getByTestId('plugin-row-vela-shizuku').click();
    await expect(page.getByText('Bundled Tools (8)')).toBeVisible();
    await expect(page.getByTestId('tool-capability-badge-device_app_force_stop')).toBeVisible();
    await expect(page.getByTestId('plugin-shizuku-setup-vela-shizuku')).toBeVisible();

    const installRes = await request.post(`${BACKEND_URL}/api/plugins/installed`, {
      headers: { Authorization: `Bearer ${BACKEND_API_KEY}` },
      data: { plugin_id: 'vela-shizuku', has_shizuku: false },
    });
    expect(installRes.status()).toBe(403);

    const invokeRes = await request.post(`${BACKEND_URL}/api/tools/invoke`, {
      headers: { Authorization: `Bearer ${BACKEND_API_KEY}` },
      data: {
        conversation_id: 'e2e-shizuku-missing-cap',
        agent_id: 'device_agent',
        tool_name: 'device_app_force_stop',
        arguments: { conversation_id: 'e2e-shizuku-missing-cap', package: 'com.example.app' },
        request_id: 'req-e2e-shizuku-missing-cap',
        has_shizuku: false,
      },
    });
    expect(invokeRes.ok()).toBe(true);
    const invokeBody = (await invokeRes.json()) as {
      status: string;
      error?: { code?: string };
    };
    expect(invokeBody.status).toBe('error');
    expect(invokeBody.error?.code).toBe('CAPABILITY_REQUIRED');

    await page.getByTestId('plugin-shizuku-setup-vela-shizuku').click();
    await expect(page).toHaveURL(/\/settings\/shizuku/);
  });

  test('utilities plugin shows API key badges, stays installable, exposes env-status, and links to cloud-providers', async ({
    page,
    request,
  }) => {
    await page.goto(appUrl('chat'));
    await waitForControlHook(page);

    await goTo(page, '/settings');
    await page.getByText('Plugins', { exact: true }).first().click();

    await expect(page.getByText('Catalog (6)').first()).toBeVisible();
    await expect(page.getByTestId('plugin-row-vela-utilities')).toBeVisible();
    await expect(page.getByTestId('plugin-apikey-badge-vela-utilities')).toBeVisible();

    await page.getByTestId('plugin-row-vela-utilities').click();
    await expect(page.getByText('Bundled Tools (2)')).toBeVisible();
    await expect(page.getByTestId('tool-apikey-badge-web_search')).toBeVisible();
    await expect(page.getByTestId('tool-apikey-badge-run_python_code')).toBeVisible();
    await expect(page.getByTestId('env-key-chip-TAVILY_API_KEY')).toBeVisible();
    await expect(page.getByTestId('env-key-chip-E2B_API_KEY')).toBeVisible();

    const envRes = await request.get(`${BACKEND_URL}/api/plugins/vela-utilities/env-status`, {
      headers: { Authorization: `Bearer ${BACKEND_API_KEY}` },
    });
    expect(envRes.ok()).toBe(true);
    const envBody = (await envRes.json()) as {
      plugin_id: string;
      all_satisfied: boolean;
      tools: Record<string, { fallback_available: boolean }>;
    };
    expect(envBody.plugin_id).toBe('vela-utilities');
    expect(envBody.tools.web_search.fallback_available).toBe(true);
    expect(envBody.tools.run_python_code.fallback_available).toBe(true);

    await page.getByText('Install Plugin', { exact: true }).click();
    await expect(page.getByText('Installed (1)').first()).toBeVisible();

    if (!envBody.all_satisfied) {
      await expect(page.getByTestId('plugin-apikey-settings-vela-utilities')).toBeVisible();
      await page.getByText('Uninstall Plugin', { exact: true }).click();
      await expect(page.getByText('Installed (0)').first()).toBeVisible();
      await page.getByTestId('plugin-apikey-settings-vela-utilities').click();
      await expect(page).toHaveURL(/\/settings\/cloud-providers/);
    } else {
      await expect(page.getByTestId('plugin-apikey-settings-vela-utilities')).toHaveCount(0);
      await page.getByText('Uninstall Plugin', { exact: true }).click();
      await expect(page.getByText('Installed (0)').first()).toBeVisible();
    }
  });
});
