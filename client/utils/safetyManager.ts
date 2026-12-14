import { useConfigStore, PermissionTier, DeviceAgentPermissions } from '../store/useConfigStore';
import { emitSafetyStateReceipt, useSafetyStore } from '../store/useSafetyStore';
import { useDeviceSessionStore } from '../store/useDeviceSessionStore';

export const HIGH_RISK_CATEGORIES = new Set<keyof DeviceAgentPermissions>([
  'passwords_otps',
  'sideloads',
  'permission_toggles',
  'root_shizuku',
  'send_communication',
  'calls',
  'purchases',
  'deletions',
  'settings_changes',
  'play_installs',
]);

export function isHighRiskCategory(category: keyof DeviceAgentPermissions): boolean {
  return HIGH_RISK_CATEGORIES.has(category);
}

/**
 * Classifies a specific device agent action into one of the 20 permission categories.
 */
export function classifyAction(
  toolName: string,
  target?: string,
  value?: string
): keyof DeviceAgentPermissions {
  const targetLower = target ? target.toLowerCase() : '';
  const valueLower = value ? value.toLowerCase() : '';

  // 1. Passwords / OTPs check on typed value
  if (
    valueLower.includes('password') ||
    valueLower.includes('otp') ||
    valueLower.includes('pin') ||
    valueLower.includes('credentials') ||
    valueLower.includes('verification code')
  ) {
    return 'passwords_otps';
  }

  // 2. App launch classifications based on app target
  if (toolName === 'device_open_app') {
    if (
      targetLower.includes('root') ||
      targetLower.includes('shizuku') ||
      targetLower.includes('magisk') ||
      targetLower.includes('superuser')
    ) {
      return 'root_shizuku';
    }
    if (
      targetLower.includes('accessibility') ||
      targetLower.includes('permission') ||
      targetLower.includes('grant') ||
      targetLower.includes('allow access')
    ) {
      return 'permission_toggles';
    }
    if (
      targetLower.includes('sideload') ||
      targetLower.includes('install apk') ||
      targetLower.includes('unknown source') ||
      targetLower.includes('package installer')
    ) {
      return 'sideloads';
    }
    if (targetLower.includes('play store') || targetLower.includes('google play')) {
      return 'play_installs';
    }
    if (
      targetLower.includes('settings') ||
      targetLower.includes('config') ||
      targetLower.includes('system settings') ||
      targetLower.includes('developer options') ||
      targetLower.includes('configure')
    ) {
      return 'settings_changes';
    }
    return 'open_app';
  }

  // 3. Direct tool mapping to permission category without fragile target element matching
  if (toolName === 'device_screen_read') return 'screen_read';
  if (toolName === 'device_info') return 'info';
  if (toolName === 'device_screenshot') return 'screenshot';
  if (toolName === 'device_scroll') return 'scroll';
  if (toolName === 'device_swipe') return 'swipe';
  if (toolName === 'device_press_key') return 'press_key';
  if (toolName === 'device_set_volume') return 'set_volume';
  if (toolName === 'device_set_brightness') return 'settings_changes';
  if (toolName === 'device_set_alarm') return 'settings_changes';
  if (toolName === 'device_type') return 'type';
  if (toolName === 'device_tap') return 'tap';
  if (toolName === 'device_click') return 'tap';
  if (toolName === 'device_call') return 'calls';
  if (toolName === 'device_sms') return 'send_communication';
  if (toolName === 'device_contact') return 'contacts';

  // 4. Shizuku allowlisted privileged tools (utils/shizuku.ts) — each lands in
  // an explicit tier; none may inherit the default 'tap' bucket.
  if (toolName === 'device_app_permission_grant' || toolName === 'device_app_permission_revoke')
    return 'permission_toggles';
  if (toolName === 'device_setting_put') return 'settings_changes';
  if (toolName === 'device_app_force_stop' || toolName === 'device_app_set_state')
    return 'root_shizuku';
  if (toolName === 'device_app_clear_data') return 'deletions';
  if (toolName === 'device_app_install' || toolName === 'device_app_uninstall') return 'sideloads';

  return 'tap'; // Default fallback
}

/**
 * Gets the display label for a category.
 */
