import { reset, record, counter, snapshot } from '../utils/metrics';
import {
  ALL_METRIC_NAMES,
  METRIC_DEFINITIONS,
  METRIC_NAMES,
  HISTORY_MAX_QUERIES,
  HISTORY_MAX_DURATION_MS,
  THREAD_LIST_MAX_QUERIES,
  DEFAULT_MAX_LONG_TASK_MS,
} from '../utils/metricsCatalog';
import {
  formatDurationMs,
  formatRate,
  formatFps,
  formatMib,
  formatCount,
  gradeMetric,
  formatMetricsReportMarkdown,
} from '../utils/metricsFormat';
import { checkAllJourneyBudgets, checkJourneyBudget } from '../utils/metricsBudgets';

describe('metricsCatalog', () => {
  it('keeps 1:1 parity between METRIC_NAMES and METRIC_DEFINITIONS', () => {
    const names = Object.values(METRIC_NAMES);
    expect(ALL_METRIC_NAMES.length).toBe(names.length);
    for (const name of names) {
      expect(METRIC_DEFINITIONS[name]).toBeDefined();
      expect(METRIC_DEFINITIONS[name].name).toBe(name);
    }
  });

  it('exposes canonical budget constants', () => {
    expect(HISTORY_MAX_QUERIES).toBe(1);
    expect(HISTORY_MAX_DURATION_MS).toBe(100);
    expect(THREAD_LIST_MAX_QUERIES).toBe(2);
    expect(DEFAULT_MAX_LONG_TASK_MS).toBe(100);
  });
});

describe('metricsFormat', () => {
  beforeEach(() => {
    reset();
  });

  it('formats durations without fabricating missing values', () => {
    expect(formatDurationMs(null)).toBe('Not recorded');
    expect(formatDurationMs(undefined)).toBe('Not recorded');
    expect(formatDurationMs(Number.NaN)).toBe('Not recorded');
    expect(formatDurationMs(Infinity)).toBe('Not recorded');
    expect(formatDurationMs(42.4)).toBe('42 ms');
    expect(formatDurationMs(999)).toBe('999 ms');
    expect(formatDurationMs(1000)).toBe('1.0 s');
    expect(formatDurationMs(2450)).toBe('2.5 s');
  });

  it('formats rates, fps, mib, and counts honestly', () => {
    expect(formatRate(null, 'tok/s')).toBe('Not recorded');
    expect(formatRate(28.7, 'tok/s')).toBe('29 tok/s');
    expect(formatRate(120.2, 'chars/s')).toBe('120 chars/s');

    expect(formatFps(undefined)).toBe('Not recorded');
    expect(formatFps(59.6)).toBe('60 fps');

    expect(formatMib(Number.NaN)).toBe('Not recorded');
    expect(formatMib(4.25)).toBe('4.3 MiB');

    expect(formatCount(null)).toBe('Not recorded');
    expect(formatCount(12.4)).toBe('12');
  });

  it('grades lower-is-better and higher-is-better metrics accurately', () => {
    expect(gradeMetric(METRIC_NAMES.CHAT_SEND_TAP_TO_BUBBLE_MS, null)).toBe('No data');
    expect(gradeMetric(METRIC_NAMES.CHAT_SEND_TAP_TO_BUBBLE_MS, 10)).toBe('Fast');
    expect(gradeMetric(METRIC_NAMES.CHAT_SEND_TAP_TO_BUBBLE_MS, 35)).toBe('Typical');
    expect(gradeMetric(METRIC_NAMES.CHAT_SEND_TAP_TO_BUBBLE_MS, 120)).toBe('Slow');

    expect(gradeMetric(METRIC_NAMES.UI_FPS, 60)).toBe('Fast');
    expect(gradeMetric(METRIC_NAMES.UI_FPS, 48)).toBe('Typical');
    expect(gradeMetric(METRIC_NAMES.UI_FPS, 30)).toBe('Slow');
  });

  it('renders plain-language markdown with zero em-dashes and honest Not recorded placeholders', () => {
    record(METRIC_NAMES.UI_FPS, 58);
    counter(METRIC_NAMES.STORAGE_QUERY_COUNT).inc(1);
    const md = formatMetricsReportMarkdown({
      generatedAt: '2026-12-20T00:00:00Z',
      snapshot: snapshot(),
    });

    expect(md).toContain('# Vela Performance Report');
    expect(md).toContain('58 fps (Fast)');
    expect(md).toContain('Not recorded');
    expect(md).not.toMatch(/[\u2013\u2014]/);
  });
});

