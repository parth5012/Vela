/**
 * Browser depth (backlog B20): URL navigation, back/forward affordances, AI
 * takeover and cross-screen concealment of the persistent WebView.
 *
 * Native-boundary caveat (B36): on Expo web `react-native-webview` renders an
 * unsupported-platform notice instead of a real WebView, so page loads,
 * history traversal and injected scripts cannot run here. This spec asserts
 * the web-visible contract (store plumbing, toolbar affordances, takeover
 * banner and concealment); real WebView navigation stays an ADB-harness item.
 */
import { test, expect, type Page } from '@playwright/test';
import {
  COMPOSER,
  browserState,
  goTo,
  resetWorld,
  seedBrowser,
  waitForControlHook,
} from '../e2e';

const WEBVIEW_PLACEHOLDER = 'React Native WebView does not support this platform.';

/**
 * Computed style of the persistent WebView container in `_layout.tsx` (the
 * absolutely positioned wrapper around the platform WebView). Concealment is
 * a layout-level invariant, so it is asserted on the DOM, not only the store.
 */
async function webviewContainerStyle(page: Page) {
  return page.evaluate((placeholder) => {
    const text = Array.from(document.querySelectorAll('div')).find(
      (node) => node.textContent?.trim() === placeholder,
    );
    if (!text) return null;
    let node: Element | null = text;
    while (node) {
      const style = window.getComputedStyle(node);
      if (style.position === 'absolute') {
        return {
          opacity: style.opacity,
          top: style.top,
          width: style.width,
          height: style.height,
          pointerEvents: style.pointerEvents,
        };
      }
      node = node.parentElement;
    }
    return null;
  }, WEBVIEW_PLACEHOLDER);
}

/** Encode a browser tool input the way the assistant emits it in chat. */
function webviewCall(input: Record<string, unknown>): string {
  const escaped = JSON.stringify(input).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `<call:webview_browser input="${escaped}">`;
}

/** Seed an assistant turn that triggers the AI-takeover effect in the chat screen. */
async function seedTakeoverTurn(page: Page, content: string): Promise<void> {
  await page.evaluate((message) => {
    window.__VELA_E2E__?.seedChat({
      threadId: 'browser-takeover-thread',
      title: 'Browser Takeover',
      messages: [{ role: 'assistant', content: message }],
    });
  }, content);
}

test.describe('Browser depth: navigation, AI takeover, concealment', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('navigates by URL and reflects back/forward history affordances', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);
    await goTo(page, '/browser');

    const back = page.getByLabel('Back', { exact: true });
    const forward = page.getByLabel('Forward', { exact: true });

    // Fresh browser: no history in either direction.
    await expect(back).toHaveAttribute('aria-disabled', 'true');
    await expect(forward).toHaveAttribute('aria-disabled', 'true');

    // The web lane has no WebView engine to report history, so seed exactly
    // what the native onNavigationStateChange would push into the store.
    // Keeping about:blank and the webview concealed leaves the toolbar
    // buttons genuinely clickable on web.
    await seedBrowser(page, {
      url: 'about:blank',
      title: '',
      isVisible: false,
      canGoBack: true,
      canGoForward: true,
    });
    await expect(back).not.toHaveAttribute('aria-disabled', 'true');
    await expect(forward).not.toHaveAttribute('aria-disabled', 'true');
    await back.click();
    await forward.click();

    await seedBrowser(page, { url: 'about:blank', canGoBack: false, canGoForward: false });
    await expect(back).toHaveAttribute('aria-disabled', 'true');
    await expect(forward).toHaveAttribute('aria-disabled', 'true');

    // URL-bar navigation updates the store and syncs the input.
    const urlInput = page.getByPlaceholder('Enter URL...');
    await urlInput.fill('https://news.ycombinator.com');
    await page.getByLabel('Go', { exact: true }).click();
    await expect(urlInput).toHaveValue('https://news.ycombinator.com');
    expect((await browserState(page)).url).toBe('https://news.ycombinator.com');
  });

  test('AI takeover opens the browser, and leaving for chat conceals the webview', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    await seedBrowser(page, {
      url: 'https://example.com',
      title: 'Example Domain',
      isVisible: true,
    });
    await seedTakeoverTurn(
      page,
      webviewCall({ conversation_id: 'e2e-conv', action: 'click', target: 'button.search' }),
    );

    // The takeover pushes the browser route and shows the AI status banner.
    await expect(page.getByPlaceholder('Enter URL...')).toHaveValue('https://example.com');
    await expect(page.getByText('Vela is browsing... Click element: button.search').first()).toBeVisible();
    expect((await browserState(page)).isVisible).toBe(true);

    // While the browser route owns the screen the persistent webview is placed.
    const visibleStyle = await webviewContainerStyle(page);
    expect(visibleStyle?.opacity).toBe('1');
    expect(visibleStyle?.top).toBe('148px');

    // Leaving for chat must conceal it again at the layout level, even though
    // this path (header toggle) never calls setVisible(false) itself.
    await page.getByTestId('header-route-toggle').filter({ visible: true }).click();
    await expect(page.getByPlaceholder(COMPOSER)).toBeVisible();
    await expect(page.getByText('Vela is browsing... Click element: button.search').first()).not.toBeVisible();

    expect(await webviewContainerStyle(page)).toEqual({
      opacity: '0',
      top: '-9999px',
      width: '1px',
      height: '1px',
      pointerEvents: 'none',
    });
  });

  test('a sensitive AI action waits for approval and Deny dismisses it', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    await seedBrowser(page, {
      url: 'https://shop.example.com',
      title: 'Checkout',
      isVisible: true,
    });
    await seedTakeoverTurn(
      page,
      webviewCall({ conversation_id: 'e2e-conv', action: 'submit_form', target: '#checkout' }),
    );

    await expect(page.getByText('Action Approval').first()).toBeVisible();
    await expect(page.getByText('Vela wants to: Submit form: #checkout')).toBeVisible();

    await page.getByLabel('Deny action').click();
    await expect(page.getByText('Action Approval').first()).not.toBeVisible();
    expect((await browserState(page)).isVisible).toBe(true);
  });
});
