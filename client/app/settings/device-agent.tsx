import React, { useEffect } from 'react';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import { useRouter } from 'expo-router';
import { useConfigStore, DeviceAgentPermissions } from '../../store/useConfigStore';
import { useDeviceSessionStore } from '../../store/useDeviceSessionStore';
import { usePluginStore } from '../../store/usePluginStore';
import { openSettings, canOpenSettingsAction } from '../../utils/permissionManager';
import { TOOL_REGISTRY } from '../../utils/toolRegistry';
import { classifyAction } from '../../utils/safetyManager';
import { getStatusTones, isDarkTheme } from '../../utils/theme';
import {
  AuroraScreen,
  Card,
  Label,
  PillGroup,
  useAurora,
} from '../../components/ui/settingsKit';
import { ScreenMirrorModal } from '../../components/device/ScreenMirrorModal';
import { SessionHistorySheet } from '../../components/device/SessionHistorySheet';

interface PermissionItem {
  key: keyof DeviceAgentPermissions;
  label: string;
  description: string;
}

const LOW_RISK_ACTIONS: PermissionItem[] = [
  { key: 'screen_read', label: 'Read Screen Content', description: 'Read text and hierarchy elements visible on the screen' },
  { key: 'info', label: 'Device Information', description: 'Access RAM, battery, model, and OS version info' },
  { key: 'screenshot', label: 'Take Screenshots', description: 'Capture image representation of the current screen' },
  { key: 'open_app', label: 'Open Applications', description: 'Launch other apps installed on the device' },
  { key: 'scroll', label: 'Scroll Page', description: 'Scroll up, down, left, or right' },
  { key: 'swipe', label: 'Swipe Gestures', description: 'Perform generic swipe gestures' },
  { key: 'press_key', label: 'Hardware Key Injection', description: 'Simulate Home, Back, Volume, Power presses' },
  { key: 'set_volume', label: 'Change Volume', description: 'Set media volume level (0-100)' },
  { key: 'type', label: 'Type Text', description: 'Type non-sensitive text into focused input fields' },
  { key: 'tap', label: 'Tap Screen', description: 'Tap coordinates or perform navigation-style clicks' },
  { key: 'contacts', label: 'Search Contacts', description: 'Search and read contacts on the device' },
];

const MEDIUM_RISK_ACTIONS: PermissionItem[] = [
  { key: 'send_communication', label: 'Send Communications', description: 'Send SMS texts, WhatsApp messages, or emails' },
  { key: 'calls', label: 'Make Phone Calls', description: 'Dial or initiate phone calls' },
  { key: 'purchases', label: 'Perform Purchases', description: 'Execute transactions or make digital purchases' },
  { key: 'deletions', label: 'Perform Deletions', description: 'Delete contacts, calendar events, or local files' },
  { key: 'settings_changes', label: 'Modify System Settings', description: 'Change device options, settings, or configs' },
  { key: 'play_installs', label: 'Install from Play Store', description: 'Search and trigger app installs via Google Play' }
];

const HIGH_RISK_ACTIONS: PermissionItem[] = [
  { key: 'passwords_otps', label: 'Passwords & OTPs', description: 'Access or write passwords, credentials, and OTPs' },
  { key: 'sideloads', label: 'Sideload Applications', description: 'Download or install third-party APKs' },
  { key: 'permission_toggles', label: 'Permission Settings', description: 'Toggle permissions or Accessibility permissions' },
  { key: 'root_shizuku', label: 'Root & Shizuku Operations', description: 'Execute privileged commands requiring root/Shizuku access' }
];

const OPTIONS = [
  { value: 'auto', label: 'Auto' },
  { value: 'confirm', label: 'Ask' },
  { value: 'deny', label: 'Blocked' },
];

const DEVICE_AGENT_PLUGIN_ID = 'vela-device-agent';

const PLAIN_DEVICE_TOOLS = TOOL_REGISTRY.filter(
  (tool) => tool.name.startsWith('device_') && !tool.needsShizuku
);

