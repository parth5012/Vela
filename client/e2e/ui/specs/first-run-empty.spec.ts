/**
 * First-run empty states: every data screen must explain itself and offer a
 * primary action instead of rendering blank.
 */
import { test, expect } from '@playwright/test';
import { goTo, waitForControlHook, resetWorld } from '../e2e';

test.describe('First-run empty states', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('tasks, journal, and gallery explain themselves when empty', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    await goTo(page, '/tasks');
    await expect(page.getByText('No Scheduled Tasks')).toBeVisible();
    await expect(page.getByText('Add New Task', { exact: true })).toBeVisible();

    await goTo(page, '/journal');
    await expect(page.getByText(/No check-ins yet/)).toBeVisible();

    await goTo(page, '/gallery');
    await expect(page.getByText('No generated images yet')).toBeVisible();
  });
});
