/**
 * Daily briefing interactions: section toggles and watch items round-trip
 * through the real `/api/briefing/*` routes and survive a reload, and the
 * history screen renders the seeded briefing rows with their section badges.
 */
import { test, expect } from '@playwright/test';
import { goTo, resetWorld, waitForControlHook } from '../e2e';

// The swarm assigns non-default ports per worktree, so derive the API origin
// from the same env the Playwright webServer uses (defaults match CI).
const BACKEND_URL =
  process.env.E2E_BACKEND_URL || `http://127.0.0.1:${process.env.E2E_BACKEND_PORT || 8123}`;
const SEED_URL = `/?e2e_seed=chat&e2e_api_url=${encodeURIComponent(BACKEND_URL)}`;

test.describe('Daily briefing', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('section toggle and watch item persist after reload', async ({ page }) => {
    await page.goto(SEED_URL);
    await waitForControlHook(page);

    const loaded = page.waitForResponse(
      (response) =>
        response.url().includes('/api/briefing/config') &&
        response.request().method() === 'GET',
    );
    await goTo(page, '/settings/briefing');
    expect((await loaded).ok()).toBe(true);

    const todayToggle = page.getByText(/Today Events \(On\)/).first();
    await expect(todayToggle).toBeVisible();
    await todayToggle.click();
    await expect(page.getByText(/Today Events \(Off\)/).first()).toBeVisible();
    // Untouched sections keep their value.
    await expect(page.getByText(/Inbox Triage \(On\)/).first()).toBeVisible();

    const watchInput = page.getByPlaceholder("e.g., Mom's birthday on Sept 12");
    await watchInput.fill('Quarterly tax deadline');
    await page.getByText('Add', { exact: true }).first().click();
    await expect(page.getByText('Quarterly tax deadline').first()).toBeVisible();

    const saved = page.waitForResponse(
      (response) =>
        response.url().includes('/api/briefing/config') &&
        response.request().method() === 'PUT',
    );
    await page.getByLabel('Save Settings').click();
    expect((await saved).ok()).toBe(true);

    // Fresh load: the values now come from the backend, not component state.
    // (A plain reload would drop the e2e query params after in-app navigation.)
    await page.goto(SEED_URL);
    await waitForControlHook(page);
    const reloaded = page.waitForResponse(
      (response) =>
        response.url().includes('/api/briefing/config') &&
        response.request().method() === 'GET',
    );
    await goTo(page, '/settings/briefing');
    expect((await reloaded).ok()).toBe(true);

    await expect(page.getByText(/Today Events \(Off\)/).first()).toBeVisible();
    await expect(page.getByText('Quarterly tax deadline').first()).toBeVisible();
  });

  test('deleting a watch item persists', async ({ page }) => {
    await page.goto(SEED_URL);
    await waitForControlHook(page);
    const loaded = page.waitForResponse(
      (response) =>
        response.url().includes('/api/briefing/config') &&
        response.request().method() === 'GET',
    );
    await goTo(page, '/settings/briefing');
    expect((await loaded).ok()).toBe(true);

    const watchInput = page.getByPlaceholder("e.g., Mom's birthday on Sept 12");
    await watchInput.fill('Renew passport');
    await page.getByText('Add', { exact: true }).first().click();
    await expect(page.getByText('Renew passport').first()).toBeVisible();

    const deleted = page.waitForResponse(
      (response) =>
        response.url().includes('/api/briefings/watch/') &&
        response.request().method() === 'DELETE',
    );
    await page.getByText('Delete', { exact: true }).first().click();
    expect((await deleted).ok()).toBe(true);
    await expect(page.getByText('Renew passport')).toHaveCount(0);

    await page.goto(SEED_URL);
    await waitForControlHook(page);
    await goTo(page, '/settings/briefing');
    await expect(page.getByText('Renew passport')).toHaveCount(0);
    await expect(page.getByText('No watch items saved yet.').first()).toBeVisible();
  });

  test('history list renders seeded briefings with section badges', async ({ page }) => {
    await page.goto(SEED_URL);
    await waitForControlHook(page);
    await goTo(page, '/settings/briefing');

    await page.getByText('📜 View Past Briefings').click();

    await expect(page.getByText('2026-01-01').first()).toBeVisible();
    await expect(
      page.getByText('E2E seeded briefing: inbox clear, 2 meetings, radar calm.'),
    ).toBeVisible();
    // sections_json is {today, inbox} for the seeded row: two badges, no radar.
    await expect(page.getByText('Today', { exact: true })).toBeVisible();
    await expect(page.getByText('Inbox', { exact: true })).toBeVisible();
    await expect(page.getByText('Radar', { exact: true })).toHaveCount(0);
  });
});
