import { test, expect, type Page, type TestInfo } from '@playwright/test';
import {
  COMPOSER,
  waitForControlHook,
  seedThreads,
  seedBrowser,
  resetWorld,
  resetMetrics,
  metricsState,
  goTo,
} from '../ui/e2e';

/**
 * Advisory visual baselines at 360x640 (#678).
 *
 * Every screen is reached through the real Expo web app, driven by the E2E
 * control hook (no fetch mocks). Baselines committed from the Linux CI
 * container are canonical; runs on any other platform are advisory only.
 */

const VISUAL_BACKEND_URL =
  process.env.E2E_BACKEND_URL ||
  `http://127.0.0.1:${process.env.E2E_BACKEND_PORT || 8123}`;

function seedUrl(seed: string): string {
  const params = new URLSearchParams({ e2e_seed: seed });
  if (seed !== 'setup' && VISUAL_BACKEND_URL !== 'http://127.0.0.1:8123') {
    params.set('e2e_api_url', VISUAL_BACKEND_URL);
  }
  return `/?${params.toString()}`;
}

/** Open a seeded route and wait until the in-browser seed has been applied. */
async function openSeeded(page: Page, seed = 'chat'): Promise<void> {
  await page.goto(seedUrl(seed));
  await waitForControlHook(page);
  // The loader configures the app and applies the seed asynchronously after
  // installing the hook; a seeded chat always creates at least one thread.
  await page.waitForFunction(() => {
    const api = window.__VELA_E2E__;
    return Boolean(api && api.getThreadsState().threads.length > 0);
  });
  // Expo web ships no custom fonts today, but awaiting the font set keeps text
  // metrics stable if one is ever added.
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
}

/**
 * Wait until every JS-driven animation around `text` rests at its end state.
 * `toHaveScreenshot` already fast-forwards CSS animations; this covers RN
 * `Animated` values that CSS cannot reach. Matches are found by exact text
 * content, then their ancestor transform chain is polled.
 */
async function settleSurface(page: Page, text: string): Promise<void> {
  await expect
    .poll(async () =>
      page.evaluate((needle) => {
        const node = [...document.querySelectorAll('*')].find(
          (el) => el.textContent === needle,
        );
        let el: HTMLElement | null = node as HTMLElement | null;
        while (el) {
          const transform = getComputedStyle(el).transform;
          if (transform !== 'none' && transform !== 'matrix(1, 0, 0, 1, 0, 0)') {
            return transform;
          }
          el = el.parentElement;
        }
        return 'settled';
      }, text),
    )
    .toBe('settled');
}

/**
 * Wait for the navigation drawer's slide transition to reach its open resting
 * offset. Unlike the surfaces handled by `settleSurface`, the open drawer is
 * permanently translated by its width (290px); the transform never returns to
 * identity, so we assert the open end state instead.
 */
async function settleDrawerOpen(page: Page): Promise<void> {
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const node = [...document.querySelectorAll('*')].find(
          (el) => el.textContent === 'Recent Chats',
        );
        let el: HTMLElement | null = node as HTMLElement | null;
        while (el) {
          const transform = getComputedStyle(el).transform;
          if (transform !== 'none' && transform !== 'matrix(1, 0, 0, 1, 0, 0)') {
            return transform;
          }
          el = el.parentElement;
        }
        return 'none';
      }),
    )
    .toBe('matrix(1, 0, 0, 1, 290, 0)');
}

/**
 * First transformed ancestor of `text` (or 'none'). Under reduced motion the
 * surfaces that slide in render no transform at all; under normal motion the
 * same element carries the animated translate.
 */
async function firstAncestorTransform(page: Page, text: string): Promise<string> {
  return page.evaluate((needle) => {
    const node = [...document.querySelectorAll('*')].find(
      (el) => el.textContent === needle,
    );
    let el: HTMLElement | null = node as HTMLElement | null;
    while (el) {
      const transform = getComputedStyle(el).transform;
      if (transform !== 'none') return transform;
      el = el.parentElement;
    }
    return 'none';
  }, text);
}

const isReducedMotionProject = (testInfo: TestInfo): boolean =>
  testInfo.project.name === 'visual-reduced-motion';

