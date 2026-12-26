/**
 * Tasks CRUD: editing a seeded task updates the row in SQLite.
 */
import { test, expect } from '@playwright/test';
import { goTo, seedTasks, tasksState, waitForControlHook, resetWorld } from '../e2e';

test.describe('Tasks CRUD', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('editing a task title persists', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);
    await seedTasks(
      page,
      [
        {
          id: 'task-edit-1',
          title: 'Edit me',
          status: 'active',
          recurrence_rule: '24h',
          task_prompt: 'Say hi',
        },
      ],
      true,
    );
    await goTo(page, '/tasks');
    await expect(page.getByText('Edit me')).toBeVisible();

    await page.getByText('Edit', { exact: true }).first().click();
    const titleField = page.getByRole('textbox').first();
    await titleField.fill('Edited QA');
    await page.getByText('Save Task', { exact: true }).click();

    await expect
      .poll(async () => (await tasksState(page)).tasks[0].title as string)
      .toBe('Edited QA');
  });
});
