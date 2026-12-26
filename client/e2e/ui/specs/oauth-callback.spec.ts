import { test, expect, type APIRequestContext } from '@playwright/test';
import {
  BACKEND_API_KEY,
  BACKEND_URL,
  configState,
  oauthState,
  resetWorld,
  waitForControlHook,
} from '../e2e';

/**
 * B08: `/oauth-callback` route.
 *
 * The route is driven by real backend state: the success path stores Google
 * tokens through the production `/oauth/token` endpoint and lets the screen
 * poll `/oauth/token/status`; the error paths assert the verdict screens and
 * that the persisted Google auth state is not falsely marked connected.
 */

const AUTH = { Authorization: `Bearer ${BACKEND_API_KEY}` };
const PERSIST_KEY = 'vela-google-auth-storage';

/** Boot URL that points the app at this run's backend (ports vary per swarm thread). */
function appUrl(path: string, params: Record<string, string> = {}): string {
  const query = new URLSearchParams({
    e2e_api_url: BACKEND_URL,
    e2e_api_key: BACKEND_API_KEY,
    ...params,
  });
  return `${path}?${query.toString()}`;
}

async function revokeGoogleTokens(request: APIRequestContext): Promise<void> {
  const response = await request.post(`${BACKEND_URL}/oauth/token/revoke`, {
    headers: AUTH,
    data: { conversation_id: 'e2e-oauth-callback' },
  });
  expect(response.ok()).toBe(true);
}

async function storeGoogleTokens(request: APIRequestContext): Promise<void> {
  const response = await request.post(`${BACKEND_URL}/oauth/token`, {
    headers: AUTH,
    data: {
      conversation_id: 'e2e-oauth-callback',
      access_token: 'e2e-access-token',
      refresh_token: 'e2e-refresh-token',
      expiry: '2026-12-31T23:59:59Z',
      scopes: ['openid', 'email', 'gmail.modify'],
    },
  });
  expect(response.ok()).toBe(true);
}

async function persistedGoogleAuth(page: import('@playwright/test').Page): Promise<any | null> {
  return page.evaluate((key) => {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw)?.state ?? null : null;
  }, PERSIST_KEY);
}

test.describe('OAuth callback route (B08)', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('success verdict shows the account and persists the backend connection', async ({ page, request }) => {
    await revokeGoogleTokens(request);
    await storeGoogleTokens(request);

    await page.goto(appUrl('/oauth-callback'));
    await waitForControlHook(page);

    await expect(page.getByText('Authorized successfully')).toBeVisible();
    await expect(page.getByText('Google User')).toBeVisible();
    await expect(page.getByText('Return to chat')).toBeVisible();
    await expect(page.getByText('Secured by Google OAuth')).toBeVisible();

    const state = await oauthState(page);
    expect(state.isConnected).toBe(true);

    await expect.poll(async () => (await persistedGoogleAuth(page))?.backendConnected).toBe(true);

    await page.getByText('Return to chat').first().click();
    await expect(page.getByPlaceholder(/Ask Vela anything|Ask a question or request a task/)).toBeVisible();
  });

  test('error verdict shows the message and leaves auth disconnected', async ({ page, request }) => {
    await revokeGoogleTokens(request);

    await page.goto(appUrl('/oauth-callback', { status: 'error', message: 'Access denied by Google' }));
    await waitForControlHook(page);

    await expect(page.getByText('Authorization failed')).toBeVisible();
    await expect(page.getByText('Your Google account is not connected to Vela.')).toBeVisible();
    await expect(page.getByText('Access denied by Google')).toBeVisible();
    await expect(page.getByText('Try again')).toBeVisible();
    await expect(page.getByText('Troubleshoot')).toBeVisible();

    expect((await oauthState(page)).isConnected).toBe(false);
    expect((await persistedGoogleAuth(page))?.backendConnected ?? null).not.toBe(true);
  });

  test('error status wins without polling even when the backend reports connected', async ({ page, request }) => {
    await revokeGoogleTokens(request);
    await storeGoogleTokens(request);
    const status = await request.get(`${BACKEND_URL}/oauth/token/status`, { headers: AUTH });
    expect((await status.json()).connected).toBe(true);

    await page.goto(appUrl('/oauth-callback', { status: 'error' }));
    await waitForControlHook(page);

    await expect(page.getByText('Authorization failed')).toBeVisible();
    // The success-only account row never renders on an error verdict.
    await expect(page.getByText('Google User')).toHaveCount(0);
    expect((await oauthState(page)).isConnected).toBe(false);
    expect((await persistedGoogleAuth(page))?.backendConnected ?? null).not.toBe(true);
  });

  test('missing server config renders the error verdict with a config message', async ({ page }) => {
    await page.goto('/oauth-callback?e2e_unconfigured=1');
    await waitForControlHook(page);

    await expect(page.getByText('Authorization failed')).toBeVisible();
    await expect(page.getByText('Server URL or API Key is not configured.')).toBeVisible();

    const config = await configState(page);
    expect(config.isConfigured).toBe(false);

    // Try again is a no-op without a server URL.
    await page.getByText('Try again').click();
    await expect(page.getByText('Authorization failed')).toBeVisible();
  });
});
