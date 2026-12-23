/**
 * Hostile model output: markup and links from the LLM must render inert.
 */
import { test, expect } from '@playwright/test';
import {
  scriptBackend,
  waitForControlHook,
  waitForIdle,
  resetWorld,
} from '../e2e';

test.describe('Hostile model output', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('script tags in the reply never execute', async ({ page, request }) => {
    await scriptBackend(request, [
      ['Result: ', '<script>window.__xss = 1</script>', ' done'],
    ]);
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    await page.getByPlaceholder(/Ask Vela anything|Ask a question or request a task/).fill('Show hostile markup');
    await page.getByLabel('Send message').first().click();
    await waitForIdle(page);

    const xss = await page.evaluate(() => (window as unknown as { __xss?: number }).__xss);
    expect(xss).toBeUndefined();
  });

  test('javascript: links are never rendered as executable anchors', async ({ page, request }) => {
    await scriptBackend(request, [
      ['Try ', '[this link](javascript:window.__xssLink=1)', ' instead'],
    ]);
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);

    await page.getByPlaceholder(/Ask Vela anything|Ask a question or request a task/).fill('Show hostile link');
    await page.getByLabel('Send message').first().click();
    await waitForIdle(page);

    const badLinks = await page.evaluate(() =>
      Array.from(document.querySelectorAll('a')).filter((a) =>
        (a.getAttribute('href') || '').toLowerCase().startsWith('javascript:'),
      ).length,
    );
    expect(badLinks).toBe(0);
    const xss = await page.evaluate(() => (window as unknown as { __xssLink?: number }).__xssLink);
    expect(xss).toBeUndefined();
  });
});
