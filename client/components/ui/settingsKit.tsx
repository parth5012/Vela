import React, { useEffect, useRef } from 'react';
import {
  Animated,
  Switch,
  View,
  Text,
  TextInput,
  ScrollView,
  ActivityIndicator,
  type StyleProp,
  type ViewStyle,
  type TextInputProps,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Svg, { Path } from 'react-native-svg';
import Grain from './Grain';
import PressableScale from './PressableScale';
import { useRouter } from 'expo-router';
import { useConfigStore } from '../../store/useConfigStore';
import { ACCENT_COLORS, hexToRgba, isDarkTheme } from '../../utils/theme';
import { useAurora } from '../../hooks/useAurora';
import { useReducedMotion } from '../../hooks/useReducedMotion';
import { SPRINGS, PRESS_SCALE } from '../../utils/motion';
import { triggerHaptic } from '../../utils/haptics';
import { getDangerButtonStyles, styles } from './settingsKitStyles';

export { useAurora };

// Shared Aurora design system for the Settings stack (and future screens).
// Theme = atmosphere (sky/glass/text from THEME_COLORS), accent = energy
// (aurora gradient resolving the send buttons, active states, glow).

export function AuroraScreen({
  title,
  subtitle,
  onBack,
  scrollable = true,
  showHeader = true,
  children,
}: {
  title: string;
  subtitle?: string;
  onBack?: () => void;
  scrollable?: boolean;
  showHeader?: boolean;
  children: React.ReactNode;
}) {
  const { colors, sizes, aurora } = useAurora();
  const router = useRouter();
  const handleBack = onBack ?? (() => router.back());

  return (
    <LinearGradient colors={[colors.skyTop, colors.skyBottom]} style={styles.screen}>
      <Grain />
      {showHeader && (
        <View style={styles.header}>
          <PressableScale onPress={handleBack} hitSlop={10} style={styles.backBtn} accessibilityLabel="Back">
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
              <Svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke={colors.textMuted} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round">
                <Path d="M15 18l-6-6 6-6" />
              </Svg>
              <Text style={[styles.backText, { color: colors.textMuted, fontSize: sizes.text }]}>Back</Text>
            </View>
          </PressableScale>
          <Text
            style={[styles.headerTitle, { color: colors.text, fontSize: 16, fontWeight: '600' }]}
            numberOfLines={1}
          >
            {title}
          </Text>
          <View style={styles.backBtn} />
        </View>
      )}
      {subtitle ? (
        <Text style={[styles.subtitle, { color: colors.textMuted, fontSize: sizes.sub }]}>{subtitle}</Text>
      ) : null}
      {scrollable ? (
        <ScrollView
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
        >
          {children}
        </ScrollView>
      ) : (
        <View style={styles.nonScrollContent}>{children}</View>
      )}
    </LinearGradient>
  );
}

export function Card({
  children,
  style,
}: {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useAurora();
  return (
    <View style={[styles.card, { backgroundColor: colors.glass, borderColor: colors.glassBorder }, style]}>
      {children}
    </View>
  );
}

export function SectionTitle({ children }: { children: React.ReactNode }) {
  const { colors, sizes } = useAurora();
  return (
    <Text style={[styles.sectionTitle, { color: colors.text, fontSize: sizes.title }]}>{children}</Text>
  );
}

export function SectionSubtitle({ children }: { children: React.ReactNode }) {
  const { colors, sizes } = useAurora();
  return (
    <Text style={[styles.subtitle, { color: colors.textMuted, fontSize: sizes.sub }]}>{children}</Text>
  );
}

export function Label({ children }: { children: React.ReactNode }) {
  const { colors, sizes } = useAurora();
  return (
    <Text style={[styles.label, { color: colors.textMuted, fontSize: sizes.sub }]}>{children}</Text>
  );
}

export function Field({ label, style, ...rest }: { label: string } & TextInputProps) {
  const { colors, sizes } = useAurora();
  return (
    <View style={styles.fieldGroup}>
      <Text style={[styles.label, { color: colors.textMuted, fontSize: sizes.sub }]}>{label}</Text>
      <TextInput
        accessibilityLabel={rest.accessibilityLabel ?? label}
        style={[
          styles.input,
          { backgroundColor: colors.card, borderColor: colors.border, color: colors.text, fontSize: sizes.text },
          style,
        ]}
        placeholderTextColor={colors.textDark}
        {...rest}
      />
    </View>
  );
}

export function PillGroup<T extends string>({
  options,
  value,
  onChange,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  const { colors, sizes, aurora } = useAurora();
  return (
    <View style={styles.rowWrap}>
      {options.map((o) => {
        const selected = o.value === value;
        return (
          <PressableScale
            key={o.value}
            scaleTo={0.96}
            style={({ pressed }) => [
              styles.pill,
              { backgroundColor: colors.card, borderColor: colors.border },
              selected && { borderColor: aurora.acc1, borderWidth: 1.5, backgroundColor: hexToRgba(aurora.acc1, 0.14) },
              pressed && { opacity: 0.85 },
            ]}
            onPress={() => onChange(o.value)}
            accessibilityState={{ selected }}
            accessibilityLabel={o.label}
          >
            <Text
              style={[
                styles.pillText,
                { color: selected ? aurora.acc1 : colors.textMuted, fontSize: sizes.text - 1, fontWeight: selected ? '700' : '500' },
              ]}
            >
              {o.label}
            </Text>
          </PressableScale>
        );
      })}
    </View>
  );
}

export function ChipGroup({
  options,
  value,
  onChange,
}: {
  options: { value: string; label: string }[];
  value: string;
  onChange: (v: string) => void;
}) {
  const { colors, sizes, aurora } = useAurora();
  return (
    <View style={styles.rowWrap}>
      {options.map((o) => {
        const selected = o.value === value;
        return (
          <PressableScale
            key={o.value}
            scaleTo={0.96}
            style={({ pressed }) => [
              styles.chip,
              { backgroundColor: colors.bubbleAssistant, borderColor: colors.border },
              selected && { borderColor: aurora.acc1, backgroundColor: hexToRgba(aurora.acc1, 0.12) },
              pressed && { opacity: 0.85 },
            ]}
            onPress={() => onChange(o.value)}
            accessibilityState={{ selected }}
            accessibilityLabel={o.label}
          >
            <Text
              style={[
                styles.chipText,
                { color: selected ? colors.text : colors.textMuted, fontSize: sizes.text - 2 },
              ]}
            >
              {o.label}
            </Text>
          </PressableScale>
        );
      })}
    </View>
  );
}

export function PrimaryButton({
  label,
  onPress,
  loading,
  disabled,
}: {
  label: string;
  onPress: () => void;
  loading?: boolean;
  disabled?: boolean;
}) {
  const { aurora, sizes } = useAurora();
  return (
    <PressableScale
      scaleTo={0.96}
      style={({ pressed }) => [
        styles.primary,
        {
          backgroundColor: aurora.acc1,
          shadowColor: aurora.acc1,
          shadowOpacity: 0.18,
          shadowRadius: 8,
          shadowOffset: { width: 0, height: 3 },
          elevation: 3,
        },
        pressed && { opacity: 0.9 },
        (disabled || loading) && { opacity: 0.6 },
      ]}
      onPress={onPress}
      disabled={disabled || loading}
      accessibilityState={{ busy: loading || false }}
      accessibilityLabel={label}
    >
      {loading ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <ActivityIndicator color={aurora.onAccent} size="small" />
          <Text style={[styles.primaryText, { color: aurora.onAccent, fontSize: sizes.text }]}>{label}</Text>
        </View>
      ) : (
        <Text style={[styles.primaryText, { color: aurora.onAccent, fontSize: sizes.text }]}>{label}</Text>
      )}
    </PressableScale>
  );
}

export function DangerButton({
  label,
  onPress,
  accessibilityLabel,
}: {
  label: string;
  onPress: () => void;
  accessibilityLabel?: string;
}) {
  const { theme, sizes } = useAurora();
  const scheme = getDangerButtonStyles(isDarkTheme(theme));
  return (
    <PressableScale
      scaleTo={0.96}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel || label}
      style={({ pressed }) => [
        styles.danger,
        scheme.container,
        pressed && { opacity: 0.85 },
      ]}
      onPress={onPress}
    >
      <Text style={[styles.dangerText, scheme.text, { fontSize: sizes.text }]}>{label}</Text>
    </PressableScale>
  );
}

export function SecondaryButton({
  label,
  onPress,
  disabled,
  accessibilityLabel,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  accessibilityLabel?: string;
}) {
  const { colors, sizes } = useAurora();
  return (
    <PressableScale
      scaleTo={0.96}
      accessibilityLabel={accessibilityLabel || label}
      accessibilityState={{ disabled: disabled || false }}
      style={({ pressed }) => [
        styles.secondary,
        {
          borderColor: colors.border,
          backgroundColor: colors.card,
        },
        pressed && { opacity: 0.75 },
        disabled && { opacity: 0.4 },
      ]}
      onPress={onPress}
      disabled={disabled}
    >
      <Text style={[styles.secondaryText, { color: colors.text, fontSize: sizes.text }]}>{label}</Text>
    </PressableScale>
  );
}

export function AccentDotItem({
  color,
  selected,
  auroraAcc1,
  onPress,
}: {
  color: keyof typeof ACCENT_COLORS;
  selected: boolean;
  auroraAcc1: string;
  onPress: () => void;
}) {
  const reducedMotion = useReducedMotion();
  const popAnim = useRef(new Animated.Value(selected ? 1 : 0)).current;
  const hasMounted = useRef(false);

  useEffect(() => {
    if (!hasMounted.current) {
      hasMounted.current = true;
      popAnim.setValue(selected ? 1 : 0);
      return;
    }

    if (selected) {
      if (reducedMotion) {
        popAnim.setValue(1);
        return;
      }
      popAnim.setValue(0.7);
      const anim = Animated.spring(popAnim, {
        toValue: 1,
        ...SPRINGS.pop,
      });
      anim.start();
      return () => anim.stop();
    } else {
      popAnim.setValue(0);
    }
  }, [selected, reducedMotion, popAnim]);

  const handlePress = () => {
    if (selected) return;
    triggerHaptic('selection');
    onPress();
  };

  return (
    <PressableScale
      scaleTo={PRESS_SCALE.badge}
      haptic={false}
      style={({ pressed }) => [
        styles.accentDot,
        { backgroundColor: ACCENT_COLORS[color] },
        selected && { borderColor: '#ffffff', shadowColor: '#1D1B20', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.35, shadowRadius: 2.5, elevation: 2 },
        pressed && { opacity: 0.85 },
      ]}
      onPress={handlePress}
      accessibilityLabel={`Accent ${color}`}
      accessibilityState={{ selected }}
      hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
    >
      {selected ? (
        <Animated.View
          style={{
            transform: reducedMotion ? [] : [{ scale: popAnim }],
          }}
        >
          <Text style={{ color: '#ffffff', fontSize: 13, fontWeight: '900' }}>✓</Text>
        </Animated.View>
      ) : null}
    </PressableScale>
  );
}

/**
 * Wayfinder #173 Audit — settingsKit / Shell Polish
 * AuroraScreen headerTitle weight 600 (not 700/900 except VELA logo) via headerTitle fontWeight 600 — matches _layout formatter rule.
 * DangerButton minHeight 48 pressed rgba(239,68,68,0.18) accessibilityRole button; PrimaryButton 48dp target retained.
 * Accent swatches: 32dp circles, selected ring 2px aurora.acc1 + checkmark, AA contrast on glass bg (glassBorder vs accent).
 * Spec #174: enforce 32dp + 2px aurora.acc1 ring, AA contrast, 48dp targets.
 */
export function AccentDots() {
  const aurora = useAurora().aurora;
  const accentColor = useConfigStore((s) => s.accentColor);
  const setAccentColor = useConfigStore((s) => s.setAccentColor);
  const keys: Array<keyof typeof ACCENT_COLORS> = [
    'berry', 'amber', 'orange', 'emerald',
    'teal', 'indigo', 'rose', 'blue'
  ];

  return (
    <View style={{ gap: 16, alignItems: 'center' }}>
      <View style={{ flexDirection: 'row', gap: 18, justifyContent: 'center' }}>
        {keys.slice(0, 4).map((color) => (
          <AccentDotItem
            key={color}
            color={color}
            selected={accentColor === color}
            auroraAcc1={aurora.acc1}
            onPress={() => setAccentColor(color as any)}
          />
        ))}
      </View>
      <View style={{ flexDirection: 'row', gap: 18, justifyContent: 'center' }}>
        {keys.slice(4, 8).map((color) => (
          <AccentDotItem
            key={color}
            color={color}
            selected={accentColor === color}
            auroraAcc1={aurora.acc1}
            onPress={() => setAccentColor(color as any)}
          />
        ))}
      </View>
    </View>
  );
}

export function ToggleRow({
  label,
  subtitle,
  value,
  onValueChange,
  accessibilityLabel,
  disabled,
}: {
  label: string;
  subtitle?: string;
  value: boolean;
  onValueChange: (val: boolean) => void;
  accessibilityLabel?: string;
  disabled?: boolean;
}) {
  const { colors, sizes, aurora } = useAurora();
  return (
    <View style={styles.toggleRow}>
      <View style={styles.toggleTextWrap}>
        <Text style={[styles.toggleTitle, { color: colors.text, fontSize: sizes.text }]}>
          {label}
        </Text>
        {subtitle ? (
          <Text style={[styles.toggleSub, { color: colors.textMuted, fontSize: sizes.sub }]}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      <Switch
        value={value}
        onValueChange={onValueChange}
        disabled={disabled}
        accessibilityRole="switch"
        accessibilityLabel={accessibilityLabel ?? label}
        accessibilityState={{ checked: value, disabled: Boolean(disabled) }}
        trackColor={{ false: colors.border, true: aurora.acc1 }}
        thumbColor={colors.card}
      />
    </View>
  );
}

export function MetricValue({
  value,
  accessibilityLabel,
  color,
  fontSize,
}: {
  value: string;
  accessibilityLabel?: string;
  color?: string;
  fontSize?: number;
}) {
  const { colors, sizes } = useAurora();
  return (
    <Text
      style={[
        styles.metricValue,
        {
          color: color ?? colors.text,
          fontSize: fontSize ?? sizes.text,
        },
      ]}
      accessibilityLabel={accessibilityLabel ?? value}
    >
      {value}
    </Text>
  );
}

export function StatRow({
  label,
  value,
  accessibilityLabel,
  valueColor,
  isLast,
}: {
  label: string;
  value: string;
  accessibilityLabel?: string;
  valueColor?: string;
  isLast?: boolean;
}) {
  const { colors, sizes } = useAurora();
  return (
    <View
      style={[
        styles.statRow,
        {
          borderBottomColor: isLast ? 'transparent' : colors.border,
          borderBottomWidth: isLast ? 0 : 1,
        },
      ]}
    >
      <Text style={[styles.statLabel, { color: colors.textMuted, fontSize: sizes.sub }]}>
        {label}
      </Text>
      <MetricValue
        value={value}
        accessibilityLabel={accessibilityLabel ?? `${label}: ${value}`}
        color={valueColor}
        fontSize={sizes.sub}
      />
    </View>
  );
}
