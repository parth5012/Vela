/**
 * Tasks edge cases: toggling a task's active switch persists a paused status.
 */
import { test, expect } from '@playwright/test';
import { goTo, seedTasks, tasksState, waitForControlHook, resetWorld } from '../e2e';

test.describe('Tasks edge cases', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('toggling the active switch persists a paused status', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);
    await seedTasks(
      page,
      [
        {
          id: 'task-toggle-1',
          title: 'Toggle me',
          status: 'active',
          recurrence_rule: '24h',
          task_prompt: 'Say hi',
        },
      ],
      true,
    );

    await goTo(page, '/tasks');
    await expect(page.getByText('Task Scheduler').first()).toBeVisible();
    await expect(page.getByText('Toggle me').first()).toBeVisible();
    await expect.poll(async () => (await tasksState(page)).count).toBe(1);
    await expect.poll(async () => (await tasksState(page)).tasks[0]?.status ?? null).toBe('active');

    await page.getByRole('switch').first().click();

    await expect
      .poll(async () => (await tasksState(page)).tasks[0]?.status ?? null)
      .toBe('paused');
  });
});
