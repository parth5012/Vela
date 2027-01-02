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

    await expect(page.getByText('Catalog (7)').first()).toBeVisible();
    await expect(page.getByText('Vela Personas Pack').first()).toBeVisible();
    await expect(page.getByText('Vela Skills Pack').first()).toBeVisible();
    await expect(page.getByTestId('plugin-row-vela-google-workspace')).toBeVisible();
    await expect(page.getByTestId('plugin-row-vela-shizuku')).toBeVisible();
    await expect(page.getByTestId('plugin-row-vela-checkin')).toBeVisible();
    await expect(page.getByTestId('plugin-row-vela-utilities')).toBeVisible();
    await expect(page.getByTestId('plugin-row-vela-device-agent')).toBeVisible();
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

    await expect(page.getByText('Catalog (7)').first()).toBeVisible();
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

    await expect(page.getByText('Catalog (7)').first()).toBeVisible();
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
    // Connection screen rendered (stable visible marker).
    await expect(page.getByLabel('Auto-import cookies on launch')).toBeVisible();
  });

  test('shizuku plugin shows capability badges, blocks install without Shizuku, and gates backend', async ({
    page,
    request,
  }) => {
    await page.goto(appUrl('chat'));
    await waitForControlHook(page);

    await goTo(page, '/settings');
    await page.getByText('Plugins', { exact: true }).first().click();

    await expect(page.getByText('Catalog (7)').first()).toBeVisible();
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

    await expect(page.getByText('Catalog (7)').first()).toBeVisible();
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

  test('device agent plugin shows permission status, filters manifest tiers, and installs from device-agent settings', async ({
    page,
    request,
  }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    const statusRes = await request.get(`${BACKEND_URL}/api/plugins/vela-device-agent/permission-status`, {
      headers: { Authorization: `Bearer ${BACKEND_API_KEY}` },
    });
    expect(statusRes.ok()).toBe(true);
    const statusBody = (await statusRes.json()) as {
      plugin_id: string;
      permission_tier: string;
      transport: string;
      shizuku_plugin_id: string;
    };
    expect(statusBody.plugin_id).toBe('vela-device-agent');
    expect(statusBody.permission_tier).toBe('low');
    expect(statusBody.transport).toBe('pending_tasks');
    expect(statusBody.shizuku_plugin_id).toBe('vela-shizuku');

    const lowManifestRes = await request.get(
      `${BACKEND_URL}/api/tools/manifest?agent_id=device_agent&has_shizuku=true&permission_tier=low`,
      { headers: { Authorization: `Bearer ${BACKEND_API_KEY}` } }
    );
    expect(lowManifestRes.ok()).toBe(true);
    const lowManifest = (await lowManifestRes.json()) as { tools: Array<{ name: string }> };
    expect(lowManifest.tools.some((t) => t.name === 'device_app_force_stop')).toBe(false);

    const highManifestRes = await request.get(
      `${BACKEND_URL}/api/tools/manifest?agent_id=device_agent&has_shizuku=true&permission_tier=high`,
      { headers: { Authorization: `Bearer ${BACKEND_API_KEY}` } }
    );
    expect(highManifestRes.ok()).toBe(true);
    const highManifest = (await highManifestRes.json()) as { tools: Array<{ name: string }> };
    expect(highManifest.tools.some((t) => t.name === 'device_app_force_stop')).toBe(true);

    await goTo(page, '/settings/device-agent');
    await expect(page.getByTestId('device-agent-plugin-card')).toBeVisible();
    await expect(page.getByTestId('device-agent-plugin-tier-badge')).toContainText('low');
    await expect(page.getByTestId('device-tool-card-device_screen_read')).toBeVisible();
    await expect(page.getByTestId('device-tool-card-device_call')).toBeVisible();

    await page.getByTestId('device-agent-plugin-action').click();
    await expect(page.getByTestId('device-agent-plugin-card')).toContainText('Installed');

    await page.getByTestId('device-agent-plugin-action').click();
    await expect(page.getByTestId('device-agent-plugin-card')).toContainText('Not installed');
  });
});
