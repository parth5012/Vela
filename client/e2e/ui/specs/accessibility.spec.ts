/**
 * Accessibility smoke coverage for the main client surfaces.
 *
 * Every screen is driven for real (Expo web + the deterministic backend) and
 * then inspected in the live DOM:
 *   - every visible interactive control must expose an accessible name,
 *   - every heading must have text, at most one level-1 heading per screen,
 *   - landmarks, when present, must be uniquely nameable (this web build does
 *     not emit ARIA landmarks yet, so presence is not mandated).
 *
 * Names are resolved like a browser would: aria-label, aria-labelledby,
 * rendered text, image alt, title, and (for text fields) the placeholder.
 * Unnamed controls are reported together with their tag/role so a failure
 * says exactly what to fix.
 */
import { test, expect, type Page } from '@playwright/test';
import { BACKEND_API_KEY, BACKEND_URL, COMPOSER, goTo, resetWorld, waitForControlHook } from '../e2e';

/**
 * Point the app at this run's backend. The default is 127.0.0.1:8123, but the
 * swarm assigns per-thread ports, so the URL travels in the query string.
 */
const SEED_CHAT_URL =
  `/?e2e_seed=chat&e2e_api_url=${encodeURIComponent(BACKEND_URL)}` +
  `&e2e_api_key=${encodeURIComponent(BACKEND_API_KEY)}`;

interface NamedElement {
  role: string;
  name: string;
  tag: string;
}

interface A11ySnapshot {
  controls: NamedElement[];
  headings: Array<{ level: string; text: string }>;
  landmarks: Array<{ role: string; name: string }>;
}

async function snapshot(page: Page): Promise<A11ySnapshot> {
  return page.evaluate(() => {
    const isVisible = (el: Element): boolean => {
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
        return false;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return false;
      // The closed drawer is parked off-screen; ignore it.
      if (rect.right < 0 || rect.bottom < 0 || rect.left > window.innerWidth + 50) return false;
      return true;
    };
    const isAriaHidden = (el: Element): boolean => {
      for (let node: Element | null = el; node; node = node.parentElement) {
        if (node.getAttribute('aria-hidden') === 'true') return true;
      }
      return false;
    };
    const accessibleName = (el: Element): string => {
      const ariaLabel = el.getAttribute('aria-label');
      if (ariaLabel && ariaLabel.trim()) return ariaLabel.trim();
      const labelledBy = el.getAttribute('aria-labelledby');
      if (labelledBy) {
        const text = labelledBy
          .split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent || '')
          .join(' ')
          .trim();
        if (text) return text;
      }
      const content = (el as HTMLElement).innerText || el.textContent || '';
      const text = content.replace(/\s+/g, ' ').trim();
      if (text) return text;
      const img = el.querySelector('img[alt]');
      if (img) return (img.getAttribute('alt') || '').trim();
      const title = el.getAttribute('title');
      if (title) return title.trim();
      // A placeholder is the last-resort name for a bare text field.
      return (el.getAttribute('placeholder') || '').trim();
    };
    const collect = (selector: string): Element[] =>
      [...document.querySelectorAll(selector)].filter((el) => isVisible(el) && !isAriaHidden(el));

    const CONTROL_ROLES = [
      'button',
      'link',
      'tab',
      'menuitem',
      'menuitemcheckbox',
      'menuitemradio',
      'switch',
      'checkbox',
      'radio',
      'combobox',
      'textbox',
      'searchbox',
      'slider',
      'spinbutton',
      'option',
      'treeitem',
    ];
    const controls: NamedElement[] = [];
    const seen = new Set<Element>();
    const push = (el: Element, role: string): void => {
      if (seen.has(el)) return;
      seen.add(el);
      controls.push({ role, name: accessibleName(el), tag: el.tagName.toLowerCase() });
    };
    for (const role of CONTROL_ROLES) {
      for (const el of collect(`[role="${role}"]`)) push(el, role);
    }
    // Native elements carry implicit roles that never appear as attributes.
    for (const el of collect('button')) push(el, 'button');
    for (const el of collect('a[href]')) push(el, 'link');
    for (const el of collect('textarea')) push(el, 'textbox');
    for (const el of collect('select')) push(el, 'combobox');
    for (const el of collect('input')) {
      const type = (el.getAttribute('type') || 'text').toLowerCase();
      const implicitRole =
        type === 'checkbox'
          ? 'checkbox'
          : type === 'radio'
            ? 'radio'
            : type === 'range'
              ? 'slider'
              : type === 'number'
                ? 'spinbutton'
                : type === 'search'
                  ? 'searchbox'
                  : type === 'submit' || type === 'button'
                    ? 'button'
                    : 'textbox';
      push(el, implicitRole);
    }

    const headings = collect('h1,h2,h3,h4,h5,h6,[role="heading"]').map((el) => {
      const ariaLevel = el.getAttribute('aria-level');
      return {
        level: ariaLevel ? `h${ariaLevel}` : el.tagName.toLowerCase(),
        text: ((el as HTMLElement).innerText || el.textContent || '').replace(/\s+/g, ' ').trim(),
      };
    });

    const landmarks: Array<{ role: string; name: string }> = [];
    const landmarkSelectors: Array<[string, string]> = [
      ['main', 'main,[role="main"]'],
      ['navigation', 'nav,[role="navigation"]'],
      ['banner', 'header,[role="banner"]'],
      ['contentinfo', 'footer,[role="contentinfo"]'],
      ['complementary', 'aside,[role="complementary"]'],
      ['search', 'search,[role="search"]'],
      ['form', 'form,[role="form"]'],
      ['region', '[role="region"]'],
    ];
    for (const [role, selector] of landmarkSelectors) {
      for (const el of collect(selector)) {
        landmarks.push({ role, name: accessibleName(el) });
      }
    }

    return { controls, headings, landmarks };
  });
}

