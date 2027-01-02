/**
 * WF-447-04 motion invariants.
 *
 * Source-scan assertions keep the codebase honest about the scroll-craft
 * motion floor: ease-out curves only, transform/opacity on the native driver,
 * duration caps, and reduced-motion awareness wired into the animated
 * surfaces. Behavioural assertions live next to the components they guard
 * (collapsible-block-drivers.test.tsx, interactiveStates.test.tsx).
 */
import { EASING, DURATIONS } from '../utils/motion';

describe('motion tokens (WF-447-04)', () => {
  it('EASING.out is a deceleration (ease-out) curve: monotonic and front-loaded', () => {
    const curve = EASING.out as (t: number) => number;
    expect(curve(0)).toBe(0);
    expect(curve(1)).toBe(1);
    let prev = 0;
    for (let t = 0.05; t <= 1.0001; t += 0.05) {
      const y = curve(Math.min(t, 1));
      expect(y).toBeGreaterThanOrEqual(prev);
      prev = y;
    }
    expect(curve(0.5)).toBeGreaterThan(0.5);
  });

  it('durations respect the caps: press 120–180ms, transitions ≤300ms, stagger 30–80ms', () => {
    expect(DURATIONS.press).toBeGreaterThanOrEqual(120);
    expect(DURATIONS.press).toBeLessThanOrEqual(180);
    expect(DURATIONS.reveal).toBeLessThanOrEqual(300);
    expect(DURATIONS.transition).toBeLessThanOrEqual(300);
    expect(DURATIONS.stagger).toBeGreaterThanOrEqual(30);
    expect(DURATIONS.stagger).toBeLessThanOrEqual(80);
  });
});