export function getCategoryLabel(category: keyof DeviceAgentPermissions): string {
  switch (category) {
    case 'screen_read': return 'Read Screen Content';
    case 'info': return 'Device Information';
    case 'screenshot': return 'Take Screenshot';
    case 'open_app': return 'Open Application';
    case 'scroll': return 'Scroll Screen';
    case 'swipe': return 'Swipe Screen';
    case 'press_key': return 'Press Hardware Key';
    case 'set_volume': return 'Set Volume';
    case 'type': return 'Type Text';
    case 'tap': return 'Tap Screen';
    case 'send_communication': return 'Send Communications';
    case 'calls': return 'Make Phone Calls';
    case 'purchases': return 'Perform Purchases';
    case 'deletions': return 'Perform Deletions';
    case 'settings_changes': return 'Modify System Settings';
    case 'play_installs': return 'Install from Play Store';
    case 'passwords_otps': return 'Passwords & OTPs';
    case 'sideloads': return 'Sideload Applications';
    case 'permission_toggles': return 'Toggle Permission Settings';
    case 'root_shizuku': return 'Root & Shizuku Operations';
    case 'contacts': return 'Search Contacts';
    default: return String(category);
  }
}

/**
 * Evaluates safety approval for a device agent action based on active permission configuration
 * and sensitive word overrides.
 */
let safetyEvalSeq = 0;

export async function evaluateSafety(
  toolName: string,
  target?: string,
  value?: string,
  thoughts?: string,
  conversationId: string = 'global',
  taskToken?: string
): Promise<{ status: 'success' | 'error'; result: string }> {
  const permissions = useConfigStore.getState().deviceAgentPermissions;
  const category = classifyAction(toolName, target, value);
  let tier = permissions[category] || 'auto';

  // Sensitive word check on target + value so coordinate-only taps
  // ("540,960" with empty value) can't bypass the confirm escalation.
  if (tier === 'auto') {
    const targetLower = target ? target.toLowerCase() : '';
    const valueLower = value ? value.toLowerCase() : '';
    const sensitiveWords = ['delete', 'buy', 'pay', 'purchase', 'send', 'call', 'remove', 'clear'];
    const hasSensitiveWord = sensitiveWords.some(
      (word) => valueLower.includes(word) || targetLower.includes(word)
    );
    
    if (hasSensitiveWord) {
      tier = 'confirm';
    }
  }

  const receiptTaskId = taskToken || `safety_${conversationId}_${toolName}_${Date.now()}_${++safetyEvalSeq}`;

  // Deny path: Return immediately containing clear Owner policy block reason
  if (tier === 'deny') {
    emitSafetyStateReceipt(receiptTaskId, conversationId, 'evaluating', 'denied', 'policy_deny');
    emitSafetyStateReceipt(receiptTaskId, conversationId, 'denied', 'resolved', 'settled');
    return {
      status: 'error',
      result: `Blocked by Owner policy: Action category "${getCategoryLabel(category)}" is set to Blocked (Deny).`
    };
  }

  // Confirm path: Trigger global async modal check
  if (tier === 'confirm') {
    // Session-level bypass check: if user chose "Don't ask again this session", auto-approve
    if (useDeviceSessionStore.getState().isCategoryBypassed(category)) {
      emitSafetyStateReceipt(receiptTaskId, conversationId, 'evaluating', 'approved', 'session_bypass');
      emitSafetyStateReceipt(receiptTaskId, conversationId, 'approved', 'resolved', 'settled');
      return {
        status: 'success',
        result: 'Allowed by session bypass',
      };
    }

    try {
      const response = await useSafetyStore.getState().requestApproval({
        toolName,
        target,
        value,
        thoughts,
        conversationId,
        taskToken: receiptTaskId,
      });
      return response;
    } catch (e: any) {
      return {
        status: 'error',
        result: `Safety evaluation failed: ${e?.message || e}`
      };
    }
  }

  // Auto path: return success directly allowing native invocation
  emitSafetyStateReceipt(receiptTaskId, conversationId, 'evaluating', 'approved', 'policy_auto');
  emitSafetyStateReceipt(receiptTaskId, conversationId, 'approved', 'resolved', 'settled');
  return {
    status: 'success',
    result: 'Allowed automatically'
  };
}
