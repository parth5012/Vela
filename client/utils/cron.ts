/**
 * Zero-dependency 5-field cron parser and scheduler utility for Vela client.
 * Fields: minute (0-59), hour (0-23), day-of-month (1-31), month (1-12), day-of-week (0-7, 0/7=Sun).
 */

const PRESETS = new Set(['15m', '1h', '12h', '24h', 'weekly']);
const MAX_SEARCH_MS = 40 * 366 * 24 * 60 * 60 * 1000;

export function isCronRule(rule: string): boolean {
  if (!rule || typeof rule !== 'string') return false;
  if (PRESETS.has(rule.trim())) return false;
  return isValidCron(rule.trim());
}

interface FieldLimits {
  min: number;
  max: number;
}

interface ParsedField {
  values: Set<number>;
  isWildcard: boolean;
}

const FIELD_LIMITS: FieldLimits[] = [
  { min: 0, max: 59 }, // minute
  { min: 0, max: 23 }, // hour
  { min: 1, max: 31 }, // day of month
  { min: 1, max: 12 }, // month
  { min: 0, max: 7 },  // day of week (0 and 7 = Sunday)
];

function parseStrictInt(token: string): number | null {
  if (!/^\d+$/.test(token)) return null;
  return Number(token);
}

function parseField(field: string, limits: FieldLimits): ParsedField | null {
  const values = new Set<number>();
  const parts = field.split(',');

  for (const part of parts) {
    if (!part) return null;

    const slashParts = part.split('/');
    if (slashParts.length > 2) return null;

    const [rangeOrWildcard, stepStr] = slashParts;
    let step = 1;
    if (stepStr !== undefined) {
      const parsedStep = parseStrictInt(stepStr);
      if (parsedStep === null || parsedStep <= 0 || parsedStep > limits.max) {
        return null;
      }
      step = parsedStep;
    }

    let start: number;
    let end: number;

    if (rangeOrWildcard === '*') {
      start = limits.min;
      end = limits.max;
    } else if (rangeOrWildcard.includes('-')) {
      const dashParts = rangeOrWildcard.split('-');
      if (dashParts.length !== 2) return null;
      const parsedStart = parseStrictInt(dashParts[0]);
      const parsedEnd = parseStrictInt(dashParts[1]);
      if (
        parsedStart === null ||
        parsedEnd === null ||
        parsedStart > parsedEnd ||
        parsedStart < limits.min ||
        parsedEnd > limits.max
      ) {
        return null;
      }
      start = parsedStart;
      end = parsedEnd;
    } else if (stepStr !== undefined) {
      const exact = parseStrictInt(rangeOrWildcard);
      if (exact === null || exact < limits.min || exact > limits.max) {
        return null;
      }
      start = exact;
      end = limits.max;
    } else {
      const exact = parseStrictInt(rangeOrWildcard);
      if (exact === null || exact < limits.min || exact > limits.max) {
        return null;
      }
      start = exact;
      end = exact;
    }

    for (let i = start; i <= end; i += step) {
      values.add(i);
    }
  }

  // Normalize Sunday in day-of-week (7 -> 0)
  if (limits.max === 7 && values.has(7)) {
    values.add(0);
    values.delete(7);
  }

  return {
    values,
    isWildcard: field.startsWith('*'),
  };
}

export function isValidCron(expression: string): boolean {
  if (!expression || typeof expression !== 'string') return false;
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) return false;

  for (let i = 0; i < 5; i++) {
    const parsed = parseField(fields[i], FIELD_LIMITS[i]);
    if (!parsed || parsed.values.size === 0) return false;
  }
  return true;
}

/**
 * Calculates the next UTC matching timestamp (Unix epoch ms) strictly after `fromTimestamp`,
 * bounded to a 40-year horizon so impossible expressions (e.g. Feb 31) return `null`.
 */
export function calculateNextCronRun(expression: string, fromTimestamp: number): number | null {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) {
    return null;
  }

  const minuteField = parseField(fields[0], FIELD_LIMITS[0]);
  const hourField = parseField(fields[1], FIELD_LIMITS[1]);
  const domField = parseField(fields[2], FIELD_LIMITS[2]);
  const monthField = parseField(fields[3], FIELD_LIMITS[3]);
  const dowField = parseField(fields[4], FIELD_LIMITS[4]);

  if (!minuteField || !hourField || !domField || !monthField || !dowField) {
    return null;
  }

  const minuteSet = minuteField.values;
  const hourSet = hourField.values;
  const domSet = domField.values;
  const monthSet = monthField.values;
  const dowSet = dowField.values;

  // Advance by 1 minute from fromTimestamp, zeroing seconds and ms
  const candidate = new Date(fromTimestamp);
  candidate.setUTCSeconds(0, 0);
  candidate.setUTCMinutes(candidate.getUTCMinutes() + 1);

  const maxTimestamp = fromTimestamp + MAX_SEARCH_MS;

  while (candidate.getTime() <= maxTimestamp) {
    const month = candidate.getUTCMonth() + 1;
    if (!monthSet.has(month)) {
      // Advance to next month start
      candidate.setUTCMonth(candidate.getUTCMonth() + 1, 1);
      candidate.setUTCHours(0, 0, 0, 0);
      continue;
    }

    const dom = candidate.getUTCDate();
    const dow = candidate.getUTCDay();
    const domMatch = domSet.has(dom);
    const dowMatch = dowSet.has(dow);

    // Cronie semantics: '*' and stepped wildcards ('*/n') are unrestricted; only explicit numeric DOM/DOW fields combine with OR.
    const domRestricted = !domField.isWildcard;
    const dowRestricted = !dowField.isWildcard;
    const dayMatch = domRestricted && dowRestricted ? domMatch || dowMatch : domMatch && dowMatch;

    if (!dayMatch) {
      candidate.setUTCDate(candidate.getUTCDate() + 1);
      candidate.setUTCHours(0, 0, 0, 0);
      continue;
    }

    const hour = candidate.getUTCHours();
    if (!hourSet.has(hour)) {
      candidate.setUTCHours(candidate.getUTCHours() + 1, 0, 0, 0);
      continue;
    }

    const minute = candidate.getUTCMinutes();
    if (!minuteSet.has(minute)) {
      candidate.setUTCMinutes(candidate.getUTCMinutes() + 1);
      continue;
    }

    return candidate.getTime();
  }

  return null;
}

export function describeCron(expression: string): string {
  if (!expression || typeof expression !== 'string') return '';
  const trimmed = expression.trim();
  if (trimmed === '* * * * *') return 'Every minute';
  if (trimmed === '*/15 * * * *') return 'Every 15 minutes';
  if (trimmed === '*/30 * * * *') return 'Every 30 minutes';
  if (trimmed === '0 * * * *') return 'Every hour';
  if (trimmed === '0 0 * * *') return 'Daily at midnight';
  if (trimmed === '0 9 * * *') return 'Daily at 09:00';
  if (trimmed === '0 9 * * 1-5') return 'At 09:00 on weekdays';
  if (trimmed === '0 0 * * 0' || trimmed === '0 0 * * 7') return 'Weekly on Sunday';
  const sanitized = trimmed.replace(/[^0-9a-zA-Z\s*,\-\/]/g, '');
  return `Cron (${sanitized})`;
}
