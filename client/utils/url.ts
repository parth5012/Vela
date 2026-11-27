/**
 * Module intent: canonical URL normalization helper shared by every client
 * module that builds backend request URLs. Trailing slashes are removed so
 * `${base}/api/...` never produces a double slash.
 */

export function normalizeBaseUrl(apiUrl: string): string {
  return apiUrl.replace(/\/+$/, '');
}
