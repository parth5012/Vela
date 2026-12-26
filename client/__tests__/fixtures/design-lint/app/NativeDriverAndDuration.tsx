import { Animated } from 'react-native';

// Design-lint fixture: useNativeDriver: false is an error; Animated duration > 300ms warns.
// Non-Animated durations, <= 300ms durations, string literals, and comments stay clean.
// Ignored comment: Animated.timing(v, { duration: 900, useNativeDriver: false })
const val = new Animated.Value(0);

export function runBadAnimations() {
  Animated.timing(val, {
    toValue: 1,
    duration: 200,
    useNativeDriver: false,
  }).start();

  Animated.timing(val, {
    toValue: 0,
    duration: 650,
    useNativeDriver: true,
  }).start();
}

export function runGoodAnimations() {
  Animated.timing(val, {
    toValue: 1,
    duration: 300,
    useNativeDriver: true,
  }).start();
}

export const retryPolicy = { duration: 5000 };
export const documentedString = 'useNativeDriver: false';
