/**
 * RAM auto-config (backlog B22): every device tier renders the capability card
 * and the matching recommendation, the recommendation can be applied, and a
 * single model can be overridden afterwards.
 *
 * Native-boundary caveat: web can only seed a RAM value. Real memory detection
 * (expo-device `totalMemory`) stays an ADB-harness item.
 */
import { test, expect } from '@playwright/test';
import {
  goTo,
  resetWorld,
  seedSettings,
  settingsState,
  waitForControlHook,
} from '../e2e';

const GB = 1024 ** 3;

const TIERS = [
  {
    ramGb: 3,
    label: 'Entry (≤4 GB)',
    name: 'Entry',
    model: 'SmolLM 135M',
    contextSize: 1024,
    maxTokens: 256,
  },
  {
    ramGb: 5,
    label: 'Mid-Tier (4–6 GB)',
    name: 'Mid-Tier',
    model: 'Qwen2.5 0.5B',
    contextSize: 2048,
    maxTokens: 512,
  },
  {
    ramGb: 7,
    label: 'Performance (6–8 GB)',
    name: 'Performance',
    model: 'Qwen2.5 1.5B (GGUF)',
    contextSize: 4096,
    maxTokens: 1024,
  },
  {
    ramGb: 12,
    label: 'Flagship (>8 GB)',
    name: 'Flagship',
    model: 'Qwen2.5 1.5B (GGUF)',
    contextSize: 8192,
    maxTokens: 4096,
  },
] as const;

test.describe('RAM auto-config', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
  });

  for (const tier of TIERS) {
    test(`seeds ${tier.name} RAM and shows its recommendation`, async ({ page }) => {
      await page.goto('/?e2e_seed=chat');
      await waitForControlHook(page);
      await seedSettings(page, { detectedRamBytes: tier.ramGb * GB });
      await goTo(page, '/settings/local-ai');

      await expect(page.getByLabel(`Device Tier: ${tier.label}`)).toBeVisible();
      await expect(page.getByText(`${tier.ramGb.toFixed(1)} GB physical memory`)).toBeVisible();
      await expect(
        page.getByText(`Optimized for your ${tier.name} device (${tier.label})`),
      ).toBeVisible();
      await expect(page.getByText(`• Model: ${tier.model}`)).toBeVisible();
      await expect(page.getByText(`• Context window: ${tier.contextSize} tokens`)).toBeVisible();
      await expect(page.getByText(`• Max outputs: ${tier.maxTokens} tokens`)).toBeVisible();
    });
  }

  test('applies the recommendation and overrides one model', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);
    await seedSettings(page, { detectedRamBytes: 12 * GB });
    await goTo(page, '/settings/local-ai');

    await expect(page.getByText('Recommended Configuration')).toBeVisible();
    await page.getByLabel('Accept Recommended').click();
    await expect(page.getByLabel('Recommended configuration applied')).toBeVisible();
    await expect(page.getByText('Optimized for Flagship Tier')).toBeVisible();

    const applied = await settingsState(page);
    expect(applied.localModelName).toBe('Qwen2.5 1.5B (GGUF)');
    expect(applied.localContextSize).toBe(8192);
    expect(applied.localMaxTokens).toBe(4096);
    expect(applied.localConfigAutoApplied).toBe(true);

    // Switch to a lighter model, then override only that model's context size.
    await page.getByRole('button', { name: /^SmolLM 135M/ }).click();
    await expect(page.getByLabel('Context Size (Tokens)')).toBeVisible();
    await page.getByLabel('Context Size (Tokens)').fill('2048');
    await page.getByLabel('Context Size (Tokens)').press('Tab');

    const overridden = await settingsState(page);
    expect(overridden.localModelName).toBe('SmolLM 135M');
    expect(overridden.localContextSize).toBe(2048);
    expect(overridden.modelOverrides?.['SmolLM 135M']?.contextSize).toBe(2048);
    // The other model keeps no override.
    expect(overridden.modelOverrides?.['Qwen2.5 1.5B (GGUF)']).toBeUndefined();

    await expect(page.getByText('Customized', { exact: true })).toBeVisible();
    await expect(page.getByText('Custom overrides saved for SmolLM 135M.')).toBeVisible();
  });

  test('unknown RAM falls back to the unknown-tier card and hides the banner', async ({ page }) => {
    await page.goto('/?e2e_seed=chat');
    await waitForControlHook(page);
    await seedSettings(page, { detectedRamBytes: 0 });
    await goTo(page, '/settings/local-ai');

    await expect(page.getByLabel('Device Tier: RAM Unknown')).toBeVisible();
    await expect(page.getByText('RAM: Unknown')).toBeVisible();
    await expect(
      page.getByText(/couldn't read your device's total memory/i),
    ).toBeVisible();
    // No recommendation is fabricated without a real RAM reading.
    await expect(page.getByText('Recommended Configuration')).toHaveCount(0);
  });
});
