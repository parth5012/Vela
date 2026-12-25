/**
 * Defensive date normalization utilities for chat timestamps.
 *
 * Governed by ADR-0005 and docs/wayfinder/chat-timestamps-spec.md.
 *
 * The backend history sync (`GET /chat/threads/{id}`) emits timezone-naive
 * ISO strings (`exp.created_at.isoformat()`). Standard ECMAScript
 * `Date.parse()` interprets such strings as device-local time, shifting
 * displayed times by the owner's UTC offset. `parseSafeDate` appends `'Z'`
 * to naive ISO strings so they are treated as UTC.
 */

export function parseSafeDate(raw: string | number | undefined | null): Date | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? new Date(raw) : null;
  }
  const str = raw.trim();
  if (!str) return null;
  // Date.parse() silently rolls impossible calendar dates (e.g. Feb 30)
  // into the next month. Validate ISO calendar fields up front so such
  // input uses the invalid-timestamp fallback instead of a fabricated date.
  const dateTime =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/.exec(str);
  const dateOnly = dateTime ? null : /^(\d{4})-(\d{2})-(\d{2})$/.exec(str);
  const parts = dateTime ?? dateOnly;
  if (parts) {
    const year = Number(parts[1]);
    const month = Number(parts[2]);
    const day = Number(parts[3]);
    const hour = dateTime ? Number(parts[4]) : 0;
    const minute = dateTime ? Number(parts[5]) : 0;
    const second = dateTime ? Number(parts[6]) : 0;
    if (!hasValidCalendarFields(year, month, day, hour, minute, second)) return null;
  }
  // If ISO-like string without timezone offset or Z, assume UTC
  let normalized = str;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?$/.test(normalized)) {
    normalized += 'Z';
  }
  const timestamp = Date.parse(normalized);
  if (!Number.isFinite(timestamp)) return null;
  // Round-trip: the parsed instant must reproduce the input's calendar
  // fields, guarding against parser rollover quirks that range checks miss.
  if (dateTime && !matchesParsedInstant(dateTime, timestamp)) return null;
  return new Date(timestamp);
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function hasValidCalendarFields(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
): boolean {
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > daysInMonth(year, month)) return false;
  if (hour < 0 || hour > 23) return false;
  if (minute < 0 || minute > 59) return false;
  if (second < 0 || second > 59) return false;
  return true;
}

function matchesParsedInstant(match: RegExpExecArray, timestamp: number): boolean {
  const year = Number(match[1]);
  // Date.UTC maps years 0-99 onto the 1900s, so round-tripping cannot
  // verify them; the field checks above suffice for that range.
  if (year < 100) return true;
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  // Fractional seconds beyond millisecond precision are truncated by the
  // parser, so only the leading three digits participate in the check.
  const millis = Number((match[7] ?? '').slice(1, 4).padEnd(3, '0'));
  const tz = match[8];
  if (!tz || tz === 'Z') {
    const parsed = new Date(timestamp);
    return (
      parsed.getUTCFullYear() === year &&
      parsed.getUTCMonth() + 1 === month &&
      parsed.getUTCDate() === day &&
      parsed.getUTCHours() === hour &&
      parsed.getUTCMinutes() === minute &&
      parsed.getUTCSeconds() === second &&
      parsed.getUTCMilliseconds() === millis
    );
  }
  const sign = tz[0] === '+' ? 1 : -1;
  const digits = tz.slice(1).replace(':', '');
  const offsetMs = sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4))) * 60000;
  return timestamp === Date.UTC(year, month - 1, day, hour, minute, second, millis) - offsetMs;
}

export interface FormatDateOptions {
  /** BCP-47 locale, e.g. 'en-US'. Undefined preserves device/host locale. */
  locale?: string;
  /** IANA time zone, e.g. 'America/New_York'. Undefined preserves device zone. */
  timeZone?: string;
  /** Force 12/24-hour cycle regardless of locale defaults. Format-time only. */
  hour12?: boolean;
}

const MAX_CACHE_SIZE = 64;

const timeFormatters = new Map<string, Intl.DateTimeFormat>();
const zonedDateKeyFormatters = new Map<string, Intl.DateTimeFormat>();
const dividerSameYearFormatters = new Map<string, Intl.DateTimeFormat>();
const dividerPriorYearFormatters = new Map<string, Intl.DateTimeFormat>();
const previousDateKeyCache = new Map<string, string>();

