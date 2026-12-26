/**
 * Module: client/components/ui/ThreadRow
 * Intent: Single "Recent Chats" thread row (title + pin prefix + timestamp + streaming indicator),
 *   extracted verbatim from components/ui/DrawerContent.tsx with subtle micro-interactions.
 * Public API: ThreadRow props { thread, isActive, streaming, colors, accentHex, onSelect, onOpenOptions }.
 * Invariants: delayLongPress={450} overflow via ThreadOptionsModal; timestamp via utils/timeAgo.
 * Side Effects: none (pure render).
 * Maintenance: Update this block when exports, invariants, side effects, or ownership change.
 */
import React, { useEffect, useRef } from 'react';
import { Animated, Pressable, Text, View } from 'react-native';
import type { Thread } from '../../types/chat';
import { formatDistanceToNow } from '../../utils/timeAgo';
import { styles } from './drawerContentStyles';
import { DURATIONS, EASING } from '../../utils/motion';
import { useReducedMotion } from '../../hooks/useReducedMotion';

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

type ThreadRowProps = {
  thread: Thread;
  isActive: boolean;
  streaming: boolean;
  colors: any;
  accentHex: string;
  onSelect: (id: string) => void;
  onOpenOptions: (thread: Thread) => void;
};

function ThreadRow({
  thread,
  isActive,
  streaming,
  colors,
  accentHex,
  onSelect,
  onOpenOptions,
}: ThreadRowProps) {
  const timeAgo = thread.updated_at ? formatDistanceToNow(thread.updated_at) : '';
  const pulse = useRef(new Animated.Value(0.4)).current;
  const scale = useRef(new Animated.Value(1)).current;
  const pressOpacity = useRef(new Animated.Value(1)).current;
  const reducedMotion = useReducedMotion();

  useEffect(() => {
    if (!streaming) {
      pulse.setValue(0.4);
      return;
    }
    // Under reduced motion, bypass continuous looping pulse and hold at constant visible opacity
    if (reducedMotion) {
      pulse.setValue(1.0);
      return;
    }
    // 800ms ambient pulsing indicator for active LLM streaming response
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1.0, duration: 800, easing: EASING.out, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0.4, duration: 800, easing: EASING.out, useNativeDriver: true }),
      ])
    );
    loop.start();
    return () => {
      loop.stop();
      pulse.setValue(0.4);
    };
  }, [streaming, reducedMotion, pulse]);

  const handlePressIn = () => {
    if (!reducedMotion) {
      Animated.timing(scale, {
        toValue: 0.98,
        duration: DURATIONS.press,
        easing: EASING.out,
        useNativeDriver: true,
      }).start();
    } else {
      Animated.timing(pressOpacity, {
        toValue: 0.85,
        duration: DURATIONS.press,
        easing: EASING.out,
        useNativeDriver: true,
      }).start();
    }
  };

  const handlePressOut = () => {
    if (!reducedMotion) {
      Animated.timing(scale, {
        toValue: 1,
        duration: DURATIONS.press,
        easing: EASING.out,
        useNativeDriver: true,
      }).start();
      Animated.timing(pressOpacity, {
        toValue: 1,
        duration: DURATIONS.press,
        easing: EASING.out,
        useNativeDriver: true,
      }).start();
    } else {
      // Reduced motion drops scale changes; restore resting values so a
      // preference flip mid-press cannot leave the row scaled or dimmed.
      scale.setValue(1);
      Animated.timing(pressOpacity, {
        toValue: 1,
        duration: DURATIONS.press,
        easing: EASING.out,
        useNativeDriver: true,
      }).start();
    }
  };

  // If the motion preference changes mid-press, drop both press-feedback
  // values back to rest (setValue also stops any animation on the value).
  useEffect(() => {
    scale.setValue(1);
    pressOpacity.setValue(1);
  }, [reducedMotion, scale, pressOpacity]);

  const accessibilityLabel = `Chat thread: ${thread.title}${
    thread.is_pinned ? ', pinned' : ''
  }${streaming ? ', streaming response' : ''}${timeAgo ? `, ${timeAgo}` : ''}`;

  return (
    <AnimatedPressable
      style={[
        styles.threadItem,
        isActive && styles.activeThreadItem,
        isActive && { backgroundColor: colors.card, borderColor: colors.glassBorder },
        { transform: [{ scale }], opacity: pressOpacity },
      ]}
      onPress={() => onSelect(thread.id)}
      onPressIn={handlePressIn}
      onPressOut={handlePressOut}
      onLongPress={() => onOpenOptions(thread)}
      delayLongPress={450}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected: isActive }}
      accessibilityHint="Double tap to open this chat thread, long press for thread options"
    >
      <View style={styles.threadTextCol}>
        <View style={styles.threadTitleRow}>
          <Text
            style={[
              styles.threadTitle,
              { color: colors.textMuted },
              thread.is_pinned && styles.pinnedThreadTitle,
              thread.is_pinned && { color: colors.text },
              isActive && styles.activeThreadTitle,
              isActive && { color: colors.text }
            ]}
            numberOfLines={1}
          >
            {thread.is_pinned ? '📌 ' : ''}{thread.title}
          </Text>
          {streaming && (
            <Animated.View
              testID="thread-streaming-indicator"
              accessible={true}
              accessibilityLabel="Streaming in progress"
              style={[
                styles.pulsingDot,
                { backgroundColor: accentHex, opacity: pulse },
              ]}
            />
          )}
        </View>
        {timeAgo ? (
          <Text style={[styles.threadTimestamp, { color: colors.textDark }]} numberOfLines={1}>
            {timeAgo}
          </Text>
        ) : null}
      </View>
    </AnimatedPressable>
  );
}

export default React.memo(ThreadRow);
