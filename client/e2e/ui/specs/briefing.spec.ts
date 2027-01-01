import { test, expect } from '@playwright/test';
import { appUrl, goTo, resetWorld, waitForControlHook } from '../e2e';

test.describe('Daily Morning Briefing & History', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('renders briefing settings sections and weekdays configuration', async ({ page }) => {
    await page.goto(appUrl('chat'));
    await waitForControlHook(page);

    const configLoaded = page.waitForResponse(
      (response) =>
        response.url().includes('/api/briefing/config') &&
        response.request().method() === 'GET',
    );
    await goTo(page, '/settings/briefing');
    expect((await configLoaded).ok()).toBe(true);

    await expect(page.getByText('Daily Briefing').first()).toBeVisible();
    await expect(page.getByText('Briefing Preferences').first()).toBeVisible();
    await expect(page.getByText('Briefing Sections').first()).toBeVisible();
    await expect(page.getByText(/Today Events/i).first()).toBeVisible();
    await expect(page.getByText(/Inbox Triage/i).first()).toBeVisible();
    await expect(page.getByText(/Radar Watch/i).first()).toBeVisible();
  });

  test('adds custom watch alert item and saves', async ({ page }) => {
    await page.goto(appUrl('chat'));
    await waitForControlHook(page);

    const configLoaded = page.waitForResponse(
      (response) =>
        response.url().includes('/api/briefing/config') &&
        response.request().method() === 'GET',
    );
    await goTo(page, '/settings/briefing');
    expect((await configLoaded).ok()).toBe(true);

    const watchInput = page.getByPlaceholder("e.g., Mom's birthday on Sept 12");
    await expect(watchInput).toBeVisible();
    await watchInput.fill('Release candidate v1.0 deployment');

    const watchAdded = page.waitForResponse(
      (response) =>
        response.url().includes('/api/briefings/watch') &&
        response.request().method() === 'POST',
    );
    await page.getByText('Add', { exact: true }).first().click();
    expect((await watchAdded).ok()).toBe(true);

    await expect(page.getByText('Release candidate v1.0 deployment').first()).toBeVisible();
  });

  test('navigates to briefing history records screen', async ({ page }) => {
    await page.goto(appUrl('chat'));
    await waitForControlHook(page);

    const configLoaded = page.waitForResponse(
      (response) =>
        response.url().includes('/api/briefing/config') &&
        response.request().method() === 'GET',
    );
    await goTo(page, '/settings/briefing');
    expect((await configLoaded).ok()).toBe(true);

    const historyBtn = page.getByText('📜 View Past Briefings').first();
    await expect(historyBtn).toBeVisible();
    const historyLoaded = page.waitForResponse(
      (response) =>
        response.url().includes('/api/briefings') &&
        response.request().method() === 'GET',
    );
    await historyBtn.click();
    expect((await historyLoaded).ok()).toBe(true);

    await expect(page.getByText('No Briefings Found')).toHaveCount(0);
    await expect(page.getByText('E2E seeded briefing: inbox clear, 2 meetings, radar calm.').first()).toBeVisible();
  });
});
