import fs from 'fs';
import path from 'path';
import { BENCH_PARTS_DIR } from '../../perf/bench/record';
import type { BenchResult } from '../../perf/bench/types';
import {
  formatBenchTable,
  writeBenchArtifacts,
  type BenchReport,
} from '../../perf/bench/runner';

const enabled = process.env.BENCH === '1';

const EXPECTED_MODULES = ['chat-stream', 'startup', 'storage', 'ui-render'];

interface BenchPart {
  module: string;
  iterations: number;
  results: BenchResult[];
}

function readParts(): { results: BenchResult[]; iterations: number } {
  const files = fs
    .readdirSync(BENCH_PARTS_DIR)
    .filter((file) => file.endsWith('.json'))
    .sort();
  const seen = new Set<string>();
  const results: BenchResult[] = [];
  let iterations: number | null = null;

  for (const file of files) {
    const part = JSON.parse(
      fs.readFileSync(path.join(BENCH_PARTS_DIR, file), 'utf-8')
    ) as BenchPart;
    if (!EXPECTED_MODULES.includes(part.module)) {
      throw new Error(`unexpected benchmark part: ${part.module}`);
    }
    seen.add(part.module);
    if (iterations === null) {
      iterations = part.iterations;
    } else if (part.iterations !== iterations) {
      throw new Error('benchmark parts used different iteration counts');
    }
    results.push(...part.results);
  }

  for (const moduleId of EXPECTED_MODULES) {
    if (!seen.has(moduleId)) {
      throw new Error(`missing benchmark part: ${moduleId}`);
    }
  }
  return { results, iterations: iterations ?? 0 };
}

(enabled ? describe : describe.skip)('client benchmark report', () => {
  it('merges every module part into the advisory report', () => {
    const { results, iterations } = readParts();
    const report: BenchReport = {
      generatedAt: new Date().toISOString(),
      iterations,
      results,
    };
    expect(report.results.length).toBeGreaterThan(0);
    for (const result of report.results) {
      expect(result.stat.samples.length).toBe(iterations);
    }

    const resultsDir = path.resolve(__dirname, '../../../results');
    const { jsonPath, markdownPath } = writeBenchArtifacts(report, resultsDir);
    console.log(formatBenchTable(report));

    expect(fs.existsSync(jsonPath)).toBe(true);
    expect(fs.existsSync(markdownPath)).toBe(true);
  });
});
