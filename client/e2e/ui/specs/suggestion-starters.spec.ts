/**
 * Suggestion starters: adding a starter updates the list.
 *
 * Native-boundary caveat: removing a starter goes through a native Alert
 * confirmation, which react-native-web does not render, so removal is covered
 * by the ADB harness instead.
 */
import { test, expect } from '@playwright/test';
import { goTo, waitForControlHook, resetWorld } from '../e2e';

test.describe('Suggestion starters', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('adding a starter updates the list', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);
    await goTo(page, '/settings/messaging');

    await expect(page.getByText(/Current Starters \(3\)/)).toBeVisible();

    await page.getByPlaceholder('e.g. Teach Concept').fill('QA Starter');
    await page.getByPlaceholder('What should Vela do?').fill('Summarize the last build log');
    await page.getByText('Add Starter', { exact: true }).last().click();

    await expect(page.getByText(/Current Starters \(4\)/)).toBeVisible();
    await expect(page.getByText('QA Starter')).toBeVisible();
  });
});