describe('metricsBudgets (checkJourneyBudget)', () => {
  beforeEach(() => {
    reset();
  });

  it('evaluates all 7 journey budgets on passing and failing snapshots', () => {
    const empty = snapshot();
    expect(checkJourneyBudget('startup', empty).pass).toBe(true);
    expect(checkJourneyBudget('send', empty).pass).toBe(true);
    expect(checkJourneyBudget('frames', empty).pass).toBe(true);
    expect(checkJourneyBudget('storageHistory', empty).pass).toBe(true);
    expect(checkJourneyBudget('storageThreadList', empty).pass).toBe(true);
    expect(checkJourneyBudget('health', empty).pass).toBe(true);
    expect(checkJourneyBudget('sync', empty).pass).toBe(true);

    record(METRIC_NAMES.APP_COLD_START_MS, 3000);
    expect(checkJourneyBudget('startup', snapshot()).pass).toBe(false);

    record(METRIC_NAMES.CHAT_SEND_TAP_TO_BUBBLE_MS, 80);
    expect(checkJourneyBudget('send', snapshot()).pass).toBe(false);

    counter(METRIC_NAMES.FRAMES_DROPPED).inc(2);
    expect(checkJourneyBudget('frames', snapshot()).pass).toBe(false);

    counter(METRIC_NAMES.STORAGE_QUERY_COUNT).inc(2);
    expect(checkJourneyBudget('storageHistory', snapshot()).pass).toBe(false);
    expect(checkJourneyBudget('storageThreadList', snapshot()).pass).toBe(true);

    counter(METRIC_NAMES.HEALTH_PROBE_FAILURES_TIMEOUT).inc(1);
    expect(checkJourneyBudget('health', snapshot()).pass).toBe(false);

    record(METRIC_NAMES.SYNC_QUEUE_DEPTH, 60);
    expect(checkJourneyBudget('sync', snapshot()).pass).toBe(false);
  });

  it('evaluates session budgets without falsely failing cumulative SQLite read count', () => {
    counter(METRIC_NAMES.STORAGE_QUERY_COUNT).inc(5);
    record(METRIC_NAMES.STORAGE_QUERY_DURATION, 12);
    const results = checkAllJourneyBudgets(snapshot());
    expect(results.storageHistory.pass).toBe(true);
    expect(results.storageThreadList.pass).toBe(true);

    record(METRIC_NAMES.STORAGE_QUERY_DURATION, 250);
    const slowResults = checkAllJourneyBudgets(snapshot());
    expect(slowResults.storageHistory.pass).toBe(false);
  });

  it('keeps checkJourneyBudget("frames") strict while overriding cumulative FRAMES_DROPPED in checkAllJourneyBudgets', () => {
    counter(METRIC_NAMES.FRAMES_DROPPED).inc(3);
    record(METRIC_NAMES.UI_FPS, 58);
    record(METRIC_NAMES.TASKS_LONG_MAX_MS, 40);

    expect(checkJourneyBudget('frames', snapshot()).pass).toBe(false);

    const sessionResults = checkAllJourneyBudgets(snapshot());
    expect(sessionResults.frames.pass).toBe(true);
    expect(sessionResults.frames.evaluated).toBe(2);

    record(METRIC_NAMES.TASKS_LONG_MAX_MS, 180);
    expect(checkAllJourneyBudgets(snapshot()).frames.pass).toBe(false);
  });
});
