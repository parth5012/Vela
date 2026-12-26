/**
 * Sync and health badges (backlog B23).
 *
 * HealthIndicator is a re-export of SyncStatusIndicator, so there is exactly
 * one mounted instance in the drawer header; this spec drives it through the
 * `seedOffline` seam and asserts every user-visible state:
 *
 *   online -> offline -> offline + queued -> syncing -> online/drained
 *
 * QueueBadge is asserted alongside it (count text, hidden at zero, disabled
 * while a flush is in flight), plus the error state as an edge case.
 */
import { test, expect } from '@playwright/test';
import {
  offlineState,
  resetWorld,
  seedOffline,
  waitForControlHook,
} from '../e2e';

const OFFLINE_BANNER =
  "You're offline. Changes are saved locally and will sync when reconnected.";

test.describe('Sync and health indicators', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('drives online, offline, queued and syncing states', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    // Online with an empty queue: badge is not mounted at all.
    await seedOffline(page, {
      isOnline: true,
      isBackendReachable: true,
      pendingQueueCount: 0,
      syncState: 'online',
    });
    await expect(page.getByLabel('Sync status: online')).toBeVisible();
    await expect(page.getByTestId('queue-badge')).not.toBeVisible();

    // Offline: indicator flips and the offline banner explains the policy.
    await seedOffline(page, { isOnline: false });
    await expect(page.getByLabel('Sync status: offline')).toBeVisible();
    await expect(page.getByText(OFFLINE_BANNER)).toBeVisible();

    // Queued work is reported by both the indicator label and the badge.
    await seedOffline(page, { pendingQueueCount: 2 });
    await expect(page.getByLabel('Sync status: offline, 2 pending')).toBeVisible();
    await expect(page.getByTestId('queue-badge')).toContainText('2 queued');

    // Syncing: label switches, spinner replaces the dot, badge is disabled.
    await seedOffline(page, {
      isOnline: true,
      isBackendReachable: true,
      syncState: 'syncing',
    });
    await expect(page.getByLabel('Sync status: syncing, 2 pending')).toBeVisible();
    await expect(page.getByText('Sync', { exact: true })).toBeVisible();
    await expect(page.getByTestId('queue-badge')).toHaveAttribute('aria-disabled', 'true');

    // Drained and back online: everything returns to rest.
    await seedOffline(page, { syncState: 'online', pendingQueueCount: 0 });
    await expect(page.getByLabel('Sync status: online')).toBeVisible();
    await expect(page.getByTestId('queue-badge')).not.toBeVisible();
    await expect(page.getByText(OFFLINE_BANNER)).not.toBeVisible();
  });

  test('reports an error state without dropping the queued items', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    await seedOffline(page, {
      isOnline: true,
      isBackendReachable: true,
      pendingQueueCount: 1,
      syncState: 'error',
    });

    await expect(page.getByLabel('Sync status: error, 1 pending')).toBeVisible();
    await expect(page.getByTestId('queue-badge')).toContainText('1 queued');

    const state = await offlineState(page);
    expect(state.syncState).toBe('error');
    expect(state.pendingQueueCount).toBe(1);
  });
});
