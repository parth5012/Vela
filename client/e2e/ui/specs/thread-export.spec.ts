import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import {
  BACKEND_URL,
  resetWorld,
  waitForControlHook,
} from '../e2e';

const THREAD_ID = '00000000-0000-4000-a000-000000000777';
const THREAD_TITLE = 'Export Thread';
const USER_TEXT = 'What is the capital of France?';
const ASSISTANT_TEXT =
  'The capital of France is Paris.\n\nIt is the largest city in France, with **markdown** formatting.';
const THREAD_MESSAGES: Array<{ id: string; role: 'user' | 'assistant'; content: string }> = [
  { id: 'export-user-1', role: 'user', content: USER_TEXT },
  { id: 'export-assistant-1', role: 'assistant', content: ASSISTANT_TEXT },
];

async function openThreadOptions(page: import('@playwright/test').Page): Promise<void> {
  await page.getByLabel('Show navigation menu').click();
  const threadRow = page.getByLabel(new RegExp(`Chat thread: ${THREAD_TITLE}`)).first();
  await expect(threadRow).toBeVisible();
  // ThreadRow opens ThreadOptionsModal on a 450ms long press.
  await threadRow.click({ delay: 700 });
  await expect(page.getByLabel('Export as Markdown')).toBeVisible();
}

async function downloadContent(
  page: import('@playwright/test').Page,
  buttonLabel: string,
): Promise<{ filename: string; content: string }> {
  const downloadPromise = page.waitForEvent('download');
  await page.getByLabel(buttonLabel).click();
  const download = await downloadPromise;
  const path = await download.path();
  expect(path).toBeTruthy();
  const content = await readFile(path as string, 'utf8');
  return { filename: download.suggestedFilename(), content };
}

test.describe('Thread export', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
    await page.goto(`/?e2e_seed=chat&e2e_api_url=${encodeURIComponent(BACKEND_URL)}`);
    await waitForControlHook(page);
    await page.evaluate(
      ({ threadId, title, messages }) => {
        window.__VELA_E2E__?.seedChat({ threadId, title, messages });
      },
      {
        threadId: THREAD_ID,
        title: THREAD_TITLE,
        messages: THREAD_MESSAGES,
      },
    );
  });

  test('exports the active thread as Markdown with roles and full message text', async ({ page }) => {
    await openThreadOptions(page);

    const { filename, content } = await downloadContent(page, 'Export as Markdown');

    expect(filename).toMatch(/^vela-chat-export_thread-\d{4}-\d{2}-\d{2}\.md$/);
    expect(content).toContain(`# Vela Chat: ${THREAD_TITLE}`);
    expect(content).toContain(`*ID: ${THREAD_ID}*`);
    expect(content).toContain('### 👤 User');
    expect(content).toContain('### 🤖 Vela Agent');
    expect(content).toContain(USER_TEXT);
    expect(content).toContain(ASSISTANT_TEXT);

    // The export action dismisses the options sheet.
    await expect(page.getByLabel('Export as Markdown')).not.toBeVisible();
  });

  test('exports the active thread as JSON with roles and full message text', async ({ page }) => {
    await openThreadOptions(page);

    const { filename, content } = await downloadContent(page, 'Export as JSON');

    expect(filename).toMatch(/^vela-chat-export_thread-\d{4}-\d{2}-\d{2}\.json$/);
    const payload = JSON.parse(content);
    expect(payload.thread.id).toBe(THREAD_ID);
    expect(payload.thread.title).toBe(THREAD_TITLE);
    expect(payload.messages.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant']);
    expect(payload.messages[0].content).toBe(USER_TEXT);
    expect(payload.messages[1].content).toBe(ASSISTANT_TEXT);
    expect(Number.isNaN(Date.parse(payload.exported_at))).toBe(false);
  });
});
