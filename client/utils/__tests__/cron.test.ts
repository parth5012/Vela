import { isValidCron, calculateNextCronRun, describeCron, isCronRule } from '../cron';

describe('cron utilities', () => {
  describe('isValidCron', () => {
    it('validates standard 5-field cron expressions', () => {
      expect(isValidCron('* * * * *')).toBe(true);
      expect(isValidCron('*/15 * * * *')).toBe(true);
      expect(isValidCron('0 9 * * 1-5')).toBe(true);
      expect(isValidCron('30 4 1,15 * 5')).toBe(true);
      expect(isValidCron('0 0 1 1 *')).toBe(true);
    });

    it('rejects invalid cron expressions and tokens with unparsed suffixes', () => {
      expect(isValidCron('')).toBe(false);
      expect(isValidCron('* * * *')).toBe(false);
      expect(isValidCron('* * * * * *')).toBe(false);
      expect(isValidCron('60 * * * *')).toBe(false);
      expect(isValidCron('* 24 * * *')).toBe(false);
      expect(isValidCron('* * 32 * *')).toBe(false);
      expect(isValidCron('* * * 13 *')).toBe(false);
      expect(isValidCron('* * * * 8')).toBe(false);
      expect(isValidCron('abc * * * *')).toBe(false);
      expect(isValidCron('*/15junk * * * *')).toBe(false);
      expect(isValidCron('0 9junk * * *')).toBe(false);
      expect(isValidCron('0 9 * * 1-5junk')).toBe(false);
      expect(isValidCron('0-59/0 * * * *')).toBe(false);
      expect(isValidCron('0-59/15 * * * *')).toBe(true);
      expect(isValidCron('0/15 * * * *')).toBe(true);
      expect(isValidCron('5/15 * * * *')).toBe(true);
    });
  });

  describe('isCronRule', () => {
    it('distinguishes presets from cron expressions', () => {
      expect(isCronRule('15m')).toBe(false);
      expect(isCronRule('1h')).toBe(false);
      expect(isCronRule('12h')).toBe(false);
      expect(isCronRule('24h')).toBe(false);
      expect(isCronRule('weekly')).toBe(false);
      expect(isCronRule('0 9 * * 1-5')).toBe(true);
      expect(isCronRule('*/30 * * * *')).toBe(true);
    });
  });

  describe('calculateNextCronRun', () => {
    it('calculates next run for an hourly cron expression', () => {
      // 2026-11-27 10:15:00 UTC
      const base = new Date('2026-11-27T10:15:00Z').getTime();
      const next = calculateNextCronRun('0 * * * *', base);
      expect(next).not.toBeNull();
      const nextDate = new Date(next!);
      expect(nextDate.getUTCMinutes()).toBe(0);
      expect(nextDate.getUTCHours()).toBe(11);
      expect(nextDate.getUTCDate()).toBe(27);
    });

    it('calculates next run for weekday 09:00 cron', () => {
      // 2026-11-27 is a Friday (day 5) at 10:00:00 UTC
      const fridayAfternoon = new Date('2026-11-27T10:00:00Z').getTime();
      // Next weekday 9:00 will be Monday 2026-11-30 at 09:00:00 UTC
      const next = calculateNextCronRun('0 9 * * 1-5', fridayAfternoon);
      expect(next).not.toBeNull();
      const nextDate = new Date(next!);
      expect(nextDate.getUTCHours()).toBe(9);
      expect(nextDate.getUTCMinutes()).toBe(0);
      expect(nextDate.getUTCDay()).toBe(1); // Monday
      expect(nextDate.getUTCDate()).toBe(30);
    });

    it('applies step in range-step expressions like 0-59/15', () => {
      const base = new Date('2026-11-27T10:02:00Z').getTime();
      const next = calculateNextCronRun('0-59/15 * * * *', base);
      expect(next).not.toBeNull();
      const nextDate = new Date(next!);
      expect(nextDate.getUTCMinutes()).toBe(15);
      expect(nextDate.getUTCHours()).toBe(10);
    });

    it('treats stepped wildcard day fields as unrestricted (AND with other day field)', () => {
      // 2026-11-02 is Monday; next odd-day Monday is 2026-11-09
      const base = new Date('2026-11-02T10:00:00Z').getTime();
      const next = calculateNextCronRun('0 9 */2 * 1', base);
      expect(next).not.toBeNull();
      const nextDate = new Date(next!);
      expect(nextDate.getUTCFullYear()).toBe(2026);
      expect(nextDate.getUTCMonth()).toBe(10); // November
      expect(nextDate.getUTCDate()).toBe(9);
      expect(nextDate.getUTCHours()).toBe(9);
    });

    it('returns null when cron schedule never matches a valid calendar date', () => {
      const base = new Date('2026-11-27T10:00:00Z').getTime();
      expect(calculateNextCronRun('0 0 31 2 *', base)).toBeNull();
    });

    it('finds sparse multi-decade leap-day matches such as 0 0 29 2 */2 from 2033', () => {
      const base = Date.UTC(2033, 0, 1);
      const next = calculateNextCronRun('0 0 29 2 */2', base);
      expect(next).toBe(Date.UTC(2048, 1, 29, 0, 0, 0));
    });

    it('supports n/step syntax such as 5/15 * * * *', () => {
      const base = Date.UTC(2026, 10, 27, 10, 7, 0);
      const next = calculateNextCronRun('5/15 * * * *', base);
      expect(next).toBe(Date.UTC(2026, 10, 27, 10, 20, 0));
    });
  });

  describe('describeCron', () => {
    it('generates readable descriptions for common expressions', () => {
      expect(describeCron('*/15 * * * *')).toBe('Every 15 minutes');
      expect(describeCron('0 * * * *')).toBe('Every hour');
      expect(describeCron('0 9 * * 1-5')).toBe('At 09:00 on weekdays');
      expect(describeCron('0 0 * * *')).toBe('Daily at midnight');
    });
  });
});
