/**
 * Tasks run flow (missing coverage): triggered execution state + progress/result
 * surface, and failure/empty-history states.
 *
 * Uses real backend run path (`POST /api/tasks/run`) with scripted LLM turns.
 * No sleeps, no external network.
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

const appUrl = (): string =>
  `/?e2e_seed=chat&e2e_api_url=${encodeURIComponent(BACKEND_URL)}`;

test.describe('Tasks run flow: execution state, progress/result, failure/empty history', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('run now shows triggered running state, then surfaces result in history modal', async ({
    page,
    request,
  }) => {
    await page.goto(appUrl());
    await waitForControlHook(page);

    const taskId = 'task-run-flow-1';
    const title = 'Run Flow Task';
    const output = 'Deterministic run output for flow spec.';

    await seedTasks(page, [
      {
        id: taskId,
        title,
        description: 'Covers triggered running state and result surface',
        status: 'active',
        recurrence_rule: '24h',
        linked_agent: 'personal assistant',
        task_prompt: 'Produce a deterministic result',
        connection_mode: 'server',
      },
    ]);

    // Delay keeps the real backend run in-flight so the triggered/running state is observable.
    await scriptBackend(request, [{ kind: 'delay', ms: 1200, chunks: [output] }]);

    await goTo(page, '/tasks');
    await expect(page.getByText(title)).toBeVisible();

    const runNow = page.getByLabel(`Run task ${title} now`);
    await runNow.click();

    // Triggered execution state: durable run row becomes running and the control is busy/disabled.
    await expect
      .poll(async () => (await taskRunsState(page)).runs.find((r) => r.task_id === taskId)?.status)
      .toBe('running');
    await expect(runNow).toBeDisabled();

    // Progress/result surface: run completes and result is shown on card + in run history.
    await expect
      .poll(async () => (await taskRunsState(page)).runs.find((r) => r.task_id === taskId)?.status)
      .toBe('completed');

    const runs = await taskRunsState(page);
    const run = runs.runs.find((r) => r.task_id === taskId);
    expect(run?.output).toContain(output);
    expect(runs.runningCount).toBe(0);
    expect((await backendState(request)).remaining_turns).toBe(0);

    await expect(page.getByText('SUCCESS').first()).toBeVisible();
    await expect(page.getByText(output).first()).toBeVisible();

    await page.getByLabel(`Open details for ${title}`).click();
    await expect(page.getByText('Execution Run History')).toBeVisible();
    await expect(page.getByText('OUTPUT LOG')).toBeVisible();
    await expect(page.getByText(output).first()).toBeVisible();
    await expect(page.getByText('SUCCESS').first()).toBeVisible();
    await page.getByText('Close Details').click();
  });

  test('shows empty history state, then surfaces failed run reason in detail modal', async ({
    page,
    request,
  }) => {
    await page.goto(appUrl());
    await waitForControlHook(page);

    const taskId = 'task-run-flow-fail-1';
    const title = 'Failing Flow Task';
    const failure = 'Deterministic flow failure';

    await seedTasks(page, [
      {
        id: taskId,
        title,
        status: 'active',
        recurrence_rule: '24h',
        linked_agent: 'personal assistant',
        task_prompt: 'Fail deterministically',
        connection_mode: 'server',
      },
    ]);

    await goTo(page, '/tasks');
    await expect(page.getByText(title)).toBeVisible();

    // Empty-history state before any run exists.
    await page.getByLabel(`Open details for ${title}`).click();
    await expect(page.getByText('Execution Run History')).toBeVisible();
    await expect(page.getByText('No execution logs found for this task.')).toBeVisible();
    await page.getByText('Close Details').click();

    // Failure state: run is recorded as failed and reason is surfaced in history.
    await scriptBackend(request, [{ kind: 'error', message: failure }]);
    await page.getByLabel(`Run task ${title} now`).click();

    await expect
      .poll(async () => (await taskRunsState(page)).runs.find((r) => r.task_id === taskId)?.status)
      .toBe('failed');

    const runs = await taskRunsState(page);
    expect(runs.runningCount).toBe(0);
    expect(runs.runs.find((r) => r.task_id === taskId)?.output).toContain(failure);

    await page.getByLabel(`Open details for ${title}`).click();
    await expect(page.getByText('Execution Run History')).toBeVisible();
    await expect(page.getByText('FAILURE REASON')).toBeVisible();
    await expect(page.getByText(failure).first()).toBeVisible();
    await expect(page.getByText('FAILED').first()).toBeVisible();
    await page.getByText('Close Details').click();

    // Sanity: task still present; no in-progress runs.
    const after = await tasksState(page);
    expect(after.tasks.some((t: { id: string }) => t.id === taskId)).toBe(true);
    expect((await taskRunsState(page)).runs.filter((r) => r.status === 'running')).toEqual([]);
  });
});
