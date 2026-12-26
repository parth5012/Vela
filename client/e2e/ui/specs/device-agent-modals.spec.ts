/**
 * Device Agent safety modals & persistent tier controls (web state).
 *
 * Distinct from `device-agent.spec.ts` (headings + single click) and
 * `device-agent-permissions.spec.ts` (in-memory tier mutation without reload).
 *
 * Native-boundary caveat: real Android Accessibility Service status, Shizuku
 * commands, overlay permission intents, hardware volume-key abort, and JNI
 * screen-tree capture require an Android device and remain ADB-lane-only
 * (`client/e2e/runner.sh`). This spec proves all web-observable modal flows,
 * simulated fallback rendering, password masking, kill-switch latch/reset,
 * ephemeral session history, and AsyncStorage persistence of permission tiers.
 */
import { test, expect } from '@playwright/test';
import { configState, goTo, resetWorld, waitForControlHook } from '../e2e';

test.describe('Device Agent safety modals & persistence', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('exercises Accessibility Service setup modal steps and dismiss reset', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);
    await goTo(page, '/settings/device-agent');

    await page.getByLabel('Launch Accessibility Service setup flow').click();

    // Step 1: explainer + privacy guarantee
    await expect(page.getByText('Step 1 of 3 • Device Agent Permission Flow')).toBeVisible();
    await expect(page.getByText('🔒 Strict Privacy Guarantee')).toBeVisible();

    // Advance to Step 2
    await page.getByLabel('Open Android Accessibility Settings').click();
    await expect(page.getByText('Step 2 of 3 • Device Agent Permission Flow')).toBeVisible();
    await expect(page.getByText('💡 Android 13+ Sideload Notice:')).toBeVisible();
    await expect(page.getByLabel('Check permission status again')).toBeVisible();

    // Dismiss closes modal and resets back to step 1 on next open
    await page.getByLabel('Cancel accessibility setup').click();
    await expect(page.getByText('Step 2 of 3 • Device Agent Permission Flow')).toBeHidden();

    await page.getByLabel('Launch Accessibility Service setup flow').click();
    await expect(page.getByText('Step 1 of 3 • Device Agent Permission Flow')).toBeVisible();
    await page.getByLabel('Cancel accessibility setup').click();
  });

  test('opens Screen Mirror modal with simulated fallback, password masking, node inspection, and refresh', async ({
    page,
  }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);
    await goTo(page, '/settings/device-agent');

    await page.getByLabel('Inspect screen mirror').click();

    await expect(page.getByText('📱 Screen Mirror')).toBeVisible();
    await expect(page.getByText('Simulated Fallback')).toBeVisible();
    await expect(page.getByText(/Read-Only: Password fields masked/)).toBeVisible();
    await expect(page.getByText(/Demo Preview:/)).toBeVisible();

    // Sensitive password field value must never leak into the rendered DOM tree.
    await expect(page.getByLabel('DOM Node password_field, type input')).toBeVisible();
    await expect(page.getByText('secret_pass_123')).toHaveCount(0);
    await expect(page.getByText(/••••••••/)).toBeVisible();

    // Inspect a clickable button node.
    await page.getByLabel('DOM Node confirm_btn, type button').click();
    await expect(page.getByText(/Selected:\s*confirm_btn/)).toBeVisible();
    await expect(page.getByText(/Clickable: Yes/)).toBeVisible();

    // Refresh clears the selection while keeping the hierarchy populated.
    await page.getByLabel('Refresh screen hierarchy').click();
    await expect(page.getByText(/Selected:\s*confirm_btn/)).toBeHidden();
    await expect(page.getByLabel('DOM Node confirm_btn, type button')).toBeVisible();

    await page.getByLabel('Close screen mirror modal').click();
    await expect(page.getByText('📱 Screen Mirror')).toBeHidden();
  });

  test('triggers kill switch via floating STOP button, inspects/clears history, and resets kill switch', async ({
    page,
  }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);
    await goTo(page, '/settings/device-agent');

    // Empty session history initially.
    await page.getByLabel('View session action history').click();
    await expect(page.getByText('📜 Session Action History')).toBeVisible();
    await expect(page.getByText(/0 events/)).toBeVisible();
    await expect(page.getByText('No actions executed in this session yet.')).toBeVisible();
    await page.getByLabel('Done viewing history').click();

    // Start simulated active session -> floating STOP button appears globally.
    const simulateBtn = page.getByLabel('Simulate active session to test floating stop button');
    await simulateBtn.click();
    await expect(page.getByLabel('Stop test automation session')).toBeVisible();
    const floatingStop = page.getByLabel('Emergency Stop Device Agent');
    await expect(floatingStop).toBeVisible();
    await expect(page.getByText('test_tap', { exact: true })).toBeVisible();

    // Trigger kill switch using the floating STOP button.
    await floatingStop.click();
    await expect(page.getByText('⏹ Agent stopped by user')).toBeVisible();

    // Kill switch latches: simulate button is disabled until re-armed.
    const latchedBtn = page.getByLabel('Kill switch active. Re-arm below before starting new session.');
    await expect(latchedBtn).toBeDisabled();
    const resetBtn = page.getByLabel('Reset emergency stop and re-arm automation');
    await expect(resetBtn).toBeVisible();

    // Session Action History records the floating_button abort event.
    await page.getByLabel('View session action history').click();
    await expect(page.getByText(/1 events/)).toBeVisible();
    await expect(page.getByText('simulated', { exact: true })).toBeVisible();
    await expect(
      page.getByText('[Aborted by User] Emergency kill switch triggered via floating_button'),
    ).toBeVisible();

    // Clear History empties the sheet.
    await page.getByLabel('Clear session action history').click();
    await expect(page.getByText(/0 events/)).toBeVisible();
    await expect(page.getByText('No actions executed in this session yet.')).toBeVisible();
    await page.getByLabel('Done viewing history').click();

    // Resetting re-arms the kill switch and re-enables session simulation.
    await resetBtn.click();
    await expect(resetBtn).toBeHidden();
    await expect(page.getByLabel('Simulate active session to test floating stop button')).toBeEnabled();
  });

  test('persists Auto/Ask/Blocked tier changes across reload and renders web sideload guidance', async ({
    page,
  }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);
    await goTo(page, '/settings/device-agent');

    // Web renders manual fallback guidance for overlay permissions + SMS guard notice.
    await expect(
      page.getByText(/Manual setup required \(native shortcut unavailable in this build\)/),
    ).toBeVisible();
    await expect(page.getByText('SMS Communication Guard')).toBeVisible();

    // Helper: click a tier pill inside the specific action card identified by its label.
    const setTierForAction = async (actionLabel: string, tierLabel: 'Auto' | 'Ask' | 'Blocked') => {
      const card = page.getByText(actionLabel, { exact: true }).locator('xpath=..');
      await card.getByText(tierLabel, { exact: true }).click();
    };

    // Change one action in each risk band away from its default.
    await setTierForAction('Read Screen Content', 'Blocked'); // default: auto -> deny
    await setTierForAction('Send Communications', 'Auto'); // default: confirm -> auto
    await setTierForAction('Root & Shizuku Operations', 'Ask'); // default: deny -> confirm

    await expect
      .poll(async () => {
        const p = (await configState(page)).deviceAgentPermissions;
        return { screen_read: p.screen_read, send_communication: p.send_communication, root_shizuku: p.root_shizuku };
      })
      .toEqual({ screen_read: 'deny', send_communication: 'auto', root_shizuku: 'confirm' });

    // Reload page and verify all three tier changes persisted in AsyncStorage.
    await page.reload();
    await waitForControlHook(page);

    await expect
      .poll(async () => {
        const p = (await configState(page)).deviceAgentPermissions;
        return { screen_read: p.screen_read, send_communication: p.send_communication, root_shizuku: p.root_shizuku };
      })
      .toEqual({ screen_read: 'deny', send_communication: 'auto', root_shizuku: 'confirm' });
  });
});
