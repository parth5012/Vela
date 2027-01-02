/**
 * Settings > Permissions hub (B03 — web UI surface).
 *
 * Native-boundary caveat: runtime OS permission grant dialogs (notifications,
 * camera, microphone, phone, contacts, background) and Android Accessibility /
 * Shizuku service binding cannot be granted on Expo web and remain ADB-lane-only
 * (`client/e2e/runner.sh`). This spec verifies the web UI surface: cards, status
 * pills, rationale & accessible controls, Accessibility Guide modal open/close,
 * Floating Overlay switches, and Reset Agent Tiers confirmation & persistence.
 */
import { test, expect } from '@playwright/test';
import {
  configState,
  goTo,
  resetWorld,
  waitForControlHook,
} from '../e2e';

const EXPECTED_PERMISSIONS = [
  {
    label: 'Notifications',
    description: 'Task completion alerts',
    rationale: 'Vela uses notifications only to alert you when background tasks complete. No marketing or tracking.',
  },
  {
    label: 'Camera',
    description: 'Vision tasks and screenshots',
    rationale: 'Camera access is only used when you explicitly start a vision task. Nothing is captured without your action.',
  },
  {
    label: 'Microphone',
    description: 'Voice input',
    rationale: 'Microphone access is only used for voice input you initiate. Audio never leaves your device without consent.',
  },
  {
    label: 'Storage',
    description: 'File imports',
    rationale: 'Storage access lets Vela import files you pick. Vela never scans your files automatically.',
  },
  {
    label: 'Accessibility',
    description: 'Device automation',
    rationale: 'Accessibility lets Vela read screen content to automate tasks you approve. You can revoke this anytime in Settings.',
  },
  {
    label: 'Background',
    description: 'Complete tasks in background',
    rationale: 'Background permission allows Vela to finish tasks after you leave the app. No continuous tracking.',
  },
  {
    label: 'Phone Calls',
    description: 'Direct phone calling (CALL_PHONE)',
    rationale: 'Phone access allows Vela to initiate phone calls directly when you approve. No calls are placed without your confirmation.',
  },
  {
    label: 'Contacts',
    description: 'Read and search contacts (READ_CONTACTS)',
    rationale: 'Contacts access allows Vela to search and read device contacts to address messages or calls you approve.',
  },
];

