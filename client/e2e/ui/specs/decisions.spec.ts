/**
 * Liquid Decision (d1) surface.
 *
 * Three real states, all web-testable without the external Liquid API:
 *   1. the d1 workbench: question-type chips drive the form, execution-target
 *      chips drive the cost estimate;
 *   2. a completed d1 card seeded into chat through the real message parser,
 *      whose compact "Results" action opens /decisions;
 *   3. the run lifecycle: submit a choice decision -> consent dialog ->
 *      cancel -> the card status updates to cancelled with a Retry action,
 *      then Clear returns the screen to its empty state.
 *
 * A successful evaluation needs the Liquid cloud API (or llama.rn on device),
 * so completion is covered by Jest/native lanes, not here.
 */
import { test, expect } from '@playwright/test';
import { appUrl, goTo, resetWorld, waitForControlHook } from '../e2e';

function escapeCallTagAttribute(raw: string): string {
  return raw
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e');
}

const DECISION_ENVELOPE = {
  ok: true,
  executionId: 'dec_e2e_choice',
  mode: 'cloud',
  model: 'd1.2',
  estimate: {
    model: 'd1.2',
    estimatedTextTokens: 320,
    estimatedImageTokens: 0,
    estimatedAudioTokens: 0,
    estimatedTotalTokens: 320,
    estimatedCostUsd: 0.0002,
    payloadBytes: 512,
    isLargeInput: false,
    warnings: [],
  },
  questions: {
    q1: {
      type: 'choice',
      instructions: 'Select team',
      criteria: { billing: 'Billing', infrastructure: 'Infrastructure', support: 'Support' },
    },
  },
  stateSummary: 'Server alert: billing API latency spiked to 2.4s in us-east-1.',
  response: {
    model: 'd1.2',
    answers: {
      q1: {
        type: 'choice',
        choice: 'infrastructure',
        confidence: 0.91,
        probabilities: { infrastructure: 0.91, billing: 0.06, support: 0.03 },
      },
    },
    usage: { input_tokens: 320, output_tokens: 0, cost: 0.0002 },
  },
  executedAt: '2026-01-01T12:00:00.000Z',
};

function liquidDecisionCallTag(): string {
  const input = JSON.stringify({ questions: DECISION_ENVELOPE.questions });
  return `<call:liquid_decision input="${escapeCallTagAttribute(input)}">${JSON.stringify(
    DECISION_ENVELOPE,
  )}</call:liquid_decision>`;
}

test.describe('Liquid Decisions', () => {
  test.beforeEach(async ({ page, request }) => {
    await resetWorld(page, request);
    await page.goto(appUrl('chat'));
    await waitForControlHook(page);
  });

  test('workbench switches question types and execution targets', async ({ page }) => {
    await goTo(page, '/decisions');

    await expect(page.getByText('Decision Results')).toBeVisible();
    await expect(page.getByText('No decisions evaluated in this session yet')).toBeVisible();
    await expect(page.getByText('Cloud Model')).toBeVisible();
    await expect(page.getByText('On-Device Model')).toBeVisible();

    // Choice is the default type and owns the extra options field.
    await expect(page.getByText('Choice Options (comma-separated)')).toBeVisible();
    await page.getByText('score', { exact: true }).click();
    await expect(page.getByText('Choice Options (comma-separated)')).toHaveCount(0);
    await page.getByText('choice', { exact: true }).click();
    await expect(page.getByText('Choice Options (comma-separated)')).toBeVisible();

    // With no Liquid key, Auto previews the free on-device engine; explicit
    // target chips switch the estimate between local and priced cloud.
    await expect(page.getByText(/\(on-device\)/)).toBeVisible();
    await page.getByText('Cloud d1.2', { exact: true }).click();
    await expect(page.getByText(/\(on-device\)/)).toHaveCount(0);
    await page.getByText('On-Device', { exact: true }).click();
    await expect(page.getByText(/\(on-device\)/)).toBeVisible();
  });

  test('submitting a choice asks for consent; cancelling updates the card and clearing resets', async ({
    page,
  }) => {
    await goTo(page, '/decisions');
    await page.getByTestId('run-decision-button').click();

    await expect(page.getByText('⚡ Run Liquid Decision?')).toBeVisible();
    await expect(page.getByText('Questions', { exact: true })).toBeVisible();
    await expect(page.getByText('1 (choice)')).toBeVisible();
    await expect(page.getByText('Estimated Input')).toBeVisible();

    await page.getByTestId('decision-consent-cancel').click();

    await expect(page.getByText('Decision Cancelled')).toBeVisible();
    await expect(
      page.getByTestId('decision-error-state').getByText('Decision execution cancelled by user.'),
    ).toBeVisible();
    await expect(page.getByLabel('Retry liquid decision')).toBeVisible();

    await page.getByText('Clear', { exact: true }).click();
    await expect(page.getByText('No decisions evaluated in this session yet')).toBeVisible();
  });

  test('completed d1 card seeded in chat opens the results screen', async ({ page }) => {
    await page.evaluate(
      (tag) =>
        window.__VELA_E2E__!.seedChat({
          clearFirst: true,
          messages: [{ role: 'assistant', content: tag }],
        }),
      liquidDecisionCallTag(),
    );

    await expect(page.getByTestId('liquid-decision-card')).toBeVisible();
    await expect(page.getByText('Decision Result')).toBeVisible();
    await expect(page.getByText('CLOUD D1')).toBeVisible();
    await expect(page.getByText('Confidence 91%')).toBeVisible();
    await expect(page.getByText('infrastructure').first()).toBeVisible();

    await page.getByText('Results', { exact: true }).click();
    await expect(page.getByText('Decision Results', { exact: true })).toBeVisible();
  });
});
