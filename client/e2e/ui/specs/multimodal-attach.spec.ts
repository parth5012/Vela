import { test, expect, type Page } from '@playwright/test';
import {
  BACKEND_URL,
  COMPOSER,
  backendState,
  goTo,
  resetWorld,
  scriptBackend,
  threadsState,
  transcriptOf,
  waitForControlHook,
  waitForIdle,
} from '../e2e';

// 1x1 red PNG. Small enough to stage instantly; the app compresses it through
// a real canvas on web before uploading it to the real backend.
const PNG_PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

const TRAY_HEADER = /Attachments \(/;

async function gotoSeeded(page: Page): Promise<void> {
  await page.goto(`/?e2e_seed=chat&e2e_api_url=${encodeURIComponent(BACKEND_URL)}`);
  await waitForControlHook(page);
}

async function pickImage(page: Page, name = 'pixel.png'): Promise<void> {
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByLabel('Attach images').click(),
  ]);
  await chooser.setFiles({ name, mimeType: 'image/png', buffer: PNG_PIXEL });
}

/** Cloud attachments are refused unless the user opts in; flip the real setting. */
async function enableCloudPrivacyConsent(page: Page): Promise<void> {
  await goTo(page, '/settings/multimodal');
  const toggle = page.getByLabel('Cloud Privacy Consent Toggle');
  await expect(toggle).toBeVisible();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await goTo(page, '/');
}

test.describe('Multimodal image attach', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
    await gotoSeeded(page);
  });

  test('preview, remove, re-attach, send, and keep the image in thread history', async ({
    page,
    request,
  }) => {
    await enableCloudPrivacyConsent(page);

    await pickImage(page);
    await expect(page.getByText(/Attachments \(1\/2\)/)).toBeVisible();
    await expect(page.getByLabel('Remove image 1')).toBeVisible();

    await page.getByLabel('Remove image 1').click();
    await expect(page.getByText(TRAY_HEADER)).toHaveCount(0);

    await pickImage(page, 'red-pixel.png');
    await page.getByLabel('Edit alt text').first().click();
    await page.getByPlaceholder('Add alt text...').fill('red pixel');
    await page.getByPlaceholder(COMPOSER).click();
    await expect(page.getByText('ALT: red pixel')).toBeVisible();

    await scriptBackend(request, [['Image ', 'received.']]);
    await page.getByPlaceholder(COMPOSER).fill('Describe this image');
    await page.getByLabel('Send message').first().click();

    const idle = await waitForIdle(page);
    expect(transcriptOf(idle)).toEqual([
      'user:Describe this image',
      'assistant:Image received.',
    ]);
    // The staging tray clears once the message is sent.
    await expect(page.getByText(TRAY_HEADER)).toHaveCount(0);
    // The attachment stays on the user bubble with its alt text.
    await expect(page.getByLabel('View image attachment: red pixel')).toBeVisible();
    await expect(page.getByText('ALT: red pixel')).toBeVisible();

    const server = await backendState(request);
    expect(server.remaining_turns).toBe(0);

    // History survival: switch away to another thread and back through the drawer.
    await page.evaluate(() => {
      window.__VELA_E2E__?.seedChat({
        threadId: 'history-thread-2',
        title: 'Other Thread',
        clearFirst: false,
      });
    });
    await expect(page.getByText('Describe this image')).toHaveCount(0);

    // The backend may rename the thread during a turn, so resolve the row by id.
    const threads = await threadsState(page);
    const chatThread = threads.threads.find(
      (t: { id: string }) => t.id === '00000000-0000-4000-a000-000000000495',
    );
    expect(chatThread).toBeTruthy();

    await page.getByLabel('Show navigation menu').click();
    await page
      .getByLabel(new RegExp(`Chat thread: ${chatThread.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))
      .first()
      .click();
    await expect(page.getByText('Describe this image')).toBeVisible();
    await expect(page.getByLabel('View image attachment: red pixel')).toBeVisible();
  });

  test('stages up to the configured maximum and disables further picks', async ({ page }) => {
    await pickImage(page);
    await pickImage(page, 'second.png');

    await expect(page.getByText(/Attachments \(2\/2\)/)).toBeVisible();
    await expect(page.getByLabel('Attach images')).toBeDisabled();

    await page.getByLabel('Remove image 1').click();
    await expect(page.getByText(/Attachments \(1\/2\)/)).toBeVisible();
    await expect(page.getByLabel('Attach images')).toBeEnabled();
  });
});
