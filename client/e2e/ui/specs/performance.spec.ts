import { test, expect } from '@playwright/test';
import {
  COMPOSER,
  waitForControlHook,
  resetWorld,
  goTo,
  configState,
  metricsState,
  persistedTurnMetrics,
  resetMetrics,
  flushMetrics,
  scriptBackend,
  waitForIdle,
} from '../e2e';
import { METRIC_NAMES } from '../../../utils/metricsCatalog';

test.describe('Performance & Diagnostics UI', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('renders honest empty state when reset and updates after scripted chat turn', async ({ page, request }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);
    await expect(page.getByLabel(/Performance overlay/)).not.toBeVisible();

    await goTo(page, '/settings');
    await page.getByText('Performance & Diagnostics').first().click();

    await expect(page.getByText('Status', { exact: true })).toBeVisible();

    await resetMetrics(page);
    await page.getByLabel('Refresh performance snapshot').click();
    await expect(page.getByText('No data recorded yet')).toBeVisible();

    await page.getByLabel('Performance metrics', { exact: true }).click();
    await page.getByLabel('Show speed on messages').click();
    await page.getByRole('button', { name: 'Compact', exact: true }).click();
    await page.getByRole('button', { name: 'Detailed', exact: true }).click();

    const cfg = await configState(page);
    expect(cfg.perfUiEnabled).toBe(true);
    expect(cfg.showMessagePerfChip).toBe(true);
    expect(cfg.perfHudMode).toBe('compact');
    expect(cfg.perfDetailLevel).toBe('detailed');
    await expect(page.getByLabel(/Performance overlay compact/)).toBeVisible();

    await goTo(page, '/browser');
    await expect(page.getByLabel(/Performance overlay compact/)).not.toBeVisible();
    await page.getByLabel('Return to chat').click();
    await expect(page.getByLabel(/Performance overlay compact/)).toBeVisible();

    await scriptBackend(request, [['Hello ', 'from ', 'Vela!']]);
    const composer = page.getByPlaceholder(COMPOSER);
    await composer.fill('Check metrics');
    await page.getByLabel('Send message').first().click();
    await waitForIdle(page);

    const state = await metricsState(page);
    expect(state.recentTurns.length).toBeGreaterThanOrEqual(1);

    await expect(page.getByLabel(/Response metrics:/)).toBeVisible();

    const assistantBubble = page.getByLabel(/assistant message/i).first();
    await assistantBubble.click({ delay: 600 });
    await expect(page.getByText('Message stats', { exact: true })).toBeVisible();
    await page.getByLabel('Copy message stats').first().click();
    await expect(page.getByText('Message stats', { exact: true })).not.toBeVisible();

    await page.getByLabel(/Performance overlay compact/).click();
    await expect(page.getByRole('button', { name: 'Open Performance and Diagnostics settings' })).toBeVisible();
    await page.getByRole('button', { name: 'Hide performance overlay' }).click();
    await expect(page.getByLabel(/Performance overlay/)).not.toBeVisible();

    await goTo(page, '/settings/performance');
    await page.getByLabel('Refresh performance snapshot').click();

    await expect(page.getByText('Recent Responses')).toBeVisible();
    await expect(page.getByText('Turn settle p95').first()).toBeVisible();
    await expect(page.getByText('No data recorded yet')).not.toBeVisible();

    await page.getByLabel('Measure database size').click();
    await page.getByLabel('Run live health check').click();
    await page.getByLabel('Copy diagnostics report').click();
    await expect(page.getByText('Diagnostics report copied')).toBeVisible();

    await expect
      .poll(async () => (await persistedTurnMetrics(page)).length)
      .toBeGreaterThanOrEqual(1);
    await flushMetrics(page);
    await page.reload();
    await waitForControlHook(page);
    await expect
      .poll(async () => (await metricsState(page)).snapshot.stats[METRIC_NAMES.CHAT_TURN_SETTLE_MS])
      .toBeDefined();

    await goTo(page, '/settings/performance');
    await page.getByLabel('Clear metrics history').click();
    await expect(page.getByText('Clear Metrics History', { exact: true })).toBeVisible();
    await page.getByLabel('Confirm clear metrics history').click();
    await expect(page.getByText('No data recorded yet')).toBeVisible();
    await expect(page.getByText('No responses recorded yet. Send a message to start tracking.')).toBeVisible();
    const afterClear = await metricsState(page);
    expect(afterClear.snapshot.stats[METRIC_NAMES.CHAT_TURN_SETTLE_MS]).toBeUndefined();
    expect(await persistedTurnMetrics(page)).toHaveLength(0);

    await page.reload();
    await waitForControlHook(page);
    const afterClearReload = await metricsState(page);
    expect(afterClearReload.recentTurns).toHaveLength(0);
    expect(afterClearReload.snapshot.stats[METRIC_NAMES.CHAT_TURN_SETTLE_MS]).toBeUndefined();

    await page.getByLabel('Performance metrics', { exact: true }).click();
    await expect(page.getByLabel(/Performance overlay/)).not.toBeVisible();
  });
});
