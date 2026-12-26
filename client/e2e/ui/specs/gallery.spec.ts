/**
 * Gallery CRUD surface.
 *
 * Images are seeded through the E2E hook (the same store the image-generation
 * tool writes to) because generating one needs on-device Stable Diffusion.
 * The viewer's delete and clear-all actions go through `Alert.alert`, which
 * react-native-web renders as a no-op, so the delete assertion drives the
 * store action the viewer calls on native and then checks the UI result.
 *
 * Native-boundary caveat: the ADB harness remains the proof for the Alert
 * confirmation dialogs themselves.
 */
import { test, expect } from '@playwright/test';
import {
  BACKEND_URL,
  appUrl,
  deleteGalleryImage,
  galleryState,
  goTo,
  resetWorld,
  seedGallery,
  waitForControlHook,
} from '../e2e';

const GALLERY_URL = `/gallery?e2e_api_url=${encodeURIComponent(BACKEND_URL)}`;

test.describe('Gallery', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
    await page.goto(appUrl('chat'));
    await waitForControlHook(page);
  });

  test('renders seeded images and opens the viewer with full details', async ({ page }) => {
    const seeded = await seedGallery(page);
    expect(seeded.count).toBe(2);

    await goTo(page, GALLERY_URL);
    await expect(page.getByText('2 images', { exact: true })).toBeVisible();
    await expect(page.getByText('Cap: 100 (LRU Eviction)')).toBeVisible();
    await expect(
      page.getByLabel('View image for Aurora lighthouse over a calm sea'),
    ).toBeVisible();

    await page.getByLabel('View image for Aurora lighthouse over a calm sea').click();

    await expect(page.getByText('"Aurora lighthouse over a calm sea"')).toBeVisible();
    await expect(page.getByText('SD 1.5 LCM Q4_0')).toBeVisible();
    await expect(page.getByText('512×512')).toBeVisible();
    await expect(page.getByText('20 steps')).toBeVisible();
    await expect(page.getByText('Seed #42')).toBeVisible();
    await expect(page.getByLabel('Delete image')).toBeVisible();
    await expect(page.getByLabel('Pin image')).toBeVisible();

    await page.getByLabel('Close viewer').click();
    await expect(page.getByText('"Aurora lighthouse over a calm sea"')).toHaveCount(0);
  });

  test('pins an image and the gallery survives a reload', async ({ page }) => {
    await seedGallery(page, [
      { id: 'gen-persist-1', prompt: 'Persisted poster', timestamp: 1_700_000_000_000 },
    ]);

    await goTo(page, GALLERY_URL);
    await page.getByLabel('View image for Persisted poster').click();
    await page.getByLabel('Pin image').click();
    await expect(page.getByLabel('Unpin image')).toBeVisible();

    expect((await galleryState(page)).images[0].isPinned).toBe(true);
    // Wait for the persist middleware to write before reloading.
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem('vela-image-gallery-storage') ?? ''))
      .toContain('gen-persist-1');

    await page.reload();
    await waitForControlHook(page);

    await expect(page.getByText('1 image', { exact: true })).toBeVisible();
    await expect(page.getByLabel('View image for Persisted poster')).toBeVisible();
    await expect(page.getByText('📌')).toBeVisible();
    expect((await galleryState(page)).images[0].isPinned).toBe(true);
  });

  test('deletes the last image and returns to the empty state', async ({ page }) => {
    await seedGallery(page, [{ id: 'gen-delete-1', prompt: 'Ephemeral sketch' }]);

    await goTo(page, GALLERY_URL);
    await expect(page.getByText('1 image', { exact: true })).toBeVisible();
    await page.getByLabel('View image for Ephemeral sketch').click();
    await expect(page.getByText('"Ephemeral sketch"')).toBeVisible();

    await deleteGalleryImage(page, 'gen-delete-1');

    await expect(page.getByText('No generated images yet')).toBeVisible();
    await expect(page.getByText('0 images', { exact: true })).toBeVisible();
    expect((await galleryState(page)).count).toBe(0);
  });

  test('search narrows the grid by prompt and clearing restores it', async ({ page }) => {
    await seedGallery(page);
    await goTo(page, GALLERY_URL);

    await page.getByLabel('Toggle search').click();
    const search = page.getByPlaceholder('Search prompt, model, or tags...');
    await expect(search).toBeVisible();

    await search.fill('lighthouse');
    await expect(page.getByText('1 image', { exact: true })).toBeVisible();
    await expect(page.getByLabel('View image for Neon forest at midnight')).toHaveCount(0);

    await search.fill('no-such-prompt');
    await expect(page.getByText('No matching images')).toBeVisible();

    await page.getByLabel('Clear search filter').click();
    await expect(page.getByText('2 images', { exact: true })).toBeVisible();
    await expect(
      page.getByLabel('View image for Aurora lighthouse over a calm sea'),
    ).toBeVisible();
  });
});
