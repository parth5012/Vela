/**
 * Briefing history screen states (gap coverage).
 *
 * Covers missing deterministic states not exercised by existing specs:
 * - rendered seeded record content (default seed row, badges, summary)
 * - empty state (no briefing rows)
 * - failed-load error path (real backend 401) recovers to safe empty fallback
 *
 * Uses existing e2e control APIs/fixtures only. No sleeps, no external network.
 */
import { test, expect } from '@playwright/test';
import {
  BACKEND_URL,
  goTo,
  resetWorld,
  seedSettings,
  waitForControlHook,
} from '../e2e';

const SEED_URL = `/?e2e_seed=chat&e2e_api_url=${encodeURIComponent(BACKEND_URL)}`;

test.describe('Briefing history screen states', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('renders seeded briefing record content and section badges', async ({ page }) => {
    await page.goto(SEED_URL);
    await waitForControlHook(page);

    const loaded = page.waitForResponse(
      (response) =>
        response.url().includes('/api/briefings?days=14') &&
        response.request().method() === 'GET' &&
        response.status() === 200,
    );
    await goTo(page, '/briefing');
    expect((await loaded).ok()).toBe(true);

    // Seeded default record (from e2e server seed) renders content + badges.
    await expect(page.getByText('2026-01-01').first()).toBeVisible();
    await expect(
      page.getByText('E2E seeded briefing: inbox clear, 2 meetings, radar calm.'),
    ).toBeVisible();
    await expect(page.getByText('Today', { exact: true })).toBeVisible();
    await expect(page.getByText('Inbox', { exact: true })).toBeVisible();
    await expect(page.getByText('Radar', { exact: true })).toHaveCount(0);
    await expect(page.getByText('No Briefings Found')).toHaveCount(0);
  });

  test('shows empty state when briefing history has no records', async ({ page, request }) => {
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
    await expect(page.getByText('Briefing Settings')).toBeVisible();
    await expect(
      page.getByText('E2E seeded briefing: inbox clear, 2 meetings, radar calm.'),
    ).toHaveCount(0);
  });

  test('failed history fetch (real 401) falls back safely to empty state', async ({ page }) => {
    await page.goto(SEED_URL);
    await waitForControlHook(page);

    // Wrong key causes a real backend 401 (not a mocked fetch). The screen
    // must handle the non-ok response without crashing and settle to fallback UI.
    await seedSettings(page, { apiUrl: BACKEND_URL, apiKey: 'wrong-e2e-key' });

    const failed = page.waitForResponse(
      (response) =>
        response.url().includes('/api/briefings?days=14') &&
        response.request().method() === 'GET',
    );
    await goTo(page, '/briefing');
    expect((await failed).status()).toBe(401);

    await expect(page.getByText('No Briefings Found')).toBeVisible();
    await expect(
      page.getByText('Your daily morning briefings will appear here once delivered.'),
    ).toBeVisible();
    // No leaked seeded record content; screen remains navigable.
    await expect(
      page.getByText('E2E seeded briefing: inbox clear, 2 meetings, radar calm.'),
    ).toHaveCount(0);
    await expect(page.getByText('Loading briefing history...')).toHaveCount(0);
  });
});
