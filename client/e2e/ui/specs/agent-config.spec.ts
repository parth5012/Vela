import { test, expect } from '@playwright/test';
import {
  BACKEND_API_KEY,
  BACKEND_URL,
  waitForControlHook,
  resetWorld,
  goTo,
  settingsState,
} from '../e2e';

test.describe('Agent Configuration Surface', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('renders model preset chips and switches active model', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    await goTo(page, '/settings/agent');

    await expect(page.getByText('Agent Prompt').first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'gemini-1.5-pro', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'claude-3-5-sonnet', exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'claude-3-5-sonnet', exact: true }).click();

    const state = await settingsState(page);
    expect(state.modelName).toBe('claude-3-5-sonnet');
  });

  test('adjusts model temperature via interactive stepper', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    await goTo(page, '/settings/agent');

    const initial = await settingsState(page);
    const initialTemp = initial.temperature ?? 0.7;

    await expect(page.getByText(/Temperature/i).first()).toBeVisible();

    // Click decrease button (−)
    await page.getByText('−').first().click();

    const updated = await settingsState(page);
    expect(updated.temperature).toBeLessThanOrEqual(initialTemp);
  });

  test('configures per-persona tool overlay and enforces allowed_tools ceiling (PLG-09)', async ({
    page,
    request,
  }) => {
    const authHeaders = { Authorization: `Bearer ${BACKEND_API_KEY}` };

    const initialRes = await request.get(`${BACKEND_URL}/api/personas/coder/tools`, {
      headers: authHeaders,
    });
    expect(initialRes.ok()).toBe(true);
    const initialBody = (await initialRes.json()) as {
      allowed_tools: string[];
      selected_tools: string[];
    };
    expect(initialBody.allowed_tools).toContain('run_python_code');

    // Undeclared and excluded tools are rejected by the backend ceiling.
    const undeclaredRes = await request.put(`${BACKEND_URL}/api/personas/coder/tools`, {
      headers: authHeaders,
      data: { selected_tools: ['gmail_send_email'] },
    });
    expect(undeclaredRes.status()).toBe(400);

    const excludedRes = await request.put(`${BACKEND_URL}/api/personas/coder/tools`, {
      headers: authHeaders,
      data: { selected_tools: ['webview_browser'] },
    });
    expect(excludedRes.status()).toBe(400);

    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);
    await goTo(page, '/settings/agent');

    const coderRow = page.getByTestId('agent-row-coder');
    await expect(coderRow).toBeVisible();
    await coderRow.click();

    const toggle = page.getByTestId('tool-toggle-coder-run_python_code');
    await expect(toggle).toBeVisible();
    await expect(toggle).toContainText('On');

    await toggle.click();
    await expect(toggle).toContainText('Off');

    const updatedRes = await request.get(`${BACKEND_URL}/api/personas/coder/tools`, {
      headers: authHeaders,
    });
    expect(updatedRes.ok()).toBe(true);
    const updatedBody = (await updatedRes.json()) as {
      selected_tools: string[];
      effective_tools: string[];
    };
    expect(updatedBody.selected_tools).not.toContain('run_python_code');
    expect(updatedBody.effective_tools).not.toContain('run_python_code');

    // Restore original tools to avoid leaking overlay state across specs.
    const restoreRes = await request.put(`${BACKEND_URL}/api/personas/coder/tools`, {
      headers: authHeaders,
      data: { selected_tools: initialBody.allowed_tools },
    });
    expect(restoreRes.ok()).toBe(true);
  });
});