test.describe('Settings > Permissions Hub (Web UI)', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('renders all permission cards, status pills, rationales, and accessible manage controls', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    await goTo(page, '/settings/permissions');

    await expect(page.getByText('App Permissions', { exact: true })).toBeVisible();

    for (const perm of EXPECTED_PERMISSIONS) {
      await expect(page.getByText(perm.label, { exact: true })).toBeVisible();
      await expect(page.getByText(perm.description, { exact: true })).toBeVisible();
      await expect(page.getByText(perm.rationale, { exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: `Manage ${perm.label} permission` })).toBeVisible();
    }

    // Storage is scoped/granted on web while native-only OS permissions remain Not set / Denied.
    await expect(page.getByText('Granted', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Not set', { exact: true }).first()).toBeVisible();

    await expect(page.getByRole('button', { name: 'Grant All Required' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reset Agent Tiers' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Open Device Agent permissions' })).toBeVisible();
  });

  test('opens and closes Accessibility Guide modal cleanly', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    await goTo(page, '/settings/permissions');

    const manageAccessibility = page.getByRole('button', { name: 'Manage Accessibility permission' });
    await manageAccessibility.click();

    await expect(page.getByText('Enable Accessibility', { exact: true })).toBeVisible();
    await expect(page.getByText('Follow these 4 steps to let Vela automate tasks for you.')).toBeVisible();
    await expect(page.getByText('Open Settings', { exact: true })).toBeVisible();
    await expect(page.getByText('Go to Accessibility', { exact: true })).toBeVisible();
    await expect(page.getByText('Find Vela', { exact: true })).toBeVisible();
    await expect(page.getByText('Enable', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Open Accessibility settings' })).toBeVisible();

    // Close via top-right close button.
    await page.getByRole('button', { name: 'Close guide' }).click();
    await expect(page.getByText('Enable Accessibility', { exact: true })).toBeHidden();

    // Reopen and close via Dismiss control.
    await manageAccessibility.click();
    await expect(page.getByText('Enable Accessibility', { exact: true })).toBeVisible();
    await page.getByText('Dismiss', { exact: true }).click();
    await expect(page.getByText('Enable Accessibility', { exact: true })).toBeHidden();
  });

  test('toggles Floating Overlay switches and resets Device Agent safety tiers on web', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    await goTo(page, '/settings/permissions');

    // Floating Overlay starts disabled; enabling reveals sub-toggles and persists in config store.
    await expect(page.getByText('Disabled', { exact: true })).toBeVisible();
    expect((await configState(page)).floatingOverlay?.enabled).toBe(false);

    const bubbleToggle = page.getByRole('switch', { name: 'Toggle floating chat bubble' });
    await bubbleToggle.click();
    await expect(page.getByText('Active (In-app Quick Chat bubble)')).toBeVisible();
    await expect
      .poll(async () => (await configState(page)).floatingOverlay?.enabled)
      .toBe(true);

    const voiceToggle = page.getByRole('switch', { name: 'Toggle voice input in floating overlay' });
    const imagesToggle = page.getByRole('switch', { name: 'Toggle image attachments in floating overlay' });
    await expect(voiceToggle).toBeVisible();
    await expect(imagesToggle).toBeVisible();

    await voiceToggle.click();
    await imagesToggle.click();
    await expect
      .poll(async () => {
        const fo = (await configState(page)).floatingOverlay;
        return { voice: fo?.enableVoice, images: fo?.enableImages };
      })
      .toEqual({ voice: false, images: false });

    await page.getByRole('button', { name: 'Reset floating overlay position to default' }).click();
    const afterResetPos = (await configState(page)).floatingOverlay;
    expect(afterResetPos?.dockSide).toBe('right');
    expect(afterResetPos?.dockY).toBe(200);

    // Navigate to Device Agent permissions, mutate a safety tier, then test Reset Agent Tiers.
    await page.getByRole('button', { name: 'Open Device Agent permissions' }).click();
    await expect(page.getByText('Read Screen Content', { exact: true })).toBeVisible();

    // Scope to the Read Screen Content card to avoid clicking an unrelated
    // "Blocked" pill (order-dependent) elsewhere on the screen.
    const screenReadCard = page.getByText('Read Screen Content', { exact: true }).locator('xpath=..');
    await screenReadCard.getByText('Blocked', { exact: true }).click();

    await expect
      .poll(async () => (await configState(page)).deviceAgentPermissions?.screen_read)
      .toBe('deny');

    await goTo(page, '/settings/permissions');
    const resetTiersBtn = page.getByRole('button', { name: 'Reset Agent Tiers' });

    // Dismissing confirmation keeps the customized tier.
    page.once('dialog', (dialog) => dialog.dismiss());
    await resetTiersBtn.click();
    expect((await configState(page)).deviceAgentPermissions?.screen_read).toBe('deny');

    // Accepting confirmation resets all Device Agent tiers back to canonical defaults.
    page.once('dialog', (dialog) => dialog.accept());
    await resetTiersBtn.click();
    await expect
      .poll(async () => {
        const perms = (await configState(page)).deviceAgentPermissions;
        return {
          screen_read: perms?.screen_read,
          swipe: perms?.swipe,
          type: perms?.type,
          tap: perms?.tap,
          contacts: perms?.contacts,
          root_shizuku: perms?.root_shizuku,
        };
      })
      .toEqual({
        screen_read: 'auto',
        swipe: 'confirm',
        type: 'confirm',
        tap: 'confirm',
        contacts: 'auto',
        root_shizuku: 'deny',
      });
  });
});
