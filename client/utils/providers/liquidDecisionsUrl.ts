export const LIQUID_DECISIONS_BASE_URL = 'https://api.liquid.ai/decisions';

export type LiquidDecisionsUrlParseResult =
  | { ok: true; url: string }
  | { ok: false; error: string };

/**
 * Pure validator and `/decisions` normalizer shared between store setters and
 * the Liquid Decisions provider without introducing store<->errors cycles.
 */
export function parseLiquidDecisionsBaseUrl(
  configuredBaseUrl?: string
): LiquidDecisionsUrlParseResult {
  const raw = (configuredBaseUrl || '').trim().replace(/\/+$/, '');
  if (!raw) return { ok: true, url: LIQUID_DECISIONS_BASE_URL };

  if (/\s/.test(raw)) {
    return { ok: false, error: 'Decisions Base URL is not a valid URL.' };
  }

  const schemeMatch = raw.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/);
  const hasHttpScheme = /^https?:\/\//i.test(raw);
  if (schemeMatch && !hasHttpScheme && !/^\d+(?:\/|$)/.test(raw.slice(schemeMatch[0].length))) {
    return { ok: false, error: 'Decisions Base URL must use http:// or https://.' };
  }

  const withScheme = hasHttpScheme ? raw : `https://${raw}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return { ok: false, error: 'Decisions Base URL is not a valid URL.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Decisions Base URL must use http:// or https://.' };
  }
  if (!parsed.hostname || parsed.username || parsed.password) {
    return {
      ok: false,
      error: 'Decisions Base URL must include a valid host without embedded credentials.',
    };
  }

  const path = parsed.pathname.replace(/\/+$/, '');
  if (path.endsWith('/decisions')) {
    return { ok: true, url: `${parsed.origin}${path}` };
  }
  if (path === '' || path === '/v1' || path === '/openai/v1' || path === '/openai') {
    return { ok: true, url: `${parsed.origin}/decisions` };
  }
  return { ok: true, url: `${parsed.origin}${path}` };
}
