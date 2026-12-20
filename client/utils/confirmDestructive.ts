import { Alert, Platform } from 'react-native';

/**
 * Alert.alert is a no-op on react-native-web, so the web build falls back to
 * window.confirm (or proceeds when no confirm is available).
 */
export function confirmDestructive(title: string, message: string, onConfirm: () => void): void {
  if (Platform.OS === 'web') {
    const confirmed =
      typeof window !== 'undefined' && typeof window.confirm === 'function'
        ? window.confirm(message)
        : true;
    if (confirmed) onConfirm();
    return;
  }
  Alert.alert(title, message, [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Remove', style: 'destructive', onPress: onConfirm },
  ]);
}
