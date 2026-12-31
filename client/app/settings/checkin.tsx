import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, Pressable, StyleSheet, Switch, ActivityIndicator, Alert } from 'react-native';
import { useRouter } from 'expo-router';
import {
  AuroraScreen,
  Card,
  SectionTitle,
  SectionSubtitle,
  PrimaryButton,
  useAurora,
} from '../../components/ui/settingsKit';
import {
  CHECKIN_PLUGIN_ID,
  clearLocalCheckinSchedule,
  loadCheckinSettings,
  applyCheckinSettings,
  DEFAULT_CHECKIN_SETTINGS,
  type CheckinSettings,
} from '../../utils/checkIn';
import { usePluginStore } from '../../store/usePluginStore';

const WEEKDAYS = [
  { value: 1, label: 'S' },
  { value: 2, label: 'M' },
  { value: 3, label: 'T' },
  { value: 4, label: 'W' },
  { value: 5, label: 'T' },
  { value: 6, label: 'F' },
  { value: 7, label: 'S' },
];

function Stepper({
  label,
  value,
  display,
  onChange,
  min,
  max,
  disabled,
}: {
  label: string;
  value: number;
  display: string;
  onChange: (next: number) => void;
  min: number;
  max: number;
  disabled?: boolean;
}) {
  const { colors, sizes } = useAurora();
  return (
    <View style={styles.stepper}>
      <Text style={[styles.stepperLabel, { color: colors.textMuted, fontSize: sizes.sub }]}>{label}</Text>
      <View style={styles.stepperRow}>
        <Pressable
          disabled={disabled}
          onPress={() => onChange(value <= min ? max : value - 1)}
          style={({ pressed }) => [styles.stepBtn, { borderColor: colors.glassBorder, opacity: disabled ? 0.4 : pressed ? 0.6 : 1 }]}
          accessibilityRole="button"
          accessibilityLabel={`Decrease ${label}`}
          accessibilityState={{ disabled: Boolean(disabled) }}
        >
          <Text style={[styles.stepBtnText, { color: colors.text }]}>−</Text>
        </Pressable>
        <Text style={[styles.stepperValue, { color: colors.text, fontSize: sizes.text + 6 }]}>{display}</Text>
        <Pressable
          disabled={disabled}
          onPress={() => onChange(value >= max ? min : value + 1)}
          style={({ pressed }) => [styles.stepBtn, { borderColor: colors.glassBorder, opacity: disabled ? 0.4 : pressed ? 0.6 : 1 }]}
          accessibilityRole="button"
          accessibilityLabel={`Increase ${label}`}
          accessibilityState={{ disabled: Boolean(disabled) }}
        >
          <Text style={[styles.stepBtnText, { color: colors.text }]}>+</Text>
        </Pressable>
      </View>
    </View>
  );
}

