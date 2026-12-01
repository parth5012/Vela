import React, { useEffect, useRef } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';
import { DURATIONS, EASING } from '../../utils/motion';
import { useReducedMotion } from '../../hooks/useReducedMotion';
import { FONT_SIZES } from '../../utils/theme';

export interface StepDotsProps {
  currentStep: number;
  totalSteps?: number;
}

/**
 * Bottom dot/pill progress indicator for the 5-stage onboarding walkthrough.
 * Animates active indicator scale/opacity on the native driver only.
 */
export function StepDots({ currentStep, totalSteps = 5 }: StepDotsProps) {
  const reducedMotion = useReducedMotion();
  const safeStep = Math.max(1, Math.min(totalSteps, currentStep));

  const scaleValues = useRef(
    Array.from({ length: totalSteps }, (_, idx) => new Animated.Value(idx + 1 === safeStep ? 1 : 0.45))
  ).current;
  const opacityValues = useRef(
    Array.from({ length: totalSteps }, (_, idx) => new Animated.Value(idx + 1 === safeStep ? 1 : 0.4))
  ).current;

  useEffect(() => {
    scaleValues.forEach((scaleVal, idx) => {
      const isActive = idx + 1 === safeStep;
      const targetScale = isActive ? 1 : 0.45;
      const targetOpacity = isActive ? 1 : 0.4;

      if (reducedMotion) {
        scaleVal.setValue(targetScale);
        opacityValues[idx].setValue(targetOpacity);
        return;
      }

      Animated.parallel([
        Animated.timing(scaleVal, {
          toValue: targetScale,
          duration: DURATIONS.transition,
          easing: EASING.out,
          useNativeDriver: true,
        }),
        Animated.timing(opacityValues[idx], {
          toValue: targetOpacity,
          duration: DURATIONS.transition,
          easing: EASING.out,
          useNativeDriver: true,
        }),
      ]).start();
    });
  }, [safeStep, reducedMotion, scaleValues, opacityValues]);

  return (
    <View
      style={styles.wrapper}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={`Step ${safeStep} of ${totalSteps}`}
      accessibilityValue={{ min: 1, max: totalSteps, now: safeStep }}
    >
      <View style={styles.dotsRow}>
        {scaleValues.map((scaleVal, idx) => {
          const isActive = idx + 1 === safeStep;
          return (
            <Animated.View
              key={idx}
              style={[
                styles.dotPill,
                isActive ? styles.dotPillActive : styles.dotPillInactive,
                {
                  opacity: opacityValues[idx],
                  transform: [{ scaleX: scaleVal }],
                },
              ]}
            />
          );
        })}
      </View>
      <Text style={styles.stepLabel}>{`Step ${safeStep} of ${totalSteps}`}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: 18,
    paddingBottom: 6,
    gap: 8,
  },
  dotsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  dotPill: {
    width: 22,
    height: 8,
    borderRadius: 4,
  },
  dotPillActive: {
    backgroundColor: '#801D78',
  },
  dotPillInactive: {
    backgroundColor: '#C4B3D6',
  },
  stepLabel: {
    fontSize: FONT_SIZES.small.sub,
    fontWeight: '600',
    color: '#4B4654',
    letterSpacing: 0.3,
  },
});
