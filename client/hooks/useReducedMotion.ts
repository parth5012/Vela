import { useSyncExternalStore } from 'react';
import { AccessibilityInfo } from 'react-native';

type Listener = () => void;
type MotionSubscription = { remove?: () => void };

let cachedReduced = false;
let hasResolved = false;
let inFlight = false;
let generation = 0;
let activeSubscription: MotionSubscription | null = null;
let activeAddListener: typeof AccessibilityInfo.addEventListener | null = null;
let activeIsEnabled: typeof AccessibilityInfo.isReduceMotionEnabled | null = null;
const listeners = new Set<Listener>();

function notify(): void {
  for (const listener of listeners) {
    listener();
  }
}

function handleMotionChange(value: boolean): void {
  generation += 1;
  inFlight = false;
  hasResolved = true;
  const next = Boolean(value);
  if (cachedReduced !== next) {
    cachedReduced = next;
    notify();
  }
}

function cleanupSubscription(): void {
  generation += 1;
  inFlight = false;
  hasResolved = false;
  cachedReduced = false;
  if (activeSubscription && typeof activeSubscription.remove === 'function') {
    activeSubscription.remove();
  }
  activeSubscription = null;
  activeAddListener = null;
  activeIsEnabled = null;
}

function ensureSubscribed(): void {
  const currentAddListener = AccessibilityInfo.addEventListener;
  const currentIsEnabled = AccessibilityInfo.isReduceMotionEnabled;

  if (activeAddListener !== currentAddListener) {
    if (activeSubscription && typeof activeSubscription.remove === 'function') {
      activeSubscription.remove();
    }
    activeSubscription = null;
    activeAddListener = currentAddListener;
    if (typeof currentAddListener === 'function') {
      activeSubscription = currentAddListener('reduceMotionChanged', handleMotionChange);
    }
  }

  if (activeIsEnabled !== currentIsEnabled) {
    generation += 1;
    activeIsEnabled = currentIsEnabled;
    hasResolved = false;
    inFlight = false;
  }

  if (!hasResolved && !inFlight && typeof currentIsEnabled === 'function') {
    const queryGen = generation;
    inFlight = true;
    Promise.resolve(currentIsEnabled())
      .then((value) => {
        if (queryGen !== generation) return;
        inFlight = false;
        hasResolved = true;
        const next = Boolean(value);
        if (cachedReduced !== next) {
          cachedReduced = next;
          notify();
        }
      })
      .catch(() => {
        /* unavailable — fall back to false */
        if (queryGen !== generation) return;
        inFlight = false;
        hasResolved = true;
      });
  }
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  ensureSubscribed();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      cleanupSubscription();
    }
  };
}

function getSnapshot(): boolean {
  return cachedReduced;
}

/**
 * Subscribe to the OS reduce-motion setting (WF-447-04). Under reduced motion
 * callers keep opacity/colour changes that carry comprehension and drop every
 * position and scale change.
 */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
