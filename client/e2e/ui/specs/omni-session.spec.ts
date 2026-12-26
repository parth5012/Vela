/**
 * /omni live session UI E2E spec.
 *
 * Exercises the web UI lifecycle of `/omni` (`client/app/omni.tsx`) against the
 * real FastAPI `/ws/omni` WebSocket gateway with scripted FakeProvider turns:
 *   - initial connecting state (handshake held open deterministically)
 *   - unreachable backend error state (real closed port, zero HTTP mocking)
 *   - connected live state, text prompt submission, streamed transcript,
 *     server-acknowledged interrupt, mute/unmute toggle, and clean exit back to chat.
 *
 * Native-boundary caveat: microphone capture, PCM audio frame streaming,
 * camera keyframe capture, and native audio playback are NOT available on web
 * and remain ADB-lane-only checks (`client/e2e/runner.sh`).
 */
import { test, expect } from '@playwright/test';
import {
  BACKEND_URL,
  COMPOSER,
  backendState,
  goTo,
  resetWorld,
  scriptBackend,
  waitForControlHook,
} from '../e2e';

test.describe('Omni live session UI', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('renders connecting state with Send disabled before session_ready', async ({ page }) => {
    // Hold the WebSocket handshake open so the connecting UI stays observable on localhost.
    await page.routeWebSocket(/\/ws\/omni/, () => {});

    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);
    await goTo(page, '/omni');

    await expect(page.getByText('Connecting to Omni stream...')).toBeVisible();
    await expect(page.getByText('Waiting for connection...')).toBeVisible();
    // React Native Web renders Pressable disabled state as aria-disabled="true".
    await expect(page.getByTestId('omni-send-button')).toHaveAttribute('aria-disabled', 'true');
  });

  test('surfaces error state when backend WebSocket is unreachable', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);
    await page.evaluate(async () => {
      await window.__VELA_E2E__?.configure({ apiUrl: 'http://127.0.0.1:1', apiKey: 'test-api-key' });
    });

    await goTo(page, '/omni');

    await expect(page.getByText('Connection Error')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('omni-send-button')).toHaveAttribute('aria-disabled', 'true');
  });

  test('connects to /ws/omni, streams text turn, interrupts, toggles mute, and exits to chat', async ({
    page,
    request,
  }) => {
    await scriptBackend(request, ['Hello from Omni E2E session!']);

    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);
    await page.evaluate(async (url) => {
      await window.__VELA_E2E__?.configure({ apiUrl: url, apiKey: 'test-api-key' });
    }, BACKEND_URL);

    // Confirm starting point is the chat screen so End returns via router.back().
    await expect(page.getByPlaceholder(COMPOSER)).toBeVisible();

    await goTo(page, '/omni');

    // Connected state from real backend `session_ready` handshake.
    await expect(page.getByText('Live • liquid-lfm-omni')).toBeVisible();
    await expect(page.getByText('Listening...')).toBeVisible();

    // Send stays disabled while input is empty or whitespace-only.
    const input = page.getByTestId('omni-text-input');
    const sendBtn = page.getByTestId('omni-send-button');
    await expect(sendBtn).toHaveAttribute('aria-disabled', 'true');
    await input.fill('   ');
    await expect(sendBtn).toHaveAttribute('aria-disabled', 'true');

    // Submit a prompt and verify real streamed transcript + backend turn consumption.
    await input.fill('Give me a quick status check.');
    await expect(sendBtn).not.toHaveAttribute('aria-disabled', 'true');
    await sendBtn.click();

    await expect(input).toHaveValue('');
    await expect(page.getByText('Hello from Omni E2E session!')).toBeVisible();
    await expect.poll(async () => (await backendState(request)).remaining_turns).toBe(0);

    // Interrupt sends { type: 'interrupt' } and appends server-confirmed marker.
    await page.getByTestId('omni-interrupt-button').click();
    await expect(page.getByText(/Hello from Omni E2E session! \[interrupted\]/)).toBeVisible();

    // Mute/unmute toggle reflects local mic mute state (real mic capture is ADB-lane-only).
    const muteBtn = page.getByTestId('omni-mute-button');
    await expect(muteBtn).toContainText('Mute');
    await muteBtn.click();
    await expect(muteBtn).toContainText('Muted');
    await muteBtn.click();
    await expect(muteBtn).toContainText('Mute');

    // Clean exit disconnects and returns to chat.
    await page.getByTestId('omni-end-button').click();
    await expect(page.getByPlaceholder(COMPOSER)).toBeVisible();
  });
});
