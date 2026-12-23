import { Alert, Platform } from 'react-native';

export interface ConfirmDestructiveOptions {
  cancelLabel?: string;
  confirmLabel?: string;
}

export function confirmDestructive(
  title: string,
  message: string,
  onConfirm: () => void,
  { cancelLabel = 'Cancel', confirmLabel = 'Remove' }: ConfirmDestructiveOptions = {},
): void {
  if (Platform.OS === 'web') {
    const confirmed =
      typeof window !== 'undefined' && typeof window.confirm === 'function'
        ? window.confirm(message)
        : true;
    if (confirmed) onConfirm();
    return;
  }
  Alert.alert(title, message, [
    { text: cancelLabel, style: 'cancel' },
    { text: confirmLabel, style: 'destructive', onPress: onConfirm },
  ]);
}