/** Fail with a readable list when any visible control has no accessible name. */
async function expectNamedControls(page: Page, screen: string): Promise<A11ySnapshot> {
  const snapshotData = await snapshot(page);
  const unnamed = snapshotData.controls.filter((control) => !control.name);
  expect(
    unnamed,
    `${screen}: unnamed ${unnamed.map((c) => `${c.role} <${c.tag}>`).join(', ')}`,
  ).toEqual([]);
  return snapshotData;
}

/** Shared heading / landmark invariants for one screen. */
async function expectSaneStructure(page: Page, screen: string): Promise<void> {
  const { headings, landmarks } = await snapshot(page);

  const unnamedHeadings = headings.filter((heading) => !heading.text);
  expect(unnamedHeadings, `${screen}: headings without text`).toEqual([]);

  for (const level of new Set(headings.map((heading) => heading.level))) {
    const sameLevel = headings.filter((heading) => heading.level === level);
    expect(sameLevel.length, `${screen}: more than one heading at level ${level}`).toBeLessThanOrEqual(1);
  }

  const mainLandmarks = landmarks.filter((landmark) => landmark.role === 'main');
  expect(mainLandmarks.length, `${screen}: more than one main landmark`).toBeLessThanOrEqual(1);

  for (const role of new Set(landmarks.map((landmark) => landmark.role))) {
    const sameRole = landmarks.filter((landmark) => landmark.role === role);
    if (sameRole.length > 1) {
      const unnamed = sameRole.filter((landmark) => !landmark.name);
      expect(unnamed, `${screen}: repeated ${role} landmarks need names`).toEqual([]);
    }
  }
}

test.describe('Accessibility: main screens', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  test('chat screen exposes named controls and one top-level heading', async ({ page }) => {
    await page.goto(SEED_CHAT_URL);
    await waitForControlHook(page);
    await expect(page.getByPlaceholder(COMPOSER)).toBeVisible();

    const { controls, headings } = await expectNamedControls(page, 'chat');
    await expectSaneStructure(page, 'chat');

    // Key icon-only controls are reachable by role + name, not by position.
    for (const name of [
      'Show navigation menu',
      'Switch to Webview',
      'Toggle engine mode',
      'Attach images',
      'Hold to speak',
    ]) {
      await expect(page.getByRole('button', { name })).toBeVisible();
    }
    await expect(page.getByRole('button', { name: /Send message|Stop/ })).toBeVisible();

    expect(headings.filter((heading) => heading.level === 'h1')).toHaveLength(1);
    expect(headings[0].text).toBe('VELA');
    // The control scan saw the composer as a named textbox, not an anonymous one.
    expect(controls.some((control) => control.role === 'textbox' || control.role === 'searchbox')).toBe(true);
  });

  test('drawer navigation exposes named entries', async ({ page }) => {
    await page.goto(SEED_CHAT_URL);
    await waitForControlHook(page);

    await page.getByRole('button', { name: 'Show navigation menu' }).click();
    await expect(page.getByRole('button', { name: 'Close drawer' })).toBeVisible();

    await expectNamedControls(page, 'drawer');
    await expectSaneStructure(page, 'drawer');

    for (const name of [
      'Open Browser',
      '+ New Conversation',
      '💬 Chat',
      '🔄 Refresh Chats',
      '📋 Tasks',
      '📝 Journal',
      '🎙️ Omni Live',
      '🎨 Gallery',
      '⚡ Decisions',
      '⚙ Settings',
      'Close drawer',
    ]) {
      await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
    }
  });

  test('tasks screen exposes named controls and a single heading', async ({ page }) => {
    await page.goto(SEED_CHAT_URL);
    await waitForControlHook(page);
    await goTo(page, '/tasks');

    await expect(page.getByRole('heading', { name: 'Task Scheduler' })).toBeVisible();
    await expectNamedControls(page, 'tasks');
    await expectSaneStructure(page, 'tasks');

    for (const name of ['all tasks', 'active tasks', 'paused tasks', 'Create task']) {
      await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
    }
  });

  test('settings hub exposes named controls and sane structure', async ({ page }) => {
    await page.goto(SEED_CHAT_URL);
    await waitForControlHook(page);
    await goTo(page, '/settings');

    await expect(page.getByRole('button', { name: 'Back', exact: true })).toBeVisible();
    await expect(page.getByText('CONNECTION & ACCOUNTS').first()).toBeVisible();

    await expectNamedControls(page, 'settings hub');
    await expectSaneStructure(page, 'settings hub');
  });

  test('browser screen exposes named controls and a single heading', async ({ page }) => {
    await page.goto(SEED_CHAT_URL);
    await waitForControlHook(page);
    await goTo(page, '/browser');

    await expect(page.getByRole('heading', { name: 'Browser' })).toBeVisible();
    await expectNamedControls(page, 'browser');
    await expectSaneStructure(page, 'browser');

    for (const name of ['Go', 'Back', 'Forward', 'Refresh', 'Cookie Sync', 'Return to chat']) {
      await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
    }
    await expect(page.getByPlaceholder('Enter URL...')).toBeVisible();
  });
});
