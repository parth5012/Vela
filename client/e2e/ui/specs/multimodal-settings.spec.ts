/**
 * Settings > Multimodal Chat (B09 — settings persistence & privacy consent gating).
 *
 * Verifies:
 * - cloudPrivacyConsent toggle and maxImagesPerMessage pill options (1, 2, 3, 5, 10) + stepper.
 * - Full reload persistence of both cloudPrivacyConsent and maxImagesPerMessage in store and UI.
 * - Observable gating in chat:
 *   1) maxImagesPerMessage limit disables the attach button once reached and updates tray count.
 *   2) cloudPrivacyConsent === false blocks cloud vision processing at POST /chat/message with
 *      the backend privacy consent error without consuming LLM turns.
 *   3) Enabling cloudPrivacyConsent sends cloud_privacy_consent: true on POST /chat/message and
 *      bypasses the privacy consent gate.
 */
import { test, expect } from '@playwright/test';
import {
  COMPOSER,
  backendState,
  configState,
  goTo,
  resetWorld,
  scriptBackend,
  waitForControlHook,
  waitForIdle,
} from '../e2e';

// 1x1 transparent PNG buffer for deterministic browser file-chooser attachment tests.
const TINY_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

const EXPECTED_PILL_LABELS = [
  '1 image',
  '2 (Default)',
  '3 images',
  '5 images',
  '10 images',
];

async function attachOneTinyImage(page: import('@playwright/test').Page): Promise<void> {
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Attach images' }).click(),
  ]);
  await chooser.setFiles({
    name: 'test-pixel.png',
    mimeType: 'image/png',
    buffer: TINY_PNG_BYTES,
  });
}