export default function CheckinSettingsScreen() {
  const router = useRouter();
  const { colors, sizes, aurora } = useAurora();
  const installedPlugins = usePluginStore((s) => s.installed);
  const catalogPlugins = usePluginStore((s) => s.catalog);
  const busyPluginId = usePluginStore((s) => s.busyPluginId);
  const loadCatalog = usePluginStore((s) => s.loadCatalog);
  const updateInstallConfig = usePluginStore((s) => s.updateInstallConfig);
  const installedCheckin = installedPlugins.find(
    (item) => item.plugin_id === CHECKIN_PLUGIN_ID && item.enabled
  );
  const isPluginInstalled = Boolean(installedCheckin);
  const isPluginBusy = busyPluginId === CHECKIN_PLUGIN_ID;
  const serverConfigKey = installedCheckin?.install_config
    ? JSON.stringify(installedCheckin.install_config)
    : null;
  const isDirtyRef = useRef(false);
  const [settings, setSettings] = useState<CheckinSettings>({ ...DEFAULT_CHECKIN_SETTINGS });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (catalogPlugins.length === 0 && installedPlugins.length === 0) {
      void loadCatalog();
    }
  }, [catalogPlugins.length, installedPlugins.length, loadCatalog]);

  useEffect(() => {
    let cancelled = false;
    if (serverConfigKey) {
      if (!isDirtyRef.current) {
        const parsed = JSON.parse(serverConfigKey) as CheckinSettings;
        setSettings({ ...parsed, weekdays: [...parsed.weekdays] });
      }
      setLoading(false);
      return;
    }
    loadCheckinSettings()
      .then((loaded) => {
        if (!cancelled && !isDirtyRef.current) setSettings(loaded);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [serverConfigKey]);

  const patchSettings = useCallback((patch: Partial<CheckinSettings>) => {
    isDirtyRef.current = true;
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const toggleWeekday = useCallback((day: number) => {
    if (!isPluginInstalled) return;
    isDirtyRef.current = true;
    setSettings((prev) => ({
      ...prev,
      weekdays: prev.weekdays.includes(day)
        ? prev.weekdays.filter((d) => d !== day)
        : [...prev.weekdays, day].sort(),
    }));
  }, [isPluginInstalled]);

  const handleSave = useCallback(async () => {
    if (!isPluginInstalled || isPluginBusy) return;
    setSaving(true);
    try {
      const saved = await updateInstallConfig(CHECKIN_PLUGIN_ID, settings);
      if (!saved) {
        Alert.alert('Error', 'Could not save check-in schedule to the server.');
        return;
      }
      const stillInstalled = usePluginStore
        .getState()
        .installed.some((item) => item.plugin_id === CHECKIN_PLUGIN_ID && item.enabled);
      if (!stillInstalled) return;
      isDirtyRef.current = false;
      await applyCheckinSettings(saved);
      Alert.alert('Saved', 'Your daily check-in reminder is scheduled.');
    } catch {
      Alert.alert('Error', 'Could not schedule the reminder. Is notifications permission granted?');
    } finally {
      setSaving(false);
    }
  }, [isPluginBusy, isPluginInstalled, settings, updateInstallConfig]);

  const handleStopLegacyReminders = useCallback(async () => {
    isDirtyRef.current = false;
    await clearLocalCheckinSchedule();
    setSettings({ ...DEFAULT_CHECKIN_SETTINGS });
    Alert.alert('Stopped', 'Local check-in reminders have been cleared.');
  }, []);

  if (loading) {
    return (
      <AuroraScreen title="Daily Check-in" onBack={() => router.back()}>
        <ActivityIndicator size="large" />
      </AuroraScreen>
    );
  }

  const timeLabel = `${String(settings.hour).padStart(2, '0')}:${String(settings.minute).padStart(2, '0')}`;

  return (
    <AuroraScreen title="Daily Check-in" onBack={() => router.back()}>
      {!isPluginInstalled && (
        <Card style={styles.card}>
          <Text style={[styles.rowLabel, { color: colors.text, fontSize: sizes.text }]}>
            Daily Check-in plugin is not installed
          </Text>
          <Text style={[styles.rowHint, { color: colors.textMuted, fontSize: sizes.sub }]}>
            Install Daily Check-in in Settings → Plugins to edit reminder schedules.
          </Text>
          <PrimaryButton
            label="Open Plugins"
            onPress={() => router.push('/settings/plugins')}
          />
          <Pressable
            onPress={handleStopLegacyReminders}
            accessibilityRole="button"
            accessibilityLabel="Stop local reminders"
            style={({ pressed }) => [
              styles.stepBtn,
              {
                width: '100%',
                borderColor: colors.glassBorder,
                opacity: pressed ? 0.6 : 1,
              },
            ]}
          >
            <Text style={{ color: colors.textMuted, fontSize: sizes.sub, fontWeight: '600' }}>
              Stop local reminders
            </Text>
          </Pressable>
        </Card>
      )}
      <SectionTitle>Reminder time</SectionTitle>
      <SectionSubtitle>A gentle local notification invites the check-in at your chosen time.</SectionSubtitle>
      <Card style={styles.card}>
        <Text style={[styles.timePreview, { color: colors.text, fontSize: sizes.text + 10 }]}>{timeLabel}</Text>
        <View style={styles.stepperGroup}>
          <Stepper disabled={!isPluginInstalled} label="Hour" value={settings.hour} display={String(settings.hour).padStart(2, '0')} min={0} max={23} onChange={(hour) => patchSettings({ hour })} />
          <Stepper disabled={!isPluginInstalled} label="Minute" value={settings.minute} display={String(settings.minute).padStart(2, '0')} min={0} max={59} onChange={(minute) => patchSettings({ minute })} />
        </View>
      </Card>

      <SectionTitle>Days</SectionTitle>
      <SectionSubtitle>No days selected means every day.</SectionSubtitle>
      <Card style={styles.card}>
        <View style={styles.weekRow}>
          {WEEKDAYS.map((day) => {
            const active = settings.weekdays.includes(day.value);
            return (
              <Pressable
                key={day.value}
                disabled={!isPluginInstalled}
                onPress={() => toggleWeekday(day.value)}
                style={[
                  styles.weekChip,
                  {
                    borderColor: colors.glassBorder,
                    backgroundColor: active ? aurora.acc1 : 'transparent',
                    opacity: isPluginInstalled ? 1 : 0.4,
                  },
                ]}
                accessibilityRole="button"
                accessibilityState={{ selected: active, disabled: !isPluginInstalled }}
              >
                <Text style={{ color: active ? aurora.onAccent : colors.textMuted, fontWeight: '700' }}>
                  {day.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </Card>

      <SectionTitle>Notifications</SectionTitle>
      <Card style={styles.card}>
        <View style={styles.muteRow}>
          <View style={{ flex: 1 }}>
            <Text style={[styles.rowLabel, { color: colors.text, fontSize: sizes.text }]}>Mute reminders</Text>
            <Text style={[styles.rowHint, { color: colors.textMuted, fontSize: sizes.sub }]}>
              Keeps the schedule but silences the channel.
            </Text>
          </View>
          <Switch
            disabled={!isPluginInstalled}
            value={settings.muted}
            onValueChange={(muted) => patchSettings({ muted })}
            accessibilityLabel="Mute check-in reminders"
          />
        </View>
      </Card>

      <PrimaryButton
        label={saving ? 'Saving…' : 'Save schedule'}
        onPress={handleSave}
        loading={saving}
        disabled={!isPluginInstalled || isPluginBusy || saving}
      />
    </AuroraScreen>
  );
}

const styles = StyleSheet.create({
  card: {
    marginBottom: 12,
    padding: 14,
    gap: 12,
  },
  timePreview: {
    fontWeight: '800',
    textAlign: 'center',
    fontVariant: ['tabular-nums'],
  },
  stepperGroup: {
    flexDirection: 'row',
    justifyContent: 'space-around',
  },
  stepper: {
    alignItems: 'center',
    gap: 8,
  },
  stepperLabel: {
    fontWeight: '600',
  },
  stepperRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  stepperValue: {
    fontWeight: '800',
    minWidth: 56,
    textAlign: 'center',
    fontVariant: ['tabular-nums'],
  },
  stepBtn: {
    width: 40,
    height: 40,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepBtnText: {
    fontSize: 22,
    fontWeight: '700',
  },
  weekRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  weekChip: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  muteRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  rowLabel: {
    fontWeight: '600',
  },
  rowHint: {
    marginTop: 2,
  },
});
