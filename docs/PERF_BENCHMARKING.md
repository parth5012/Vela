# Internal Performance Benchmarking

> How to add, run, and read the internal benchmark suite for the Vela Expo client.

## Purpose

The benchmark suite maintains the code base. It catches regressions in parsing, rendering,
storage, and other hot paths before they land. It is developer tooling, not a feature of the
product, and it is separate from the user-facing performance UI.

It also complements the Tier-1 user-perceived metrics in [CUJ_CATALOGUE.md](CUJ_CATALOGUE.md).
CUJ metrics describe what a user feels. Bench modules measure the engine underneath those
journeys, with finer granularity and lower noise.

## The contract

The contract lives in `client/perf/bench/types.ts`.

- `BenchModule`: `{ id, group, run(iterations?) }`. Each module measures ONE area and
  returns `Promise<BenchResult[]>`.
- `BenchResult`: `{ module, group, stat, meta? }`. `meta` holds context such as
  `{ tokens: 250, profile: "rich-text" }`.
- `BenchStat`: `{ key, unit, samples, min, median, mean, p95, max }`.
- `BenchUnit`: `ms`, `fps`, `count`, `bytes`, or `ratio`. Always declare the unit.
- `summarize(module, group, key, unit, samples, meta?)`: the helper every module uses to
  build a `BenchResult`. It drops non-finite and negative samples, sorts the rest, and
  computes the statistics. Never hand-roll stats.
- `DEFAULT_ITERATIONS = 9`: the default sample count when `run()` is called without a
  number.

Modules are plain objects. They are statically importable so Metro and Jest both work.

## Where modules live and how they run

- Modules: `client/perf/bench/modules/`, one file per metric area.
- Module suites: `client/__tests__/bench/`, one Jest file per module. Each suite runs
  its module with `BENCH_ITERATIONS` (default `DEFAULT_ITERATIONS`) and, when
  `BENCH=1`, writes its part to `results/bench-parts/`.
- Report: `npm run bench` runs the module suites with `BENCH=1`, then the report
  suite merges the parts into `results/bench-current.json` and
  `results/bench-report.md`.
- Programmatic entry: `client/perf/bench/index.ts` exports the modules and runner
  helpers.

Module code must not write files itself; only the part recorder in the suites does.
The report rejects missing, unexpected, or mixed-iteration parts.

## Reading a result

Every stat carries the full sorted sample list plus five summaries:

| Field | Meaning |
|---|---|
| `min` | Fastest sample. Usually JIT-warmed, so it understates steady cost. |
| `median` | Middle sample. The robust estimate of typical cost. |
| `mean` | Average. Pulled up by outliers and GC pauses. |
| `p95` | 95th percentile. Shows the tail users actually hit. |
| `max` | Slowest sample. Useful for spotting a single pathological run. |

A single run is noisy. Compare medians across several runs. Use p95 to catch tail
regressions that the median hides. If median is flat but p95 climbs, something
occasionally stalls, and that is a real finding.

Read `meta` before comparing two results. A parse number for 125 tokens is not
comparable to one for 250 tokens.

## Adding a new metric

1. Create one module in `client/perf/bench/modules/<area>.ts` exporting a `BenchModule`.
2. Create one test in `client/__tests__/bench/<area>.test.ts`.
3. Measure deterministic, in-process work only. No network, no real sleeps, no timers
   that depend on wall-clock time. Use synthetic input generators.
4. Warm up first. Run the measured body once or twice unrecorded, then record
   `DEFAULT_ITERATIONS` samples via `summarize()`.
5. Make the test assert on the shape of the result (key, unit, sample count, finite
   values), not on a machine-dependent threshold.

```ts
export const parseBench: BenchModule = {
  id: 'parse',
  group: 'stream',
  async run(iterations = DEFAULT_ITERATIONS) {
    const samples = warmupThenSample(iterations);
    return [summarize('parse', 'stream', 'parse_ms', 'ms', samples)];
  },
};
```

## Baseline and ratchet policy

- `perf-baseline.json` is locked. Agents never edit it.
- Baselines move only through human-approved ratchet-forward: a PR that carries the
  `perf-ratchet-forward` label, applied by a human. See
  [VALIDATOR_CHECKLIST.md](VALIDATOR_CHECKLIST.md).
- Advisory benchmark output goes to `results/` and is never a gate by itself.
- Never lower a target or delete a metric to make a run green.

## Noise rules

- Run on a quiet machine. Close builds, emulators, and other heavy processes.
- Compare medians of several runs, never one sample.
- Treat a change under roughly 10 percent as noise unless p95 agrees.
- Re-run before reporting a regression. Report the command, the samples, and the
  machine context with any number you cite.
