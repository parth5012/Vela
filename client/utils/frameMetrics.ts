import { AppState } from 'react-native';
import { counter, record, type MetricsSnapshot } from './metrics';
import { nowMs } from './monotonicClock';
import {
  DEFAULT_EXPECTED_FRAME_MS,
  DEFAULT_LONG_TASK_MS,
  DEFAULT_MAX_LONG_TASK_MS,
  METRIC_NAMES,
} from './metricsCatalog';

export const FRAME_DROPPED_METRIC = METRIC_NAMES.FRAMES_DROPPED;
export const LONG_TASK_COUNT_METRIC = METRIC_NAMES.TASKS_LONG_COUNT;
export const LONG_TASK_MAX_METRIC = METRIC_NAMES.TASKS_LONG_MAX_MS;
export const UI_FPS_METRIC = METRIC_NAMES.UI_FPS;

export { DEFAULT_EXPECTED_FRAME_MS, DEFAULT_LONG_TASK_MS };

const DROPPED_FRAME_TOLERANCE = 1.5;
export const MAX_FRAME_DELTA_MS = 1000;
const FPS_WINDOW_MS = 1000;

export interface FrameTrackingOptions {
  expectedFrameMs?: number;
  longTaskThresholdMs?: number;
}

export interface FrameTrackingSummary {
  droppedFrames: number;
  longTaskCount: number;
  longTaskMaxMs: number;
  currentFps?: number | null;
}

export interface FrameTrackingHandle {
  readonly active: boolean;
  summary(): FrameTrackingSummary;
}

interface FrameTrackingSession extends FrameTrackingHandle {
  stop(): void;
}

export interface FrameBudgetThresholds {
  maxDroppedFrames?: number;
  maxLongTaskMs?: number;
}

export interface FrameBudgetResult {
  pass: boolean;
  droppedFrames: number;
  longTaskCount: number;
  longTaskMaxMs: number;
}

let activeSession: FrameTrackingSession | null = null;

type ScheduleFn = (cb: () => void) => unknown;
type CancelFn = (id: unknown) => void;

function resolveScheduler(): [ScheduleFn, CancelFn] {
  const raf = (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
  if (typeof raf === 'function') {
    const cancel = (globalThis as { cancelAnimationFrame?: (id: number) => void }).cancelAnimationFrame;
    return [
      (cb) => (raf as (callback: FrameRequestCallback) => number)(cb),
      (id) => cancel?.(id as number),
    ];
  }
  return [
    (cb) => setTimeout(cb, DEFAULT_EXPECTED_FRAME_MS),
    (id) => {
      clearTimeout(id as ReturnType<typeof setTimeout>);
    },
  ];
}

function attachLifecycleListeners(onReset: () => void): () => void {
  let appStateSub: { remove: () => void } | null = null;
  try {
    if (typeof AppState?.addEventListener === 'function') {
      appStateSub = AppState.addEventListener('change', () => {
        onReset();
      });
    }
  } catch {
    // AppState may be absent in some test environments
  }

  let hasVisibilityListener = false;
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', onReset);
    hasVisibilityListener = true;
  }

  return () => {
    try {
      appStateSub?.remove();
    } catch {
      // Ignore cleanup errors when AppState is mocked
    }
    if (hasVisibilityListener && typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', onReset);
    }
  };
}

function defineCurrentFpsGetter(target: FrameTrackingSummary, getter: () => number | null): void {
  Object.defineProperty(target, 'currentFps', {
    get: getter,
    enumerable: false,
    configurable: true,
  });
}

interface FrameLoopState {
  summary: FrameTrackingSummary;
  expectedFrameMs: number;
  longTaskThresholdMs: number;
  droppedCounter: { inc(amount?: number): void };
  longTaskCounter: { inc(amount?: number): void };
  lastFrameAt: number | null;
  fpsWindowStart: number | null;
  fpsFrameCount: number;
  currentFpsValue: number | null;
}

function applyFrameDelta(state: FrameLoopState, tickAt: number, delta: number): void {
  if (delta > MAX_FRAME_DELTA_MS) {
    state.fpsWindowStart = tickAt;
    state.fpsFrameCount = 0;
    return;
  }
  if (delta > state.expectedFrameMs * DROPPED_FRAME_TOLERANCE) {
    const missed = Math.max(1, Math.round(delta / state.expectedFrameMs) - 1);
    state.summary.droppedFrames += missed;
    state.droppedCounter.inc(missed);
  }
  if (delta > state.longTaskThresholdMs) {
    state.summary.longTaskCount += 1;
    state.longTaskCounter.inc();
    record(LONG_TASK_MAX_METRIC, delta);
    if (delta > state.summary.longTaskMaxMs) {
      state.summary.longTaskMaxMs = delta;
    }
  }
  if (state.fpsWindowStart === null) {
    state.fpsWindowStart = tickAt;
    state.fpsFrameCount = 0;
    return;
  }
  state.fpsFrameCount += 1;
  const fpsElapsed = tickAt - state.fpsWindowStart;
  if (fpsElapsed >= FPS_WINDOW_MS) {
    const fps = Math.round((state.fpsFrameCount * 1000) / fpsElapsed);
    state.currentFpsValue = fps;
    record(UI_FPS_METRIC, fps);
    state.fpsWindowStart = tickAt;
    state.fpsFrameCount = 0;
  }
}

