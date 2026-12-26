import fs from 'fs';
import path from 'path';
import { DEFAULT_ITERATIONS, type BenchModule, type BenchResult } from './types';

export interface BenchReport {
  generatedAt: string;
  iterations: number;
  results: BenchResult[];
}

export async function runBenchModules(
  modules: readonly BenchModule[],
  iterations: number = DEFAULT_ITERATIONS
): Promise<BenchReport> {
  const results: BenchResult[] = [];
  for (const mod of modules) {
    const moduleResults = await mod.run(iterations);
    results.push(...moduleResults);
  }
  return { generatedAt: new Date().toISOString(), iterations, results };
}

function pad(value: string, width: number): string {
  return value.length >= width ? value : value + ' '.repeat(width - value.length);
}

export function formatBenchTable(report: BenchReport): string {
  const rows = report.results.map((r) => ({
    module: r.module,
    metric: r.stat.key,
    unit: r.stat.unit,
    median: r.stat.median.toFixed(2),
    p95: r.stat.p95.toFixed(2),
    max: r.stat.max.toFixed(2),
  }));
  const widths = {
    module: Math.max(6, ...rows.map((r) => r.module.length)),
    metric: Math.max(6, ...rows.map((r) => r.metric.length)),
    unit: Math.max(4, ...rows.map((r) => r.unit.length)),
    median: Math.max(6, ...rows.map((r) => r.median.length)),
    p95: Math.max(3, ...rows.map((r) => r.p95.length)),
    max: Math.max(3, ...rows.map((r) => r.max.length)),
  };
  const header =
    pad('module', widths.module) +
    '  ' +
    pad('metric', widths.metric) +
    '  ' +
    pad('unit', widths.unit) +
    '  ' +
    pad('median', widths.median) +
    '  ' +
    pad('p95', widths.p95) +
    '  ' +
    pad('max', widths.max);
  const body = rows.map(
    (r) =>
      pad(r.module, widths.module) +
      '  ' +
      pad(r.metric, widths.metric) +
      '  ' +
      pad(r.unit, widths.unit) +
      '  ' +
      pad(r.median, widths.median) +
      '  ' +
      pad(r.p95, widths.p95) +
      '  ' +
      pad(r.max, widths.max)
  );
  return [header, ...body].join('\n');
}

export function formatBenchMarkdown(report: BenchReport): string {
  const lines = [
    '# Client Performance Benchmark',
    '',
    `Generated: ${report.generatedAt} | iterations per metric: ${report.iterations}`,
    '',
    '| Module | Metric | Unit | Median | p95 | Max |',
    '| --- | --- | --- | ---: | ---: | ---: |',
    ...report.results.map(
      (r) =>
        `| ${r.module} | ${r.stat.key} | ${r.stat.unit} | ${r.stat.median.toFixed(2)} | ${r.stat.p95.toFixed(2)} | ${r.stat.max.toFixed(2)} |`
    ),
    '',
    'Advisory output only: baselines move through human-approved ratchet-forward, never automatically.',
    '',
  ];
  return lines.join('\n');
}

export function writeBenchArtifacts(
  report: BenchReport,
  resultsDir: string
): { jsonPath: string; markdownPath: string } {
  fs.mkdirSync(resultsDir, { recursive: true });
  const jsonPath = path.join(resultsDir, 'bench-current.json');
  const markdownPath = path.join(resultsDir, 'bench-report.md');
  fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2), 'utf-8');
  fs.writeFileSync(markdownPath, formatBenchMarkdown(report), 'utf-8');
  return { jsonPath, markdownPath };
}
