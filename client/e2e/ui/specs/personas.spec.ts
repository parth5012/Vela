/**
 * Persona selection and Response Info: choosing Teacher in the agent bar sets
 * the active thread's persona, the reply is attributed to Teacher in the UI,
 * and Response Info reports the model plus the reply's word/character counts.
 *
 * Native-boundary caveat: the metadata dialog is a native Alert on device and
 * a window.alert on web (react-native-web's Alert is a no-op), so Playwright
 * asserts the web fallback text.
 */
import { test, expect } from '@playwright/test';
import {
  COMPOSER,
  backendState,
  configState,
  resetWorld,
  scriptBackend,
  threadsState,
  transcriptOf,
  waitForControlHook,
  waitForIdle,
} from '../e2e';

// The swarm assigns non-default ports per worktree, so derive the API origin
// from the same env the Playwright webServer uses (defaults match CI).
const BACKEND_URL =
  process.env.E2E_BACKEND_URL || `http://127.0.0.1:${process.env.E2E_BACKEND_PORT || 8123}`;
const SEED_URL = `/?e2e_seed=chat&e2e_api_url=${encodeURIComponent(BACKEND_URL)}`;

test.describe('Personas and response info', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('Teacher persona answers the turn and Response Info reports metadata', async ({ page, request }) => {
    await scriptBackend(request, [['Teacher ', 'reply.']]);
    await page.goto(SEED_URL);
    await waitForControlHook(page);

    const activeThreadId = (await threadsState(page)).activeThreadId;
    await page.getByLabel('Teacher agent').first().click();
    await expect
      .poll(async () => {
        const state = await threadsState(page);
        return state.threads.find((thread: any) => thread.id === activeThreadId)?.agent;
      })
      .toBe('teacher');

    const composer = page.getByPlaceholder(COMPOSER);
    await composer.fill('Explain recursion');
    await page.getByLabel('Send message').first().click();

    const idle = await waitForIdle(page);
    expect(idle.streaming).toBe(false);
    expect(transcriptOf(idle)).toEqual([
      'user:Explain recursion',
      'assistant:Teacher reply.',
    ]);
    expect((await backendState(request)).remaining_turns).toBe(0);

    // The reply bubble is attributed to the selected persona.
    const reply = page.getByLabel('Teacher message').first();
    await expect(reply).toBeVisible();
    await expect(page.getByText('Teacher', { exact: true }).first()).toBeVisible();

    // Long press opens the options sheet; Response Info shows the metadata.
    await reply.click({ delay: 600 });
    await expect(page.getByText('Message Options').first()).toBeVisible();

    const modelName = (await configState(page)).modelName || 'gemini-1.5-flash';
    let infoText = '';
    page.once('dialog', async (dialog) => {
      infoText = dialog.message();
      await dialog.accept();
    });
    await page.getByLabel('Response Info').first().click();

    await expect.poll(() => infoText).not.toBe('');
    expect(infoText).toContain('Response Metadata');
    expect(infoText).toContain(`Model: ${modelName}`);
    expect(infoText).toContain('Words: 2');
    expect(infoText).toContain('Characters: 14');
    await expect(page.getByText('Message Options')).toHaveCount(0);
  });

  test('Response Info is offered for assistant replies only', async ({ page }) => {
    await page.goto(SEED_URL);
    await waitForControlHook(page);

    await page.evaluate(() => {
      window.__VELA_E2E__?.seedChat({
        threadId: 'response-info-thread',
        title: 'Metadata Scope',
        messages: [
          { id: 'user-1', role: 'user', content: 'Question from the user.' },
          { id: 'assistant-1', role: 'assistant', content: 'Answer from the assistant.' },
        ],
      });
    });

    await page.getByLabel('Your message').first().click({ delay: 600 });
    await expect(page.getByText('Message Options').first()).toBeVisible();
    await expect(page.getByLabel('Response Info')).toHaveCount(0);
    await page.getByLabel('Cancel').first().click();

    await page.getByLabel(/assistant message/i).first().click({ delay: 600 });
    await expect(page.getByText('Message Options').first()).toBeVisible();
    await expect(page.getByLabel('Response Info')).toHaveCount(1);
    await expect(page.getByLabel('Response Info').first()).toBeVisible();
  });
});