test.describe('Advisory Visual Baselines (360x640)', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('setup', async ({ page }) => {
    await page.goto('/?e2e_seed=setup');
    await waitForControlHook(page);
    await expect(page.getByText('Welcome to Vela').first()).toBeVisible();
    await expect(page).toHaveScreenshot('setup.png');
  });

  test('chat-empty', async ({ page }) => {
    await openSeeded(page);
    await expect(page.getByPlaceholder(COMPOSER)).toBeVisible();
    await page.waitForTimeout(600);
    await expect(page).toHaveScreenshot('chat-empty.png');
  });

  test('chat-thread', async ({ page }) => {
    await openSeeded(page);

    await seedThreads(page, [
      {
        id: 'thread-visual-demo',
        title: 'Status Report',
        messages: [
          {
            role: 'user',
            content: 'What is the status of system services?',
            created_at: '2026-01-01T18:14:00.000Z',
          },
          {
            role: 'assistant',
            content: 'All services are running normally with optimal response latency.',
            created_at: '2026-01-01T18:15:00.000Z',
          },
        ],
      },
    ]);

    await expect(page.getByText('All services are running normally').first()).toBeVisible();
    await expect(page).toHaveScreenshot('chat-thread.png');
  });

  test('settings-appearance', async ({ page }) => {
    await openSeeded(page);
    await goTo(page, '/settings/appearance');
    await expect(page.getByText('Color Scheme').first()).toBeVisible();
    await expect(page).toHaveScreenshot('settings-appearance.png');
  });

  test('tasks-empty', async ({ page }) => {
    await openSeeded(page);
    await goTo(page, '/tasks');
    await expect(page.getByText('Task Scheduler').first()).toBeVisible();
    await expect(page).toHaveScreenshot('tasks-empty.png');
  });

  test('settings-performance', async ({ page }) => {
    await page.goto(seedUrl('chat'));
    await waitForControlHook(page);
    await expect
      .poll(async () => (await metricsState(page)).snapshot.samples.length, { timeout: 15_000 })
      .toBeGreaterThan(0);
    await goTo(page, '/settings/performance');
    await expect(page.getByText('Status', { exact: true })).toBeVisible();
    await resetMetrics(page);
    await page.getByLabel('Refresh performance snapshot').click();
    await expect(page.getByText('No data recorded yet')).toBeVisible();
    await expect(page.getByText('0 / 1000')).toBeVisible();
    await expect(page).toHaveScreenshot('settings-performance.png');
  });

  test('settings-hub', async ({ page }) => {
    await openSeeded(page);
    await goTo(page, '/settings');
    await expect(page.getByText('CONNECTION & ACCOUNTS').first()).toBeVisible();
    await expect(page.getByText('Server & API Key').first()).toBeVisible();
    await settleSurface(page, 'CONNECTION & ACCOUNTS');
    await expect(page).toHaveScreenshot('settings-hub.png');
  });

  test('thread-drawer', async ({ page }) => {
    await openSeeded(page);
    // Two rows, one pinned and one active, so the drawer renders every state.
    await seedThreads(page, [
      {
        id: 'thread-visual-pinned',
        title: 'Quarterly Planning',
        isPinned: true,
        messages: [{ role: 'user', content: 'Summarize the quarterly plan.' }],
      },
      {
        id: 'thread-visual-recent',
        title: 'Release Checklist',
        isPinned: false,
        messages: [{ role: 'assistant', content: 'The release checklist is ready.' }],
      },
    ]);

    await page.getByLabel('Show navigation menu').click();
    await expect(page.getByText('Recent Chats').first()).toBeVisible();
    await expect(page.getByText('Quarterly Planning').first()).toBeVisible();
    await settleDrawerOpen(page);
    await expect(page).toHaveScreenshot('thread-drawer.png');
  });

  test('journal-empty', async ({ page }) => {
    await openSeeded(page);
    await goTo(page, '/journal');
    await expect(page.getByText('Journal').first()).toBeVisible();
    await expect(page.getByText(/No check-ins yet/)).toBeVisible();
    await settleSurface(page, 'Recent entries');
    await expect(page).toHaveScreenshot('journal-empty.png');
  });

  test('gallery-empty', async ({ page }) => {
    await openSeeded(page);
    await goTo(page, '/gallery');
    await expect(page.getByText('Image Gallery').first()).toBeVisible();
    await expect(page.getByText('No generated images yet')).toBeVisible();
    await settleSurface(page, 'Image Gallery');
    await expect(page).toHaveScreenshot('gallery-empty.png');
  });

  test('decisions-workbench', async ({ page }) => {
    await openSeeded(page);
    await goTo(page, '/decisions');
    await expect(page.getByText('Decision Results').first()).toBeVisible();
    await expect(page.getByText('Evaluate Structured Decision').first()).toBeVisible();
    await expect(page.getByText('No decisions evaluated in this session yet')).toBeVisible();
    await settleSurface(page, 'Decision Results');
    await expect(page).toHaveScreenshot('decisions-workbench.png');
  });

  test('browser-loaded', async ({ page }) => {
    await openSeeded(page);
    await seedBrowser(page, {
      url: 'https://example.com',
      title: 'Example Domain',
      isVisible: true,
    });
    await goTo(page, '/browser');

    await expect(page.getByPlaceholder('Enter URL...')).toHaveValue('https://example.com');
    // Expo web has no native WebView: the mounted webview component renders a
    // deterministic placeholder instead of loading example.com over the network.
    await expect(
      page.getByText('React Native WebView does not support this platform.').first(),
    ).toBeVisible();
    await expect(page).toHaveScreenshot('browser-loaded.png');
  });

  test('reduced motion: message options opens settled', async ({ page }, testInfo) => {
    const reduced = isReducedMotionProject(testInfo);
    expect(
      await page.evaluate(
        () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      ),
    ).toBe(reduced);

    await openSeeded(page);
    await seedThreads(page, [
      {
        id: 'thread-visual-motion',
        title: 'Motion Probe',
        messages: [
          {
            role: 'assistant',
            content: 'Message options motion probe.',
          },
        ],
      },
    ]);

    // Long press opens Message Options (delayLongPress default 500ms).
    await page.getByText('Message options motion probe.').first().click({ delay: 650 });
    await expect(page.getByText('Message Options').first()).toBeVisible();
    await expect(page.getByText('Copy Message').first()).toBeVisible();

    const transform = await firstAncestorTransform(page, 'Message Options');
    if (reduced) {
      // The sheet renders no transform at all under reduced motion: the
      // translateY entrance is replaced by an immediate end state.
      expect(transform).toBe('none');
      await expect(page).toHaveScreenshot('message-options-reduced.png');
    } else {
      // Sanity check that the probe is not vacuous: the same sheet is
      // transform-driven when motion is allowed.
      expect(transform).not.toBe('none');
    }
  });

  test('reduced motion: setup connect cards settle immediately', async ({ page }, testInfo) => {
    const reduced = isReducedMotionProject(testInfo);
    expect(
      await page.evaluate(
        () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      ),
    ).toBe(reduced);

    await page.goto('/?e2e_seed=setup');
    await waitForControlHook(page);
    await expect(page.getByText('Welcome to Vela').first()).toBeVisible();
    // Let useReducedMotion()'s initial AccessibilityInfo check settle before advancing.
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );

    await page.getByLabel('Get started').click();
    await expect(page.getByText('Connect to Server').first()).toBeVisible();
    await expect(page.getByText('Run Standalone').first()).toBeVisible();

    if (reduced) {
      // Fork cards immediately land at opacity 1 and translateY(0) with zero travel.
      const motion = await page.evaluate(() => {
        const node = [...document.querySelectorAll('*')].find(
          (el) => el.textContent === 'Connect to Server',
        );
        let el: HTMLElement | null = node as HTMLElement | null;
        while (el) {
          const style = getComputedStyle(el);
          if (style.transform !== 'none') {
            return { opacity: style.opacity, transform: style.transform };
          }
          el = el.parentElement;
        }
        return null;
      });
      expect(motion).toEqual({ opacity: '1', transform: 'matrix(1, 0, 0, 1, 0, 0)' });
    } else {
      await settleSurface(page, 'Connect to Server');
    }
  });
});
