import fs from 'fs';
import path from 'path';
import type { BenchResult } from './types';

export const BENCH_PARTS_DIR = path.resolve(__dirname, '../../../results/bench-parts');

export function writeBenchPart(
  moduleId: string,
  results: BenchResult[],
  baseDir: string = BENCH_PARTS_DIR
): string {
  const iterations = results.length > 0 ? results[0].stat.samples.length : 0;
  for (const result of results) {
    if (result.stat.samples.length !== iterations) {
      throw new Error(`bench part ${moduleId}: inconsistent sample counts`);
    }
  }
  fs.mkdirSync(baseDir, { recursive: true });
  const file = path.join(baseDir, `${moduleId}.json`);
  fs.writeFileSync(file, JSON.stringify({ module: moduleId, iterations, results }, null, 2), 'utf-8');
  return file;
}