test.describe('Settings > Multimodal Chat & Privacy Consent Gating', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('renders cloud privacy toggle and image limit pills, updates them, and persists across reload', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    await goTo(page, '/settings/multimodal');

    await expect(page.getByText('Multimodal Chat', { exact: true })).toBeVisible();
    await expect(page.getByText('Cloud Privacy Consent', { exact: true })).toBeVisible();
    await expect(page.getByText('Max Images Per Message', { exact: true })).toBeVisible();
    await expect(page.getByText('Compression & Storage Specs', { exact: true })).toBeVisible();

    for (const label of EXPECTED_PILL_LABELS) {
      await expect(page.getByLabel(label, { exact: true })).toBeVisible();
    }

    const consentSwitch = page.getByRole('switch', { name: 'Cloud Privacy Consent Toggle' });
    await expect(consentSwitch).not.toBeChecked();
    await expect(page.getByText('2 images', { exact: true })).toBeVisible();

    const initial = await configState(page);
    expect(initial.cloudPrivacyConsent).toBe(false);
    expect(initial.maxImagesPerMessage).toBe(2);

    // Toggle cloud privacy consent ON and select each pill option, ending with stepper adjustment.
    await consentSwitch.click();
    await expect(consentSwitch).toBeChecked();

    await page.getByLabel('1 image', { exact: true }).click();
    await expect(page.getByText('1 image', { exact: true }).nth(1)).toBeVisible();
    expect((await configState(page)).maxImagesPerMessage).toBe(1);

    await page.getByLabel('3 images', { exact: true }).click();
    expect((await configState(page)).maxImagesPerMessage).toBe(3);

    await page.getByLabel('10 images', { exact: true }).click();
    expect((await configState(page)).maxImagesPerMessage).toBe(10);

    await page.getByLabel('5 images', { exact: true }).click();
    expect((await configState(page)).maxImagesPerMessage).toBe(5);

    await page.getByLabel('Increase max images').click();
    await expect(page.getByText('6 images', { exact: true })).toBeVisible();

    await expect
      .poll(async () => {
        const cfg = await configState(page);
        return { consent: cfg.cloudPrivacyConsent, max: cfg.maxImagesPerMessage };
      })
      .toEqual({ consent: true, max: 6 });

    // Wait for AsyncStorage flush before reload.
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const raw = window.localStorage.getItem('vela-config-storage');
          const state = raw ? JSON.parse(raw)?.state : null;
          return {
            consent: state?.cloudPrivacyConsent,
            max: state?.maxImagesPerMessage,
          };
        }),
      )
      .toEqual({ consent: true, max: 6 });

    await page.reload();
    await waitForControlHook(page);

    await expect(page).toHaveURL(/\/settings\/multimodal/);
    await expect(page.getByRole('switch', { name: 'Cloud Privacy Consent Toggle' })).toBeChecked();
    await expect(page.getByText('6 images', { exact: true })).toBeVisible();

    const reloaded = await configState(page);
    expect(reloaded.cloudPrivacyConsent).toBe(true);
    expect(reloaded.maxImagesPerMessage).toBe(6);
  });

  test('enforces maxImagesPerMessage limit and blocks unconsented images at chat gate', async ({ page, request }) => {
    await scriptBackend(request, [['Unused scripted LLM turn.']]);
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    // Configure limit = 1 and keep cloudPrivacyConsent = false.
    await goTo(page, '/settings/multimodal');
    await page.getByLabel('1 image', { exact: true }).click();
    expect((await configState(page)).maxImagesPerMessage).toBe(1);
    expect((await configState(page)).cloudPrivacyConsent).toBe(false);

    await goTo(page, '/');
    await expect(page.getByPlaceholder(COMPOSER)).toBeVisible();

    // Attach 1 image -> tray reflects 1/1 and attach button disables at configured limit.
    await attachOneTinyImage(page);
    await expect(page.getByText(/Attachments \(1\/1\)/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Attach images' })).toBeDisabled();

    // Sending with cloudPrivacyConsent=false hits the backend privacy consent gate.
    const gatedRequestPromise = page.waitForRequest(
      (req) => req.url().includes('/chat/message') && req.method() === 'POST',
    );
    await page.getByPlaceholder(COMPOSER).fill('Analyze attached pixel');
    await page.getByLabel('Send message').first().click();

    const gatedReq = await gatedRequestPromise;
    expect(gatedReq.postDataJSON()?.cloud_privacy_consent).toBe(false);

    const idleBlocked = await waitForIdle(page);
    expect(idleBlocked.streaming).toBe(false);
    expect(
      idleBlocked.messages.some(
        (m) => m.role === 'assistant' && m.content.includes('Cloud privacy consent is disabled'),
      ),
    ).toBe(true);
    // Backend rejected at the privacy consent gate before invoking FakeProvider.
    expect((await backendState(request)).remaining_turns).toBe(1);
  });

  test('passes cloud_privacy_consent=true and allows configured maxImagesPerMessage when consent enabled', async ({ page, request }) => {
    await scriptBackend(request, [['Unused scripted LLM turn.']]);
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    // Enable cloudPrivacyConsent and raise maxImagesPerMessage to 3.
    await goTo(page, '/settings/multimodal');
    await page.getByRole('switch', { name: 'Cloud Privacy Consent Toggle' }).click();
    await page.getByLabel('3 images', { exact: true }).click();
    expect((await configState(page)).cloudPrivacyConsent).toBe(true);
    expect((await configState(page)).maxImagesPerMessage).toBe(3);

    await goTo(page, '/');
    await expect(page.getByText('Multimodal Chat', { exact: true })).toBeHidden();
    await expect(page.getByPlaceholder(COMPOSER)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Attach images' })).toBeEnabled();

    await attachOneTinyImage(page);
    await expect(page.getByText(/Attachments \(1\/3\)/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Attach images' })).toBeEnabled();

    const allowedRequestPromise = page.waitForRequest(
      (req) => req.url().includes('/chat/message') && req.method() === 'POST',
    );
    await page.getByPlaceholder(COMPOSER).fill('Analyze with consent enabled');
    await page.getByLabel('Send message').first().click();

    const allowedReq = await allowedRequestPromise;
    expect(allowedReq.postDataJSON()?.cloud_privacy_consent).toBe(true);

    const idleAllowed = await waitForIdle(page);
    expect(idleAllowed.streaming).toBe(false);
    const lastAssistant = [...idleAllowed.messages].reverse().find((m) => m.role === 'assistant');
    expect(lastAssistant?.content).not.toContain('Cloud privacy consent is disabled');
  });
});
