/**
 * Tasks: Run Now then delete.
 *
 * Runs a seeded task through the real backend (`POST /api/tasks/run` with the
 * scripted LLM), waits on the durable run row instead of a UI badge, then
 * deletes the task and proves no run is left in progress.
 */
import { test, expect } from '@playwright/test';
import {
  BACKEND_URL,
  backendState,
  goTo,
  resetWorld,
  scriptBackend,
  seedTasks,
  taskRunsState,
  tasksState,
  waitForControlHook,
} from '../e2e';

const TASK_ID = 'task-run-now-1';
const TASK_TITLE = 'Run Now Task';
const RUN_OUTPUT = 'Task run completed output.';

const appUrl = (): string => `/?e2e_seed=chat&e2e_api_url=${encodeURIComponent(BACKEND_URL)}`;

test.describe('Tasks: Run Now then delete', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('records a completed run, shows it in history, then deletes with no run in progress', async ({ page, request }) => {
    await page.goto(appUrl());
    await waitForControlHook(page);

    await seedTasks(page, [
      {
        id: TASK_ID,
        title: TASK_TITLE,
        description: 'Exercises the manual run path',
        status: 'active',
        recurrence_rule: '24h',
        linked_agent: 'personal assistant',
        task_prompt: 'Summarize the run',
        connection_mode: 'server',
      },
    ]);
    await scriptBackend(request, [[RUN_OUTPUT]]);

    await goTo(page, '/tasks');
    await expect(page.getByText(TASK_TITLE)).toBeVisible();

    await page.getByLabel(`Run task ${TASK_TITLE} now`).click();

    // The run row is the durable record: wait for its terminal status.
    await expect
      .poll(async () => (await taskRunsState(page)).runs.find((run) => run.task_id === TASK_ID)?.status)
      .toBe('completed');

    const recorded = await taskRunsState(page);
    const run = recorded.runs.find((r) => r.task_id === TASK_ID);
    // The backend streams the supervisor classification before the agent
    // answer, so the recorded output contains the scripted reply.
    expect(run?.output).toContain(RUN_OUTPUT);
    expect(recorded.runningCount).toBe(0);
    // Real server signal: the scripted turn was consumed by the run.
    expect((await backendState(request)).remaining_turns).toBe(0);

    // The same record is visible to the user on the card and in the modal.
    await expect(page.getByText('SUCCESS').first()).toBeVisible();
    await expect(page.getByText(RUN_OUTPUT).first()).toBeVisible();
    await page.getByLabel('Dismiss notification').click();
    await page.getByLabel(`Open details for ${TASK_TITLE}`).click();
    await expect(page.getByText('Execution Run History')).toBeVisible();
    await expect(page.getByText(RUN_OUTPUT)).toBeVisible();
    await page.getByText('Close Details').click();

    // Delete the task; the browser confirm is accepted.
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByLabel(`Delete task ${TASK_TITLE}`).click();

    await expect(page.getByText(TASK_TITLE)).toHaveCount(0);
    const afterDelete = await tasksState(page);
    expect(afterDelete.tasks.some((task: { id: string }) => task.id === TASK_ID)).toBe(false);

    const runsAfterDelete = await taskRunsState(page);
    expect(runsAfterDelete.runs.filter((r) => r.status === 'running')).toEqual([]);
  });

  test('a failed run is recorded as failed, never left in progress', async ({ page, request }) => {
    await page.goto(appUrl());
    await waitForControlHook(page);

    await seedTasks(page, [
      {
        id: 'task-run-fail-1',
        title: 'Failing Task',
        status: 'active',
        recurrence_rule: '24h',
        linked_agent: 'personal assistant',
        task_prompt: 'This run fails',
        connection_mode: 'server',
      },
    ]);
    await scriptBackend(request, [{ kind: 'error', message: 'Deterministic run failure' }]);

    await goTo(page, '/tasks');
    await page.getByLabel('Run task Failing Task now').click();

    await expect
      .poll(async () => (await taskRunsState(page)).runs.find((run) => run.task_id === 'task-run-fail-1')?.status)
      .toBe('failed');
    expect((await taskRunsState(page)).runningCount).toBe(0);
  });
});
