import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { useRouter } from 'expo-router';
import { AuroraScreen, Card, useAurora } from '../../components/ui/settingsKit';
import { useConfigStore } from '../../store/useConfigStore';

type CategoryGroup = {
  title: string;
  rows: { icon: string; label: string; hint: string; route: string }[];
};

const GROUPS: CategoryGroup[] = [
  {
    title: 'Connection & Accounts',
    rows: [
      { icon: '⚡', label: 'Server & API Key', hint: 'URL, key, connection mode', route: '/settings/connection' },
      { icon: '☁️', label: 'Cloud Providers', hint: 'Gemini, OpenAI, Claude, OpenRouter, Groq', route: '/settings/cloud-providers' },
      { icon: '🔑', label: 'Google Workspace', hint: 'Gmail · Calendar · Drive', route: '/settings/connection' },
    ],
  },
  {
    title: 'Permissions',
    rows: [
      { icon: '🛡️', label: 'Permissions', hint: 'App & agent permissions', route: '/settings/permissions' },
      { icon: '🔌', label: 'Shizuku Setup', hint: 'Privileged ops · pairing guide', route: '/settings/shizuku' },
    ],
  },
  {
    title: 'Appearance',
    rows: [
      { icon: '🎨', label: 'Theme', hint: '6 aurora atmospheres', route: '/settings/appearance' },
      { icon: '✨', label: 'Accent & Font', hint: '8 energies · 3 sizes', route: '/settings/appearance' },
    ],
  },
  {
    title: 'Agent',
    rows: [
      { icon: '🤖', label: 'Agent Prompt', hint: 'Agent, model, temperature, system prompt', route: '/settings/agent' },
      { icon: '🧩', label: 'Plugins', hint: 'Browse and install plugin packs', route: '/settings/plugins' },
      { icon: '🛡️', label: 'Device Agent Permissions', hint: 'Auto/Ask/Block safety settings', route: '/settings/device-agent' }
    ]
  },
  {
    title: 'Multimodal',
    rows: [
      { icon: '🖼️', label: 'Multimodal Chat', hint: 'Image attachments, privacy, limits', route: '/settings/multimodal' },
      { icon: '🎨', label: 'Generated Image Gallery', hint: 'History, storage capacity, regeneration', route: '/gallery' },
    ],
  },
  {
    title: 'Local AI',
    rows: [
      { icon: '📱', label: 'Local Mode & Models', hint: 'On-device inference, downloads', route: '/settings/local-ai' },
      { icon: '🧾', label: 'JSON Extraction', hint: 'Schema in, typed JSON out — on-device', route: '/settings/extract' },
    ],
  },
  {
    title: 'Notifications',
    rows: [
      { icon: '🔔', label: 'Notifications', hint: 'Quiet hours, channels, deferred delivery', route: '/settings/notifications' },
    ],
  },
  {
    title: 'Messaging',
    rows: [
      { icon: '💬', label: 'Suggestion Starters', hint: 'Welcome-view starter cards', route: '/settings/messaging' },
      { icon: '🧩', label: 'Plugins', hint: 'Starter packs, install & uninstall', route: '/settings/plugins' },
      { icon: '🌅', label: 'Daily Morning Briefing', hint: 'Schedule, sections, watch items', route: '/settings/briefing' },
      { icon: '📝', label: 'Daily Check-in', hint: 'Reminder time, days, mute', route: '/settings/checkin' },
    ],
  },
  {
    title: 'Diagnostics',
    rows: [
      { icon: 'perf', label: 'Performance & Diagnostics', hint: 'Response speeds, smoothness, storage stats', route: '/settings/performance' },
    ],
  },
  {
    title: 'About & Danger',
    rows: [
      { icon: '🧭', label: 'Replay Onboarding', hint: 'Walk through setup and feature tour', route: '/setup?replay=true' },
      { icon: 'ℹ️', label: 'About', hint: 'App info', route: '/settings/about' },
      { icon: '⚠️', label: 'Danger Zone', hint: 'Reset server connection', route: '/settings/about' },
    ],
  },
];

export default function SettingsIndexScreen() {
  const router = useRouter();
  const { colors, sizes } = useAurora();

  return (
    <AuroraScreen title="Settings" onBack={() => router.navigate('/')}>
      {GROUPS.map((group) => (
        <View key={group.title}>
          <Text style={[styles.groupTitle, { color: colors.textMuted, fontSize: sizes.sub }]}>
            {group.title.toUpperCase()}
          </Text>
          <Card style={styles.groupCard}>
            {group.rows.map((row, i) => (
              <Pressable
                key={row.label}
                accessibilityRole="button"
                accessibilityLabel={row.label}
                style={({ pressed }) => [
                  styles.row,
                  i > 0 && { borderTopWidth: 1, borderTopColor: colors.glassBorder },
                  pressed && { backgroundColor: 'rgba(255, 255, 255, 0.04)', opacity: 0.85 },
                ]}
                onPress={() => {
                  if (row.route.startsWith('/setup?replay=true')) {
                    useConfigStore.getState().setIsReplayingOnboarding(true);
                  }
                  router.push(row.route as never);
                }}
              >
                <View style={[styles.rowIcon, { borderColor: colors.glassBorder, backgroundColor: colors.card }]}>
                  {row.icon === 'perf' ? (
                    <Svg width={18} height={18} viewBox="0 0 24 24" fill="none">
                      <Path
                        d="M12 4a8 8 0 0 0-8 8c0 2.2.9 4.2 2.3 5.7M12 4a8 8 0 0 1 8 8c0 2.2-.9 4.2-2.3 5.7M12 12l4-4M12 12v.01"
                        stroke={colors.text}
                        strokeWidth={2}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </Svg>
                  ) : (
                    <Text style={{ fontSize: sizes.sub + 4 }}>{row.icon}</Text>
                  )}
                </View>
                <View style={styles.rowBody}>
                  <Text style={[styles.rowLabel, { color: colors.text, fontSize: sizes.text }]}>
                    {row.label}
                  </Text>
                  <Text style={[styles.rowHint, { color: colors.textMuted, fontSize: sizes.sub }]}>
                    {row.hint}
                  </Text>
                </View>
                <Text style={[styles.chevron, { color: colors.textDark, fontSize: sizes.text + 2 }]}>›</Text>
              </Pressable>
            ))}
          </Card>
        </View>
      ))}
    </AuroraScreen>
  );
}

const styles = StyleSheet.create({
  groupTitle: {
    fontWeight: '700',
    letterSpacing: 0.8,
    marginBottom: 6,
    paddingHorizontal: 4,
  },
  groupCard: {
    padding: 4,
    gap: 0,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 10,
  },
  rowIcon: {
    width: 34,
    height: 34,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowBody: {
    flex: 1,
  },
  rowLabel: {
    fontWeight: '600',
  },
  rowHint: {
    marginTop: 1,
  },
  chevron: {
    opacity: 0.7,
  },
});