export default function DeviceAgentPermissionsScreen() {
  const permissions = useConfigStore((s) => s.deviceAgentPermissions);
  const setPermission = useConfigStore((s) => s.setDeviceAgentPermission);
  const catalog = usePluginStore((s) => s.catalog);
  const installedPlugins = usePluginStore((s) => s.installed);
  const busyPluginId = usePluginStore((s) => s.busyPluginId);
  const busySkillName = usePluginStore((s) => s.busySkillName);
  const pluginError = usePluginStore((s) => s.error);
  const loadCatalog = usePluginStore((s) => s.loadCatalog);
  const installPlugin = usePluginStore((s) => s.installPlugin);
  const uninstallPlugin = usePluginStore((s) => s.uninstallPlugin);
  const setAccessibilityModalVisible = useDeviceSessionStore((s) => s.setAccessibilityModalVisible);
  const setMirrorVisible = useDeviceSessionStore((s) => s.setMirrorVisible);
  const setHistoryVisible = useDeviceSessionStore((s) => s.setHistoryVisible);
  const isAutomationRunning = useDeviceSessionStore((s) => s.isAutomationRunning);
  const hasPendingWork = useDeviceSessionStore((s) => s.hasPendingWork);
  const startSimulatedSession = useDeviceSessionStore((s) => s.startSimulatedSession);
  const stopSimulatedSession = useDeviceSessionStore((s) => s.stopSimulatedSession);
  const triggerKillSwitch = useDeviceSessionStore((s) => s.triggerKillSwitch);
  const resetKillSwitch = useDeviceSessionStore((s) => s.resetKillSwitch);
  const killSwitchTriggered = useDeviceSessionStore((s) => s.killSwitchTriggered);
  const { colors, sizes, theme } = useAurora();
  const statusTones = getStatusTones(isDarkTheme(theme));
  const router = useRouter();
  const hasOverlayNativeAction = canOpenSettingsAction();

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  const pluginEntry = catalog.find((item) => item.id === DEVICE_AGENT_PLUGIN_ID);
  const isPluginInstalled = Boolean(
    pluginEntry?.installed ||
      installedPlugins.some((item) => item.plugin_id === DEVICE_AGENT_PLUGIN_ID)
  );
  const isPluginBusy = busyPluginId === DEVICE_AGENT_PLUGIN_ID;
  const isAnyPluginBusy = Boolean(busyPluginId || busySkillName);
  const pluginTier =
    pluginEntry?.permission_status?.permission_tier ??
    pluginEntry?.permission_tier ??
    'low';

  const renderSection = (title: string, subtitle: string, items: PermissionItem[]) => {
    return (
      <View key={title} style={styles.section}>
        <Text style={[styles.sectionTitle, { color: colors.text, fontSize: sizes.sub + 2 }]}>
          {title}
        </Text>
        <Text style={[styles.sectionSubtitle, { color: colors.textMuted, fontSize: sizes.sub - 1 }]}>
          {subtitle}
        </Text>
        {items.map((item) => {
          const value = permissions[item.key] || 'auto';
          return (
            <Card key={item.key} style={styles.card}>
              <Label>{item.label}</Label>
              <Text style={[styles.description, { color: colors.textMuted, fontSize: sizes.sub }]}>
                {item.description}
              </Text>
              <View style={styles.pillContainer}>
                <PillGroup
                  options={OPTIONS}
                  value={value}
                  onChange={(val: any) => setPermission(item.key, val)}
                />
              </View>
            </Card>
          );
        })}
      </View>
    );
  };

  return (
    <AuroraScreen
      title="Device Agent Permissions"
      subtitle="Configure how Vela acts on your phone automatically, prompts for authorization, or stands blocked."
    >
      {/* Device Agent Plugin Status */}
      <View testID="device-agent-plugin-card">
        <Card style={styles.card}>
          <View style={styles.pluginHeaderRow}>
            <Label>Device Agent Plugin</Label>
            <View style={styles.badgeRow}>
              <View
                testID="device-agent-plugin-tier-badge"
                style={[styles.badge, { borderColor: colors.glassBorder, backgroundColor: colors.glass }]}
              >
                <Text style={[styles.badgeText, { color: colors.text, fontSize: sizes.sub - 2 }]}>
                  Tier: {pluginTier}
                </Text>
              </View>
              <View
                style={[
                  styles.badge,
                  {
                    borderColor: isPluginInstalled ? statusTones.success.fg : colors.glassBorder,
                    backgroundColor: isPluginInstalled ? statusTones.success.bg : colors.glass,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.badgeText,
                    {
                      color: isPluginInstalled ? statusTones.success.fg : colors.textMuted,
                      fontSize: sizes.sub - 2,
                    },
                  ]}
                >
                  {isPluginInstalled ? 'Installed' : 'Not installed'}
                </Text>
              </View>
            </View>
          </View>
          <Text style={[styles.description, { color: colors.textMuted, fontSize: sizes.sub }]}>
            Declarative bundle for non-Shizuku device automation tools. Privileged Shizuku tools remain linked under Shizuku Setup.
          </Text>
          <Pressable
            testID="device-agent-plugin-action"
            disabled={isAnyPluginBusy}
            accessibilityState={{ disabled: isAnyPluginBusy, busy: isPluginBusy }}
            accessibilityRole="button"
            accessibilityLabel={
              isPluginInstalled ? 'Uninstall Device Agent plugin' : 'Install Device Agent plugin'
            }
            onPress={() => {
              if (isPluginInstalled) {
                void uninstallPlugin(DEVICE_AGENT_PLUGIN_ID);
              } else {
                void installPlugin(DEVICE_AGENT_PLUGIN_ID);
              }
            }}
            style={({ pressed }) => [
              styles.actionBtn,
              {
                borderColor: isPluginInstalled ? statusTones.danger.fg : '#3b82f6',
                backgroundColor: isPluginInstalled
                  ? statusTones.danger.bg
                  : 'rgba(59, 130, 246, 0.14)',
                opacity: isAnyPluginBusy ? 0.4 : pressed ? 0.7 : 1,
              },
            ]}
          >
            <Text
              style={[
                styles.actionBtnText,
                {
                  color: isPluginInstalled ? statusTones.danger.fg : colors.text,
                  fontSize: sizes.sub,
                },
              ]}
            >
              {isPluginBusy
                ? 'Updating...'
                : isPluginInstalled
                ? 'Uninstall Plugin'
                : 'Install Plugin'}
            </Text>
          </Pressable>
          {pluginError ? (
            <Text
              testID="device-agent-plugin-error"
              accessibilityRole="alert"
              accessibilityLiveRegion="polite"
              style={[
                styles.pluginErrorText,
                { color: statusTones.danger.fg, fontSize: sizes.sub - 1 },
              ]}
            >
              {pluginError}
            </Text>
          ) : null}
        </Card>
      </View>

      {/* Safety, Onboarding & Diagnostics */}
      <View style={styles.section}>
        <Text style={[styles.sectionTitle, { color: colors.text, fontSize: sizes.sub + 2 }]}>
          Safety, Onboarding & Diagnostics
        </Text>
        <Text style={[styles.sectionSubtitle, { color: colors.textMuted, fontSize: sizes.sub - 1 }]}>
          Permission flow onboarding, read-only screen mirror, session action audit, and emergency controls.
        </Text>

        <Card style={styles.card}>
          <Pressable
            onPress={() => setAccessibilityModalVisible(true)}
            accessibilityRole="button"
            accessibilityLabel="Launch Accessibility Service setup flow"
          >
            <Label>Accessibility Service Setup →</Label>
            <Text style={[styles.description, { color: colors.textMuted, fontSize: sizes.sub }]}>
              3-step guided flow to enable Android's Accessibility Service, review on-device privacy guarantees, and auto-detect activation.
            </Text>
          </Pressable>
        </Card>

        <Card style={styles.card}>
          <Pressable
            onPress={() => setMirrorVisible(true)}
            accessibilityRole="button"
            accessibilityLabel="Inspect screen mirror"
          >
            <Label>Inspect Screen Mirror (Simplified DOM) →</Label>
            <Text style={[styles.description, { color: colors.textMuted, fontSize: sizes.sub }]}>
              Read-only inspection of active screen UI node hierarchies with sensitive input masking.
            </Text>
          </Pressable>
        </Card>

        <Card style={styles.card}>
          <Pressable
            onPress={() => setHistoryVisible(true)}
            accessibilityRole="button"
            accessibilityLabel="View session action history"
          >
            <Label>Session Action History →</Label>
            <Text style={[styles.description, { color: colors.textMuted, fontSize: sizes.sub }]}>
              Ephemeral in-memory audit trail of device actions in the current active session.
            </Text>
          </Pressable>
        </Card>

        <Card style={styles.card}>
          <Label>Dual-Trigger Kill Switch</Label>
          <Text style={[styles.description, { color: colors.textMuted, fontSize: sizes.sub }]}>
            An active-only floating Stop button appears when automation executes. Pressing it or either hardware Volume key immediately aborts ongoing actions.
          </Text>
          {(() => {
            const isSimulateDisabled = !isAutomationRunning && (hasPendingWork || killSwitchTriggered);
            return (
              <Pressable
                disabled={isSimulateDisabled}
                accessibilityState={{ disabled: isSimulateDisabled }}
                onPress={() => {
                  if (isAutomationRunning) {
                    triggerKillSwitch('programmatic');
                    stopSimulatedSession();
                  } else if (!hasPendingWork && !killSwitchTriggered) {
                    startSimulatedSession('test_tap', 'Sample Target Button', 'Click');
                  }
                }}
                style={({ pressed }) => [
                  styles.actionBtn,
                  {
                    backgroundColor: isAutomationRunning ? 'rgba(244, 63, 94, 0.15)' : 'rgba(59, 130, 246, 0.15)',
                    borderColor: isAutomationRunning ? '#f43f5e' : colors.glassBorder,
                    opacity: pressed ? 0.7 : isSimulateDisabled ? 0.4 : 1,
                  },
                ]}
                accessibilityRole="button"
                accessibilityLabel={
                  isAutomationRunning
                    ? 'Stop test automation session'
                    : hasPendingWork
                    ? 'Pending native action settling'
                    : killSwitchTriggered
                    ? 'Kill switch active. Re-arm below before starting new session.'
                    : 'Simulate active session to test floating stop button'
                }
              >
                <Text style={[styles.actionBtnText, { color: isAutomationRunning ? '#f43f5e' : colors.text, fontSize: sizes.sub }]}>
                  {isAutomationRunning
                    ? '⏹ Stop Active Session'
                    : hasPendingWork
                    ? '⏳ Settling Pending Action...'
                    : '▶ Simulate Active Session to Test Stop Button'}
                </Text>
              </Pressable>
            );
          })()}

          {killSwitchTriggered && !hasPendingWork && !isAutomationRunning ? (
            <Pressable
              onPress={() => resetKillSwitch()}
              style={({ pressed }) => [
                styles.actionBtn,
                {
                  marginTop: 10,
                  backgroundColor: 'rgba(16, 185, 129, 0.15)',
                  borderColor: '#10b981',
                  opacity: pressed ? 0.7 : 1,
                },
              ]}
              accessibilityRole="button"
              accessibilityLabel="Reset emergency stop and re-arm automation"
            >
              <Text style={[styles.actionBtnText, { color: '#10b981', fontSize: sizes.sub }]}>
                🔄 Reset Kill Switch (Re-arm)
              </Text>
            </Pressable>
          ) : null}
        </Card>
      </View>

      <Card style={styles.card}>
        <Pressable
          onPress={() => router.push('/settings/shizuku')}
          accessibilityRole="button"
          accessibilityLabel="Open Shizuku setup guide"
        >
          <Label>Shizuku Setup →</Label>
          <Text style={[styles.description, { color: colors.textMuted, fontSize: sizes.sub }]}>
            Grant/revoke permissions, write settings, force-stop, enable/disable, clear data,
            install/uninstall — connect Shizuku first.
          </Text>
        </Pressable>
      </Card>
      {renderSection('Low Risk Actions', 'Actions allowed to run with minimal intervention by default.', LOW_RISK_ACTIONS)}
      {renderSection('Medium Risk Actions', 'Actions generally requiring confirm prompts by default.', MEDIUM_RISK_ACTIONS)}
      {renderSection('High Risk Actions', 'Actions completely blocked by default for system security.', HIGH_RISK_ACTIONS)}

      {/* Plain Device Automation Tool Cards (16 entries from toolRegistry.ts) */}
      <View style={styles.section}>
        <Text style={[styles.sectionTitle, { color: colors.text, fontSize: sizes.sub + 2 }]}>
          Device Automation Tools ({PLAIN_DEVICE_TOOLS.length})
        </Text>
        <Text style={[styles.sectionSubtitle, { color: colors.textMuted, fontSize: sizes.sub - 1 }]}>
          Non-Shizuku device() capabilities sourced from toolRegistry.ts. Privileged Shizuku tools remain linked to Shizuku Setup.
        </Text>
        {PLAIN_DEVICE_TOOLS.map((tool) => {
          const category = classifyAction(tool.name);
          const policy = permissions[category] || 'auto';
          const modes: string[] = [];
          if (tool.availableInLocal) modes.push('local');
          if (tool.availableInCloud) modes.push('cloud');
          return (
            <View key={tool.name} testID={`device-tool-card-${tool.name}`}>
              <Card style={styles.card}>
                <View style={styles.pluginHeaderRow}>
                  <Label>{tool.name}</Label>
                  <View
                    testID={`device-tool-badge-${tool.name}`}
                    style={[
                      styles.badge,
                      { borderColor: colors.glassBorder, backgroundColor: colors.glass },
                    ]}
                  >
                    <Text style={[styles.badgeText, { color: colors.textMuted, fontSize: sizes.sub - 2 }]}>
                      {modes.join(' + ')} · {policy}
                    </Text>
                  </View>
                </View>
                <Text style={[styles.description, { color: colors.textMuted, fontSize: sizes.sub }]}>
                  {tool.description}
                </Text>
              </Card>
            </View>
          );
        })}
      </View>

      {/* Sideload & Restricted Settings Guidance */}
      <View style={styles.section}>
        <Text style={[styles.sectionTitle, { color: colors.text, fontSize: sizes.sub + 2 }]}>
          Sideload & Restricted Settings
        </Text>
        <Text style={[styles.sectionSubtitle, { color: colors.textMuted, fontSize: sizes.sub - 1 }]}>
          Guidance for sideloading Vela APKs and unlocking Android security gates.
        </Text>

        <Card style={styles.card}>
          <Label>Allow Restricted Settings (Android 13+)</Label>
          <Text style={[styles.description, { color: colors.textMuted, fontSize: sizes.sub }]}>
            On Android 13+ (API 33+), sideloaded apps cannot be granted sensitive permissions (such as Accessibility or Notification Listener) until restricted settings are unlocked.{'\n\n'}
            To enable: Tap below to open App Info, tap the three-dot menu (⋮) in the top-right corner, and select "Allow restricted settings". Then authenticate with your PIN or fingerprint before returning to toggle Accessibility.
          </Text>
          <Pressable
            onPress={() => openSettings('restricted_settings')}
            style={({ pressed }) => [
              styles.actionBtn,
              { borderColor: colors.glassBorder, opacity: pressed ? 0.7 : 1 },
            ]}
            accessibilityRole="button"
            accessibilityLabel="Open app settings to allow restricted settings"
          >
            <Text style={[styles.actionBtnText, { color: colors.text, fontSize: sizes.sub }]}>
              Open App Settings (tap ⋮ → Allow restricted settings) →
            </Text>
          </Pressable>
        </Card>

        <Card style={styles.card}>
          <Label>Overlay Permission (Draw Over Other Apps)</Label>
          <Text style={[styles.description, { color: colors.textMuted, fontSize: sizes.sub }]}>
            Enables floating indicators or overlay automation (Settings.ACTION_MANAGE_OVERLAY_PERMISSION). Required if you use floating overlay features.
          </Text>
          {hasOverlayNativeAction ? (
            <Pressable
              onPress={() => openSettings('overlay')}
              style={({ pressed }) => [
                styles.actionBtn,
                { borderColor: colors.glassBorder, opacity: pressed ? 0.7 : 1 },
              ]}
              accessibilityRole="button"
              accessibilityLabel="Manage Overlay Permission"
            >
              <Text style={[styles.actionBtnText, { color: colors.text, fontSize: sizes.sub }]}>
                Manage Overlay Permission →
              </Text>
            </Pressable>
          ) : (
            <View
              style={[
                styles.guidanceBox,
                { borderColor: colors.glassBorder, backgroundColor: colors.glass },
              ]}
            >
              <Text style={[styles.guidanceText, { color: colors.textMuted, fontSize: sizes.sub }]}>
                Manual setup required (native shortcut unavailable in this build):{'\n'}
                Settings → Apps → Vela → Special access → Display over other apps
              </Text>
            </View>
          )}
        </Card>

        <Card style={styles.card}>
          <Label>APK Variant Selection: universal vs arm64-v8a</Label>
          <Text style={[styles.description, { color: colors.textMuted, fontSize: sizes.sub }]}>
            • <Text style={{ fontWeight: '700', color: colors.text }}>arm64-v8a</Text>: Recommended for modern physical Android devices. Smaller download size because it includes only 64-bit ARM native binaries.{'\n'}
            • <Text style={{ fontWeight: '700', color: colors.text }}>universal</Text>: Contains native libraries for all architectures (arm64-v8a, x86_64). Roughly 2x larger file size, but installs on any compatible device architecture.{'\n'}
            • <Text style={{ fontWeight: '700', color: colors.text }}>x86_64</Text>: Used exclusively for development emulators on desktop PCs.
          </Text>
        </Card>

        <Card style={styles.card}>
          <Label>16 KB Page-Size Alignment</Label>
          <Text style={[styles.description, { color: colors.textMuted, fontSize: sizes.sub }]}>
            Android 15 introduces optional support for 16 KB memory page sizes. While standard Android builds traditionally use 4 KB pages, devices configured or booting with 16 KB page size mode require shared native libraries (.so) to be aligned to 16 KB boundaries. If you sideload on a device running 16 KB mode, ensure the native libraries have 16 KB alignment or the app will fail to load native modules.
          </Text>
        </Card>

        <Card style={styles.card}>
          <Label>SMS Communication Guard</Label>
          <Text style={[styles.description, { color: colors.textMuted, fontSize: sizes.sub }]}>
            Notice: Vela does NOT request or use the dangerous runtime permission SEND_SMS. SMS actions dispatch via Intent.ACTION_SENDTO to open the system SMS composer safely. The guard for SMS is the in-app safety tier ("Send Communications" in Medium Risk Actions above), which asks for your confirmation before opening the composer.
          </Text>
        </Card>
      </View>

      <ScreenMirrorModal />
      <SessionHistorySheet />
    </AuroraScreen>
  );
}

const styles = StyleSheet.create({
  section: {
    marginBottom: 20,
  },
  sectionTitle: {
    fontWeight: '700',
    letterSpacing: 0.5,
    marginBottom: 4,
    paddingHorizontal: 4,
  },
  sectionSubtitle: {
    marginBottom: 12,
    paddingHorizontal: 4,
  },
  card: {
    marginBottom: 12,
    padding: 12,
  },
  description: {
    marginTop: 4,
    marginBottom: 12,
    lineHeight: 16,
  },
  pillContainer: {
    marginTop: 4,
  },
  actionBtn: {
    borderWidth: 1,
    borderRadius: 8,
    paddingVertical: 8,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
  },
  actionBtnText: {
    fontWeight: '600',
  },
  guidanceBox: {
    borderWidth: 1,
    borderRadius: 8,
    paddingVertical: 10,
    paddingHorizontal: 12,
    marginTop: 4,
  },
  guidanceText: {
    lineHeight: 18,
  },
  pluginHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    flexWrap: 'wrap',
  },
  badgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  badge: {
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  badgeText: {
    fontWeight: '600',
  },
  pluginErrorText: {
    marginTop: 8,
  },
});
