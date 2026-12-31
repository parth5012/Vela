/**
 * Daily check-in surface.
 *
 * Two real, web-testable halves of the feature:
 *
 *   1. Entry lifecycle. The Journal screen is a read-only list, and the
 *      check-in write path is `POST /api/checkins` (the same endpoint the
 *      client's offline check-in queue flushes to). So the spec submits the
 *      check-in through that API, reopens Journal, asserts every detail field,
 *      then reloads the page: the in-browser SQLite shim is in-memory, so a
 *      surviving entry proves the backend merge path, not just React state.
 *
 *   2. Reminder schedule. Settings -> Daily Check-in edits the reminder
 *      time, weekdays, and mute switch. Saving writes AsyncStorage
 *      (localStorage on web); a reload proves the schedule settings survive.
 *
 * The E2E backend freezes its clock at 2026-01-01, so the dates below are
 * inside the Journal's 14-day window.
 */
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import {
  BACKEND_API_KEY,
  BACKEND_URL,
  appUrl,
  chatState,
  goTo,
  resetWorld,
  waitForControlHook,
} from '../e2e';

const TODAY = '2026-01-01';
const CHECKIN_SETTINGS_KEY = 'vela.checkin.settings';

async function postCheckin(
  request: APIRequestContext,
  conversationId: string,
  body: Record<string, unknown>,
): Promise<void> {
  const response = await request.post(`${BACKEND_URL}/api/checkins`, {
    headers: { Authorization: `Bearer ${BACKEND_API_KEY}` },
    data: { conversation_id: conversationId, ...body },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

/** Journal URL keeps the backend query param so a reload stays pointed at it. */
function journalUrl(): string {
  return `/journal?e2e_api_url=${encodeURIComponent(BACKEND_URL)}`;
}

async function openJournal(page: Page): Promise<void> {
  await goTo(page, journalUrl());
  await expect(page.getByText('Recent entries', { exact: true })).toBeVisible();
}

test.describe('Daily check-in', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('submitted check-in renders its detail in Journal and survives a reopen', async ({
    page,
    request,
  }) => {
    await page.goto(appUrl());
    await waitForControlHook(page);

    const threadId = (await chatState(page)).threadId;
    expect(threadId).toBeTruthy();

    await postCheckin(request, threadId!, {
      date: TODAY,
      mood: 4,
      energy: 3,
      win: 'Wrote the check-in spec',
      carrying: 'CI queue',
      note: 'Felt steady after the walk.',
    });

    await openJournal(page);

    // Every stored field renders on the entry card.
    await expect(page.getByText(TODAY, { exact: true })).toBeVisible();
    await expect(page.getByText('Win: Wrote the check-in spec', { exact: true })).toBeVisible();
    await expect(page.getByText('Carrying: CI queue', { exact: true })).toBeVisible();
    await expect(page.getByText('Felt steady after the walk.', { exact: true })).toBeVisible();

    // Pattern cards come from the real /api/checkins/summary endpoint.
    await expect(page.getByText('Patterns')).toBeVisible();
    await expect(page.getByText('4/5', { exact: true })).toBeVisible();
    await expect(page.getByText('3/5', { exact: true })).toBeVisible();
    await expect(page.getByText(/1 check-in\(s\) in the last 14 days/)).toBeVisible();

    // Reopen: in-memory SQLite is gone, so the entry can only come back from
    // the backend merge.
    await page.reload();
    await waitForControlHook(page);
    await expect(page.getByText('Recent entries', { exact: true })).toBeVisible();
    await expect(page.getByText('Win: Wrote the check-in spec', { exact: true })).toBeVisible();
    await expect(page.getByText('Carrying: CI queue', { exact: true })).toBeVisible();
    await expect(page.getByText('Felt steady after the walk.', { exact: true })).toBeVisible();
  });

  test('reminder time, weekday, and mute persist across install, config, reload, and uninstall', async ({
    page,
    request,
  }) => {
    await page.goto(appUrl());
    await waitForControlHook(page);

    // Start from defaults so the test is repeatable across local runs.
    await page.evaluate((key) => localStorage.removeItem(key), CHECKIN_SETTINGS_KEY);

    await goTo(page, '/settings/checkin');
    await expect(page.getByText('Daily Check-in').first()).toBeVisible();
    await expect(page.getByText('Daily Check-in plugin is not installed')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save schedule' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );

    const installRes = await request.post(`${BACKEND_URL}/api/plugins/installed`, {
      headers: { Authorization: `Bearer ${BACKEND_API_KEY}` },
      data: { plugin_id: 'vela-checkin' },
    });
    expect(installRes.ok(), await installRes.text()).toBe(true);

    await page.reload();
    await waitForControlHook(page);
    await expect(page.getByText('21:00')).toBeVisible();

    // 21:00 -> 23:00, then five minute steps -> 23:05.
    await page.getByLabel('Increase Hour').click();
    await page.getByLabel('Increase Hour').click();
    for (let i = 0; i < 5; i += 1) {
      await page.getByLabel('Increase Minute').click();
    }
    await expect(page.getByText('23:05')).toBeVisible();

    // Monday chip (unique single-letter label) and mute switch.
    const monday = page.getByRole('button', { name: 'M', exact: true });
    await monday.click();
    const mute = page.getByRole('switch', { name: 'Mute check-in reminders' });
    await mute.click();

    await page.getByRole('button', { name: 'Save schedule' }).click();

    // Saving is async: wait for the real persisted value, not a sleep.
    await expect
      .poll(() => page.evaluate((key) => localStorage.getItem(key), CHECKIN_SETTINGS_KEY))
      .toContain('"hour":23');
    await expect
      .poll(() => page.evaluate((key) => localStorage.getItem(key), CHECKIN_SETTINGS_KEY))
      .toContain('"muted":true');

    const configRes = await request.get(
      `${BACKEND_URL}/api/plugins/installed/vela-checkin/install-config`,
      { headers: { Authorization: `Bearer ${BACKEND_API_KEY}` } },
    );
    expect(configRes.ok(), await configRes.text()).toBe(true);
    expect((await configRes.json()).install_config).toEqual({
      hour: 23,
      minute: 5,
      weekdays: [2],
      muted: true,
    });

    await page.reload();
    await waitForControlHook(page);

    await expect(page.getByText('23:05')).toBeVisible();
    await expect(page.getByRole('switch', { name: 'Mute check-in reminders' })).toBeChecked();
    const stored = await page.evaluate((key) => localStorage.getItem(key), CHECKIN_SETTINGS_KEY);
    expect(stored).toContain('"weekdays":[2]');

    const uninstallRes = await request.delete(
      `${BACKEND_URL}/api/plugins/installed/vela-checkin`,
      { headers: { Authorization: `Bearer ${BACKEND_API_KEY}` } },
    );
    expect(uninstallRes.ok(), await uninstallRes.text()).toBe(true);
    const afterUninstall = await request.get(
      `${BACKEND_URL}/api/plugins/installed/vela-checkin/install-config`,
      { headers: { Authorization: `Bearer ${BACKEND_API_KEY}` } },
    );
    expect(afterUninstall.status()).toBe(404);
  });
});
