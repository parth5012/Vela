/**
 * Onboarding feature tour and local-model step (backlog B21).
 *
 * Replays onboarding from Settings (the only recovery path for a bad setup),
 * opens and closes the local-model step, and walks every feature-tour card
 * instead of skipping the tour.
 */
import { test, expect, type Page } from '@playwright/test';
import {
  COMPOSER,
  configState,
  goTo,
  resetWorld,
  waitForControlHook,
} from '../e2e';

async function startOnboardingReplay(page: Page): Promise<void> {
  await page.goto('/?e2e_seed=chat');
  await waitForControlHook(page);

  await goTo(page, '/settings');
  await page.getByText('Replay Onboarding').first().click();
  await expect(page.getByText('Welcome to Vela').first()).toBeVisible();
  await page.getByText('Get started').click();
  await expect(page.getByText('Current connection').first()).toBeVisible();
}

test.describe('Onboarding replay: feature tour and local model step', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('opens/closes the local-model step and walks every tour card', async ({ page }) => {
    await startOnboardingReplay(page);

    // Keep the saved connection to reach the local-model step.
    await page.getByLabel('Keep current connection and continue').click();
    await expect(page.getByText('Step 3 of 5').first()).toBeVisible();
    await expect(page.getByText('CHOOSE A LOCAL MODEL')).toBeVisible();
    await expect(page.getByLabel('Select SmolLM 135M')).toBeVisible();

    const continueToTour = page.getByLabel('Continue to feature tour');
    await expect(continueToTour).not.toHaveAttribute('aria-disabled', 'true');

    // Close the step (back to connection setup)...
    await page.getByLabel('Back to connection setup').click();
    await expect(page.getByText('Connect Your Assistant').first()).toBeVisible();

    // ...and open it again.
    await page.getByLabel('Keep current connection and continue').click();
    await expect(page.getByText('CHOOSE A LOCAL MODEL')).toBeVisible();

    await page.getByLabel('Continue to feature tour').click();

    // Walk all four cards instead of skipping the tour.
    await expect(page.getByText('Feature Tour', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Card 1 of 4')).toBeVisible();
    await page.getByLabel('Next feature card').click();
    await expect(page.getByText('Card 2 of 4')).toBeVisible();
    await page.getByLabel('Next feature card').click();
    await expect(page.getByText('Card 3 of 4')).toBeVisible();
    await page.getByLabel('Next feature card').click();
    await expect(page.getByText('Card 4 of 4')).toBeVisible();
    await page.getByLabel('Got it').click();

    await expect(page.getByText('Onboarding Replay Complete').first()).toBeVisible();
    await page.getByLabel('Finish replay').click();

    await expect(page.getByPlaceholder(COMPOSER)).toBeVisible();
    const config = await configState(page);
    expect(config.isConfigured).toBe(true);
    expect(config.hasCompletedOnboarding).toBe(true);
    expect(config.hasApiKey).toBe(true);
  });

  test('skipping a single tour card shrinks the deck and advances to the next card', async ({ page }) => {
    await startOnboardingReplay(page);

    await page.getByLabel('Keep current connection and continue').click();
    await page.getByLabel('Continue to feature tour').click();

    await expect(page.getByText('Card 1 of 4')).toBeVisible();
    // Skip the first card while it is active: the deck shrinks to three and
    // the next card takes its place.
    await page.getByLabel('Skip Streaming AI Chat').click();
    await expect(page.getByText('Card 1 of 3')).toBeVisible();
    await expect(page.getByLabel('Skip On-Device Local AI')).toBeVisible();

    await page.getByLabel('Skip feature tour').click();
    await expect(page.getByText('Onboarding Replay Complete').first()).toBeVisible();
  });
});
