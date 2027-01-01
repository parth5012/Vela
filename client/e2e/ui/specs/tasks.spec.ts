import { test, expect } from '@playwright/test';
import {
  waitForControlHook,
  resetWorld,
  seedTasks,
  tasksState,
  goTo,
} from '../e2e';

test.describe('Tasks & Scheduler Surface', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('lists seeded scheduled tasks from SQLite storage', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    await seedTasks(page);
    await goTo(page, '/tasks');

    await expect(page.getByText('Task Scheduler').first()).toBeVisible();
    await expect(page.getByText('Daily Briefing Automation').first()).toBeVisible();
    await expect(page.getByText('Weekly Summary Sync').first()).toBeVisible();

    await expect.poll(async () => (await tasksState(page)).count).toBeGreaterThanOrEqual(3);
  });

  test('filters tasks by active, paused, and all statuses', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    await seedTasks(page);
    await goTo(page, '/tasks');
    await expect(page.getByText('Daily Briefing Automation').first()).toBeVisible();

    // Click PAUSED filter
    await page.getByLabel('paused tasks').click();
    await expect(page.getByLabel('paused tasks')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByText('Weekly Summary Sync').first()).toBeVisible();
    await expect(page.getByText('Daily Briefing Automation')).toHaveCount(0);

    // Click ACTIVE filter
    await page.getByLabel('active tasks').click();
    await expect(page.getByLabel('active tasks')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByText('Daily Briefing Automation').first()).toBeVisible();
    await expect(page.getByText('Weekly Summary Sync')).toHaveCount(0);

    // Click ALL filter
    await page.getByLabel('all tasks').click();
    await expect(page.getByLabel('all tasks')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByText('Daily Briefing Automation').first()).toBeVisible();
    await expect(page.getByText('Weekly Summary Sync').first()).toBeVisible();
  });

  test('creates a new scheduled task and persists into SQLite', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    await seedTasks(page);
    const initialCount = (await tasksState(page)).count;

    await goTo(page, '/tasks');
    await expect(page.getByText('Task Scheduler').first()).toBeVisible();
    await page.getByRole('button', { name: '+ Add Task' }).click();

    await expect(page.getByText('New Scheduled Task').first()).toBeVisible();
    await page.getByPlaceholder('Give your scheduled task a name').fill('Playwright Test Task');
    await page.getByPlaceholder('What does this task do?').fill('Automated validation task description');
    await page.getByPlaceholder('Provide instructions to key agent. Runs in background.').fill('Validate system health and notifications.');

    await page.getByRole('button', { name: 'Save Task' }).click();

    await expect(page.getByText('New Scheduled Task')).toHaveCount(0);
    await expect(page.getByText('Playwright Test Task').first()).toBeVisible();
    await expect.poll(async () => (await tasksState(page)).count).toBe(initialCount + 1);
    await expect.poll(async () => {
      const state = await tasksState(page);
      return state.tasks.some((task: { title: string }) => task.title === 'Playwright Test Task');
    }).toBe(true);
  });

  test('supports custom cron schedule, next-run metadata, and detail modal retention controls', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    await goTo(page, '/tasks');
    await expect(page.getByText('Task Scheduler').first()).toBeVisible();
    await page.getByLabel('Create task').click();

    await expect(page.getByText('New Scheduled Task').first()).toBeVisible();
    await page.getByPlaceholder('Give your scheduled task a name').fill('Weekday Cron Task');
    await page.getByLabel('custom').click();

    const cronInput = page.getByLabel('Custom cron expression');
    await expect(cronInput).toBeVisible();
    await cronInput.fill('0 9 * * 1-5');
    await expect(page.getByText('At 09:00 on weekdays (UTC)').first()).toBeVisible();

    await page.getByPlaceholder('Provide instructions to key agent. Runs in background.').fill('Send weekday digest');
    await page.getByRole('button', { name: 'Save Task' }).click();

    await expect(page.getByText('New Scheduled Task')).toHaveCount(0);
    await expect(page.getByText('Weekday Cron Task').first()).toBeVisible();
    await expect.poll(async () => {
      const state = await tasksState(page);
      return state.tasks.find((task: { title: string; recurrence_rule?: string }) => task.title === 'Weekday Cron Task')?.recurrence_rule ?? null;
    }).toBe('0 9 * * 1-5');

    await page.getByLabel('Open details for Weekday Cron Task').click();
    await expect(page.getByText('Execution Run History').first()).toBeVisible();
    await page.getByLabel('Keep 10 runs').click();
    await expect(page.getByText('Retention: last 10 runs').first()).toBeVisible();
  });
});
