/**
 * Populated Journal surface.
 *
 * The Journal screen on this branch is a read-only list: it has no separate
 * detail route and the backend exposes no check-in delete endpoint
 * (POST /api/checkins, GET /api/checkins, GET /api/checkins/summary only).
 * The real, web-testable lifecycle is therefore:
 *
 *   create  - POST a check-in through the same API the chat tool uses
 *   detail  - every stored field (date, win, carrying, note) renders inline
 *   update  - a same-day check-in replaces the earlier row (no duplicate)
 *   persist - entries still render after a full page reload
 *
 * The reload is deliberately a real one: the in-browser SQLite shim is
 * in-memory, so surviving entries prove the backend merge path.
 */
import { test, expect, type APIRequestContext } from '@playwright/test';
import {
  BACKEND_API_KEY,
  BACKEND_URL,
  appUrl,
  chatState,
  goTo,
  resetWorld,
  waitForControlHook,
} from '../e2e';

// The E2E backend freezes its clock at 2026-01-01 (agent/testing/db.py), and
// the journal asks for a 14-day window, so these dates are inside the window.
const TODAY = '2026-01-01';
const YESTERDAY = '2025-12-31';
const JOURNAL_URL = `/journal?e2e_api_url=${encodeURIComponent(BACKEND_URL)}`;

async function postCheckin(
  request: APIRequestContext,
  conversationId: string,
  body: Record<string, unknown>,
): Promise<void> {
  const response = await request.post(`${BACKEND_URL}/api/checkins`, {
    headers: { Authorization: `Bearer ${BACKEND_API_KEY}` },
    data: { conversation_id: conversationId, ...body },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

test.describe('Populated Journal', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('check-ins render with their details, update in place, and survive a reload', async ({
    page,
    request,
  }) => {
    await page.goto(appUrl('chat'));
    await waitForControlHook(page);

    // Deterministic thread + conversation id for the check-in API.
    await page.evaluate(() => window.__VELA_E2E__!.seedChat({ clearFirst: true }));
    const conversationId = (await chatState(page)).threadId;
    expect(conversationId).toBeTruthy();

    await postCheckin(request, conversationId!, {
      date: TODAY,
      mood: 4,
      energy: 3,
      win: 'Shipped the journal spec',
      carrying: 'CI queue',
      note: 'First note',
    });
    await postCheckin(request, conversationId!, {
      date: YESTERDAY,
      mood: 2,
      energy: 5,
      win: 'Fixed the flaky test',
    });

    await goTo(page, JOURNAL_URL);

    // Detail fields render inline on each entry card.
    await expect(page.getByText(TODAY, { exact: true })).toBeVisible();
    await expect(page.getByText(YESTERDAY, { exact: true })).toBeVisible();
    await expect(page.getByText(/^Win: Shipped the journal spec$/)).toBeVisible();
    await expect(page.getByText(/^Carrying: CI queue$/)).toBeVisible();
    await expect(page.getByText('First note')).toBeVisible();
    await expect(page.getByText(/^Win: Fixed the flaky test$/)).toBeVisible();

    // Pattern cards come from the real /api/checkins/summary endpoint.
    await expect(page.getByText('Patterns')).toBeVisible();
    await expect(page.getByText('Avg mood', { exact: true })).toBeVisible();
    await expect(page.getByText(/2 check-in\(s\) in the last 14 days/)).toBeVisible();

    // Full reload: the in-memory SQLite cache is gone, so the list can only
    // come back from the backend merge.
    await page.reload();
    await waitForControlHook(page);
    await expect(page.getByText(/^Win: Shipped the journal spec$/)).toBeVisible();
    await expect(page.getByText(/^Win: Fixed the flaky test$/)).toBeVisible();

    // Same-day save replaces the row instead of adding a duplicate.
    await postCheckin(request, conversationId!, {
      date: TODAY,
      mood: 5,
      energy: 4,
      win: 'Shipped the journal spec',
      note: 'Updated after reload',
    });

    await page.reload();
    await waitForControlHook(page);
    await expect(page.getByText('Updated after reload')).toBeVisible();
    await expect(page.getByText('First note')).toHaveCount(0);
    await expect(page.getByText(TODAY, { exact: true })).toHaveCount(1);
  });
});
