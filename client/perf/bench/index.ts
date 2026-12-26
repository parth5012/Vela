import type { BenchModule } from './types';
import { startupBench } from './modules/startup';
import { chatStreamBench } from './modules/chatStream';
import { storageBenchModule } from './modules/storage';
import { uiRenderBenchModule } from './modules/uiRender';

export const BENCH_MODULES: BenchModule[] = [
  startupBench,
  chatStreamBench,
  storageBenchModule,
  uiRenderBenchModule,
];

export type { BenchModule, BenchResult, BenchStat, BenchUnit } from './types';
export { runBenchModules, formatBenchTable, formatBenchMarkdown, writeBenchArtifacts } from './runner';
