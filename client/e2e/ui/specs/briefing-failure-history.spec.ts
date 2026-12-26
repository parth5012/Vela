/**
 * Briefing failure and history states (backlog B19).
 *
 * Complements `briefing.spec.ts` (settings rendering) and the happy-path
 * briefing spec owned by another swarm thread. Here:
 *   - a real failed save: the client is given a wrong API key, so the actual
 *     `PUT /api/briefing/config` on the FastAPI backend answers 401;
 *   - the history screen with zero briefing rows.
 *
 * `Alert.alert` is a no-op in react-native-web, so the E2E loader records the
 * calls and `recordedAlerts()` is the error surface assertion.
 */
import { test, expect } from '@playwright/test';
import {
  BACKEND_API_KEY,
  goTo,
  recordedAlerts,
  resetWorld,
  seedSettings,
  waitForControlHook,
} from '../e2e';

// The swarm assigns non-default ports per worktree, so derive the API origin
// from the same environment the Playwright webServer uses.
const BACKEND_URL =
  process.env.E2E_BACKEND_URL || `http://127.0.0.1:${process.env.E2E_BACKEND_PORT || 8123}`;
const SEED_URL = `/?e2e_seed=chat&e2e_api_url=${encodeURIComponent(BACKEND_URL)}`;
const AUTH = { Authorization: `Bearer ${BACKEND_API_KEY}` };

test.describe('Briefing failure and history states', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('a failed config save reports an error and leaves server config unchanged', async ({
    page,
    request,
  }) => {
    await page.goto(SEED_URL);
    await waitForControlHook(page);

    // A wrong key is real client config, not a mocked fetch: the backend
    // rejects the next PUT with 401.
    await seedSettings(page, { apiUrl: BACKEND_URL, apiKey: 'wrong-e2e-key' });

    await goTo(page, '/settings/briefing');
    const timeInput = page.getByPlaceholder('07:00');
    await expect(timeInput).toBeVisible();
    await timeInput.fill('09:45');

    const failedSave = page.waitForResponse(
      (response) =>
        response.url().includes('/api/briefing/config') &&
        response.request().method() === 'PUT',
    );
    await page.getByLabel('Save Settings').click();
    expect((await failedSave).status()).toBe(401);

    // Error surface: the app says the save failed instead of claiming success.
    await expect
      .poll(async () => (await recordedAlerts(page)).map((alert) => alert.title))
      .toContain('Save Failed');
    const saveAlert = (await recordedAlerts(page)).find((alert) => alert.title === 'Save Failed');
    expect(saveAlert?.message).toBe('Could not update briefing settings.');

    // And nothing was written: the server still has the default delivery time.
    const serverConfig = await request.get(`${BACKEND_URL}/api/briefing/config`, {
      headers: AUTH,
    });
    expect(serverConfig.ok()).toBe(true);
    expect((await serverConfig.json()).time).not.toBe('09:45');

    // The save control recovers (no stuck "Saving..." state).
    await expect(page.getByLabel('Save Settings')).toBeVisible();
  });

  test('history screen shows the empty state when no briefings exist', async ({ page, request }) => {
    const fixture = await request.post(`${BACKEND_URL}/_e2e/fixture`, {
      data: { name: 'empty_briefing_history' },
    });
    expect(fixture.ok()).toBe(true);

    await page.goto(SEED_URL);
    await waitForControlHook(page);
    await goTo(page, '/briefing');

    await expect(page.getByText('No Briefings Found')).toBeVisible();
    await expect(
      page.getByText('Your daily morning briefings will appear here once delivered.'),
    ).toBeVisible();
    // The empty state offers the way out, not a dead end.
    await expect(page.getByText('Briefing Settings')).toBeVisible();
  });
});
