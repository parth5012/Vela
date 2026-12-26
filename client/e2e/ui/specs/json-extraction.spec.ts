/**
 * Settings › JSON Extraction (backlog B16).
 *
 * Native-boundary caveat: the real Needle engine only exists in a native
 * build. On Expo web `getLocalEngineStatus()` reports the mock fallback, so
 * this spec asserts the honesty contract that matters on web: every reachable
 * status badge renders, and a mock run never shows JSON or an invented
 * confidence. `success`/`refusal`/`parse_failure`/`engine_error` badges need
 * the on-device engine and stay an ADB-harness item.
 */
import { test, expect, type Page } from '@playwright/test';
import { goTo, resetWorld, waitForControlHook } from '../e2e';

const VALID_SCHEMA = JSON.stringify({
  type: 'object',
  properties: {
    vendor: { type: 'string' },
    total: { type: 'number' },
  },
  required: ['vendor', 'total'],
});

async function openExtractSettings(page: Page): Promise<void> {
  await page.goto('/?e2e_seed=chat');
  await waitForControlHook(page);
  await goTo(page, '/settings/extract');
  await expect(page.getByText('JSON Extraction').first()).toBeVisible();
}

test.describe('Settings › JSON Extraction', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('labels the mock engine and never shows fake JSON or confidence', async ({ page }) => {
    await openExtractSettings(page);

    // Capability honesty: the web build has no Needle native library.
    await expect(page.getByText('MOCK FALLBACK — ON-DEVICE BLOCKED')).toBeVisible();
    await expect(page.getByText(/The Needle native library is not packaged/)).toBeVisible();

    const extract = page.getByLabel('Extract', { exact: true });
    await expect(extract).toHaveAttribute('aria-disabled', 'true');

    await page.getByLabel('JSON schema input').fill(VALID_SCHEMA);
    await page.getByLabel('Source text input').fill('Invoice from Acme for $42.00');
    await expect(extract).not.toHaveAttribute('aria-disabled', 'true');
    await extract.click();

    await expect(page.getByText('MOCK — NOT A REAL EXTRACTION')).toBeVisible();
    await expect(page.getByText(/On-device extraction unavailable/)).toBeVisible();
    await expect(page.getByText(/no extraction was performed/)).toBeVisible();

    // Never fake the payload: no JSON pane, no confidence badge, no TBC badge.
    await expect(page.getByLabel('Extraction result JSON')).toHaveCount(0);
    await expect(page.getByText(/^confidence \d/)).toHaveCount(0);
    await expect(page.getByText('confidence TBC (#298)')).toHaveCount(0);
  });

  test('rejects a malformed schema with the INVALID SCHEMA badge', async ({ page }) => {
    await openExtractSettings(page);

    await page.getByLabel('JSON schema input').fill('not-a-json-schema');
    await page.getByLabel('Source text input').fill('Invoice from Acme for $42.00');
    await page.getByLabel('Extract', { exact: true }).click();

    await expect(page.getByText('INVALID SCHEMA')).toBeVisible();
    await expect(page.getByText(/Schema is not valid JSON/)).toBeVisible();
    await expect(page.getByLabel('Extraction result JSON')).toHaveCount(0);
  });

  test('refuses input past the character ceiling with the INPUT TOO LARGE badge', async ({ page }) => {
    await openExtractSettings(page);

    await page.getByLabel('JSON schema input').fill(VALID_SCHEMA);
    await page.getByLabel('Source text input').fill('x'.repeat(65_537));
    await page.getByLabel('Extract', { exact: true }).click();

    await expect(page.getByText('INPUT TOO LARGE')).toBeVisible();
    await expect(page.getByText(/Input exceeds 65536 characters/)).toBeVisible();
    await expect(page.getByLabel('Extraction result JSON')).toHaveCount(0);
  });
});
