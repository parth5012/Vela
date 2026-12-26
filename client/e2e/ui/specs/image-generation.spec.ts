/**
 * Image generation (backlog B06): the generated-image card in chat and the
 * gallery clear-all guard.
 *
 * Scope note: the consent dialog and the in-progress card state are not
 * mounted by any app screen today (only Jest covers them), and the model runs
 * natively. This spec covers what the web chat surface can actually render:
 * a persisted generated-image message and the destructive gallery action.
 */
import { test, expect } from '@playwright/test';
import {
  galleryState,
  goTo,
  resetWorld,
  seedChat,
  seedGalleryImages,
  waitForControlHook,
} from '../e2e';

// 1x1 transparent PNG - enough for the web <img> and the card metadata.
const PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

test.describe('Image generation', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('renders the generated-image card for a persisted image message', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    await seedChat(page, {
      messages: [
        { role: 'user', content: 'Draw a serene bamboo forest at dawn' },
        {
          role: 'assistant',
          content: 'Generated image for: "A serene bamboo forest at dawn"',
          attachments: [
            {
              id: 'att-gen-e2e-1',
              storage_path: 'file:///e2e/generated-images/bamboo.png',
              mime_type: 'image/png',
              file_size: 4096,
              width: 512,
              height: 512,
              alt_text: 'A serene bamboo forest at dawn',
              url: PNG_DATA_URI,
            },
          ],
        },
      ],
    });

    await expect(page.getByTestId('image-generation-card')).toBeVisible();
    await expect(page.getByText('Generated Image', { exact: true })).toBeVisible();
    await expect(page.getByText('"A serene bamboo forest at dawn"')).toBeVisible();
    await expect(page.getByText('512×512')).toBeVisible();
    await expect(page.getByText('20 steps')).toBeVisible();

    await expect(page.getByLabel('Save image')).toBeVisible();
    await expect(page.getByLabel('Share image')).toBeVisible();
    await expect(page.getByLabel('Copy prompt')).toBeVisible();

    // The card's gallery action routes to the gallery screen.
    await page.getByLabel('View in gallery').click();
    await expect(page.getByText('Image Gallery')).toBeVisible();
  });

  test('gallery clear-all stays behind a confirmation', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    await seedGalleryImages(page, [
      { id: 'gen_e2e_a', prompt: 'first generated image' },
      { id: 'gen_e2e_b', prompt: 'second generated image' },
    ]);
    await goTo(page, '/gallery');
    await expect(page.getByText('2 images')).toBeVisible();

    await page.getByLabel('Gallery settings').click();
    await expect(page.getByText('Storage & Retention')).toBeVisible();

    // On web, React Native's Alert is a no-op, so the confirmation cannot be
    // accepted. The destructive action must therefore delete nothing.
    await page.getByLabel('Delete all generated images').click();
    await expect(page.getByText('Storage & Retention')).toBeVisible();

    const afterClick = await galleryState(page);
    expect(afterClick.count).toBe(2);

    await page.getByLabel('Close storage settings').click();
    await expect(page.getByText('2 images')).toBeVisible();
  });

  test('a plain image attachment does not render the generation card', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    await seedChat(page, {
      messages: [
        {
          role: 'user',
          content: 'Look at this photo',
          attachments: [
            {
              id: 'att-user-e2e-1',
              storage_path: 'file:///e2e/uploads/photo.png',
              mime_type: 'image/png',
              file_size: 2048,
              width: 800,
              height: 600,
              alt_text: 'Uploaded photo',
              url: PNG_DATA_URI,
            },
          ],
        },
      ],
    });

    await expect(page.getByLabel('View image attachment: Uploaded photo')).toBeVisible();
    await expect(page.getByTestId('image-generation-card')).toHaveCount(0);
  });
});
