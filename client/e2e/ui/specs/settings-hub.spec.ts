import { test, expect } from '@playwright/test';
import {
  BACKEND_API_KEY,
  BACKEND_URL,
  goTo,
  resetWorld,
  waitForControlHook,
} from '../e2e';

/**
 * B15: settings hub click-through.
 *
 * Every row of the hub is opened from the hub itself and its target screen
 * title is asserted, then navigation returns to the hub. Rows are located by
 * their unique hint line, so duplicate destinations (Plugins x2, About x2,
 * connection x2, appearance x2) are still exercised as separate rows.
 */

/** Boot URL that points the app at this run's backend (ports vary per swarm thread). */
function appUrl(): string {
  const query = new URLSearchParams({
    e2e_seed: 'chat',
    e2e_api_url: BACKEND_URL,
    e2e_api_key: BACKEND_API_KEY,
  });
  return `/?${query.toString()}`;
}

type BackControl = 'header' | 'gallery' | 'replay';

interface HubRow {
  hint: string;
  title: string;
  back: BackControl;
}

const BACK_CONTROLS: Record<BackControl, string> = {
  header: 'Back',
  gallery: 'Back to chat',
  replay: 'Close onboarding replay',
};

const GROUPS: Array<{ name: string; rows: HubRow[] }> = [
  {
    name: 'Connection & Accounts',
    rows: [
      { hint: 'URL, key, connection mode', title: 'Connection & Mode', back: 'header' },
      { hint: 'Gemini, OpenAI, Claude, OpenRouter, Groq', title: 'Cloud Providers', back: 'header' },
      { hint: 'Gmail · Calendar · Drive', title: 'Connection & Mode', back: 'header' },
    ],
  },
  {
    name: 'Permissions',
    rows: [
      { hint: 'App & agent permissions', title: 'Permissions', back: 'header' },
      { hint: 'Privileged ops · pairing guide', title: 'Shizuku Setup', back: 'header' },
    ],
  },
  {
    name: 'Appearance',
    rows: [
      { hint: '6 aurora atmospheres', title: 'Appearance', back: 'header' },
      { hint: '8 energies · 3 sizes', title: 'Appearance', back: 'header' },
    ],
  },
  {
    name: 'Agent',
    rows: [
      { hint: 'Agent, model, temperature, system prompt', title: 'Agent', back: 'header' },
      { hint: 'Browse and install plugin packs', title: 'Plugins', back: 'header' },
      { hint: 'Auto/Ask/Block safety settings', title: 'Device Agent Permissions', back: 'header' },
    ],
  },
  {
    name: 'Multimodal',
    rows: [
      { hint: 'Image attachments, privacy, limits', title: 'Multimodal Chat', back: 'header' },
      { hint: 'History, storage capacity, regeneration', title: 'Image Gallery', back: 'gallery' },
    ],
  },
  {
    name: 'Local AI',
    rows: [
      { hint: 'On-device inference, downloads', title: 'Local AI', back: 'header' },
      { hint: 'Schema in, typed JSON out — on-device', title: 'JSON Extraction', back: 'header' },
    ],
  },
  {
    name: 'Notifications',
    rows: [
      { hint: 'Quiet hours, channels, deferred delivery', title: 'Notifications', back: 'header' },
    ],
  },
  {
    name: 'Messaging',
    rows: [
      { hint: 'Welcome-view starter cards', title: 'Messaging', back: 'header' },
      { hint: 'Starter packs, install & uninstall', title: 'Plugins', back: 'header' },
      { hint: 'Schedule, sections, watch items', title: 'Daily Briefing', back: 'header' },
      { hint: 'Reminder time, days, mute', title: 'Daily Check-in', back: 'header' },
    ],
  },
  {
    name: 'About & Danger',
    rows: [
      { hint: 'Walk through setup and feature tour', title: 'Welcome to Vela', back: 'replay' },
      { hint: 'App info', title: 'About', back: 'header' },
      { hint: 'Reset server connection', title: 'About', back: 'header' },
    ],
  },
];

test.describe('Settings hub click-through (B15)', () => {
  for (const group of GROUPS) {
    test(`opens every row in ${group.name} and returns to the hub`, async ({ page, request }) => {
      await resetWorld(page, request);
      await page.goto(appUrl());
      await waitForControlHook(page);

      await goTo(page, '/settings');
      await expect(page.getByText('CONNECTION & ACCOUNTS').first()).toBeVisible();

      for (const row of group.rows) {
        await page.getByText(row.hint, { exact: true }).click();
        // Previous stack screens stay mounted (hidden), so only accept a
        // visible match for the pushed screen's title.
        await expect(
          page.getByText(row.title, { exact: true }).filter({ visible: true }).first(),
        ).toBeVisible();

        if (row.back === 'replay') {
          await page.getByLabel('Close onboarding replay').click();
          await expect(page.getByText('Welcome to Vela').filter({ visible: true })).toHaveCount(0);
          await goTo(page, '/settings');
        } else {
          await page
            .getByLabel(BACK_CONTROLS[row.back], { exact: true })
            .filter({ visible: true })
            .last()
            .click();
          if (row.back === 'gallery') {
            // Gallery's back control returns to chat, so reopen the hub.
            await goTo(page, '/settings');
          }
        }
        await expect(
          page.getByText('CONNECTION & ACCOUNTS').filter({ visible: true }).first(),
          `hub should be visible again after opening "${row.hint}"`,
        ).toBeVisible();
      }
    });
  }
});