function setBounded<V>(cache: Map<string, V>, key: string, value: V): V {
  if (cache.size >= MAX_CACHE_SIZE) {
    const oldest = cache.keys().next();
    if (!oldest.done) {
      cache.delete(oldest.value);
    }
  }
  cache.set(key, value);
  return value;
}

function getTimeFormatter(
  locale: string | undefined,
  timeZone: string | undefined,
  hour12: boolean | undefined,
): Intl.DateTimeFormat {
  const key =
    locale === undefined && timeZone === undefined && hour12 === undefined
      ? ''
      : `${locale ?? ''}\0${timeZone ?? ''}\0${hour12 === undefined ? '' : hour12 ? '1' : '0'}`;
  const cached = timeFormatters.get(key);
  if (cached) return cached;
  return setBounded(
    timeFormatters,
    key,
    new Intl.DateTimeFormat(locale, {
      hour: '2-digit',
      minute: '2-digit',
      ...(hour12 !== undefined ? { hour12 } : {}),
      ...(timeZone !== undefined ? { timeZone } : {}),
    }),
  );
}

function getZonedDateKeyFormatter(timeZone: string): Intl.DateTimeFormat {
  const cached = zonedDateKeyFormatters.get(timeZone);
  if (cached) return cached;
  return setBounded(
    zonedDateKeyFormatters,
    timeZone,
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }),
  );
}

function getDividerFormatter(
  sameYear: boolean,
  locale: string | undefined,
  timeZone: string | undefined,
): Intl.DateTimeFormat {
  const cache = sameYear ? dividerSameYearFormatters : dividerPriorYearFormatters;
  const key =
    locale === undefined && timeZone === undefined ? '' : `${locale ?? ''}\0${timeZone ?? ''}`;
  const cached = cache.get(key);
  if (cached) return cached;
  const options: Intl.DateTimeFormatOptions = sameYear
    ? {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        ...(timeZone !== undefined ? { timeZone } : {}),
      }
    : {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        ...(timeZone !== undefined ? { timeZone } : {}),
      };
  return setBounded(cache, key, new Intl.DateTimeFormat(locale, options));
}

// eslint-disable-next-line no-restricted-syntax -- canonical owner (ADR-0006..0011)
export function formatTimestamp(
  raw: string | number | undefined | null,
  options: FormatDateOptions = {},
): string | null {
  const date = parseSafeDate(raw);
  if (!date) return null;
  const { locale, timeZone, hour12 } = options;
  return getTimeFormatter(locale, timeZone, hour12).format(date);
}

export function toLocalDateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function zonedDateKey(date: Date, timeZone: string): string {
  // 'en-CA' YYYY-MM-DD is a stable calendar-key format across zones.
  return getZonedDateKeyFormatter(timeZone).format(date);
}

function previousDateKey(dateKey: string): string {
  const cached = previousDateKeyCache.get(dateKey);
  if (cached !== undefined) return cached;
  const [year, month, day] = dateKey.split('-').map(Number);
  const d = new Date(Date.UTC(year, month - 1, day));
  d.setUTCDate(d.getUTCDate() - 1);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dayStr = String(d.getUTCDate()).padStart(2, '0');
  return setBounded(previousDateKeyCache, dateKey, `${y}-${m}-${dayStr}`);
}

export function formatDateDividerLabel(
  date: Date,
  now: Date = new Date(),
  options: FormatDateOptions = {},
): string {
  const { locale, timeZone } = options;
  const dateKey = timeZone ? zonedDateKey(date, timeZone) : toLocalDateKey(date);
  const nowKey = timeZone ? zonedDateKey(now, timeZone) : toLocalDateKey(now);
  if (dateKey === nowKey) return 'Today';

  if (dateKey === previousDateKey(nowKey)) return 'Yesterday';

  const sameYear = timeZone
    ? dateKey.slice(0, 4) === nowKey.slice(0, 4)
    : date.getFullYear() === now.getFullYear();
  return getDividerFormatter(sameYear, locale, timeZone).format(date);
}