function startLoop(options: FrameTrackingOptions): FrameTrackingSession {
  const [schedule, cancel] = resolveScheduler();
  const state: FrameLoopState = {
    summary: { droppedFrames: 0, longTaskCount: 0, longTaskMaxMs: 0 },
    expectedFrameMs: options.expectedFrameMs ?? DEFAULT_EXPECTED_FRAME_MS,
    longTaskThresholdMs: options.longTaskThresholdMs ?? DEFAULT_LONG_TASK_MS,
    droppedCounter: counter(FRAME_DROPPED_METRIC),
    longTaskCounter: counter(LONG_TASK_COUNT_METRIC),
    lastFrameAt: null,
    fpsWindowStart: null,
    fpsFrameCount: 0,
    currentFpsValue: null,
  };
  defineCurrentFpsGetter(state.summary, () => state.currentFpsValue);

  let stopped = false;
  let scheduledId: unknown = null;
  const detachListeners = attachLifecycleListeners(() => {
    state.lastFrameAt = null;
    state.fpsWindowStart = null;
    state.fpsFrameCount = 0;
  });

  function tick(): void {
    if (stopped) return;
    const tickAt = nowMs();
    if (state.lastFrameAt !== null) {
      applyFrameDelta(state, tickAt, tickAt - state.lastFrameAt);
    } else {
      state.fpsWindowStart = tickAt;
      state.fpsFrameCount = 0;
    }
    state.lastFrameAt = tickAt;
    if (!stopped) {
      scheduledId = schedule(tick);
    }
  }

  function stop(): void {
    if (stopped) return;
    stopped = true;
    detachListeners();
    if (scheduledId !== null) {
      cancel(scheduledId);
      scheduledId = null;
    }
    if (activeSession === session) {
      activeSession = null;
    }
  }

  const session: FrameTrackingSession = {
    get active() {
      return !stopped;
    },
    summary() {
      return state.summary;
    },
    stop,
  };

  activeSession = session;
  scheduledId = schedule(tick);
  return session;
}

export function startFrameTracking(options: FrameTrackingOptions = {}): FrameTrackingHandle {
  activeSession?.stop();
  return startLoop(options);
}

export function stopFrameTracking(
  handle?: FrameTrackingHandle | null
): FrameTrackingSummary | null {
  const target = handle ?? activeSession;
  if (!target || target.active === false) {
    return null;
  }
  const source = target.summary();
  const capturedFps = source.currentFps ?? null;
  const finalSummary: FrameTrackingSummary = {
    droppedFrames: source.droppedFrames,
    longTaskCount: source.longTaskCount,
    longTaskMaxMs: source.longTaskMaxMs,
  };
  defineCurrentFpsGetter(finalSummary, () => capturedFps);
  (target as FrameTrackingSession).stop();
  return finalSummary;
}

export function checkFrameBudget(
  input: FrameTrackingSummary | MetricsSnapshot,
  thresholds: FrameBudgetThresholds = {}
): FrameBudgetResult {
  const maxDroppedFrames = thresholds.maxDroppedFrames ?? 0;
  const maxLongTaskMs = thresholds.maxLongTaskMs ?? DEFAULT_MAX_LONG_TASK_MS;

  let droppedFrames: number;
  let longTaskCount: number;
  let longTaskMaxMs: number;
  if ('droppedFrames' in input) {
    droppedFrames = input.droppedFrames;
    longTaskCount = input.longTaskCount;
    longTaskMaxMs = input.longTaskMaxMs;
  } else {
    droppedFrames = input.counters[FRAME_DROPPED_METRIC] ?? 0;
    longTaskCount = input.counters[LONG_TASK_COUNT_METRIC] ?? 0;
    longTaskMaxMs = input.stats[LONG_TASK_MAX_METRIC]?.max ?? 0;
  }

  return {
    pass: droppedFrames <= maxDroppedFrames && longTaskMaxMs <= maxLongTaskMs,
    droppedFrames,
    longTaskCount,
    longTaskMaxMs,
  };
}
