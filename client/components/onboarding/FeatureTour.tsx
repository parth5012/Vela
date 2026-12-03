import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  NativeScrollEvent,
  NativeSyntheticEvent,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import Svg, { Circle, Path, Rect } from 'react-native-svg';
import { useReducedMotion } from '../../hooks/useReducedMotion';
import { DEFAULT_ELEVATION } from '../../utils/elevation';
import { FONT_SIZES } from '../../utils/theme';

export interface TourCardSpec {
  id: string;
  title: string;
  description: string;
  highlight: string;
}

export const TOUR_CARDS: TourCardSpec[] = [
  {
    id: 'chat',
    title: 'Streaming AI Chat',
    description:
      'Live markdown, math formulas, Mermaid diagrams, and code blocks synced across your devices.',
    highlight: 'Supports self-hosted servers, direct cloud keys, and offline queues.',
  },
  {
    id: 'local-ai',
    title: 'On-Device Local AI',
    description:
      'Run GGUF and Needle models directly on your phone with RAM-aware context and token presets.',
    highlight: 'Keep conversations private with zero network dependency.',
  },
  {
    id: 'device-agent',
    title: 'Device Agent and Overlay',
    description:
      'Automate screen actions with clear Auto, Confirm, and Deny safety tiers plus a floating bubble.',
    highlight: 'Approve sensitive actions before they execute.',
  },
  {
    id: 'tasks',
    title: 'Tasks and Daily Briefings',
    description:
      'Schedule recurring cron automations, morning briefings, and daily check-in reminders.',
    highlight: 'Manage schedules and notification quiet hours from Settings.',
  },
];

export interface FeatureTourProps {
  onCompleteTour: () => void;
  onBack?: () => void;
}

function TourCardIcon({ id }: { id: string }) {
  switch (id) {
    case 'chat':
      return (
        <Svg width={28} height={28} viewBox="0 0 24 24" fill="none" stroke="#801D78" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
          <Path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
          <Path d="M8 10h8M8 14h5" />
        </Svg>
      );
    case 'local-ai':
      return (
        <Svg width={28} height={28} viewBox="0 0 24 24" fill="none" stroke="#801D78" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
          <Rect x="5" y="2" width="14" height="20" rx="2" ry="2" />
          <Path d="M12 18h.01" />
          <Path d="M9 7h6M9 11h4" />
        </Svg>
      );
    case 'device-agent':
      return (
        <Svg width={28} height={28} viewBox="0 0 24 24" fill="none" stroke="#801D78" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
          <Circle cx="12" cy="12" r="9" />
          <Path d="M12 8v4l3 3" />
        </Svg>
      );
    default:
      return (
        <Svg width={28} height={28} viewBox="0 0 24 24" fill="none" stroke="#801D78" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
          <Rect x="3" y="4" width="18" height="18" rx="2" />
          <Path d="M16 2v4M8 2v4M3 10h18" />
        </Svg>
      );
  }
}

/**
 * Horizontal swipeable Feature Tour with individual card skipping and a tour-wide skip.
 */
export function FeatureTour({ onCompleteTour, onBack }: FeatureTourProps) {
  const reducedMotion = useReducedMotion();
  const scrollRef = useRef<ScrollView>(null);
  const [pageWidth, setPageWidth] = useState(312);
  const [skippedIds, setSkippedIds] = useState<Record<string, boolean>>({});
  const [activeIndex, setActiveIndex] = useState(0);

  const visibleCards = useMemo(
    () => TOUR_CARDS.filter((card) => !skippedIds[card.id]),
    [skippedIds]
  );

  const safeIndex = Math.min(activeIndex, Math.max(0, visibleCards.length - 1));
  const safeIndexRef = useRef(safeIndex);
  const activeCard = visibleCards[safeIndex];
  const isLastCard = safeIndex >= visibleCards.length - 1;
  const programmaticTargetRef = useRef<number | null>(null);

  useEffect(() => {
    safeIndexRef.current = safeIndex;
  });

  useEffect(() => {
    scrollRef.current?.scrollTo({
      x: safeIndexRef.current * pageWidth,
      y: 0,
      animated: false,
    });
  }, [pageWidth]);

  const scrollToIndex = (index: number) => {
    const clamped = Math.max(0, Math.min(visibleCards.length - 1, index));
    programmaticTargetRef.current = reducedMotion ? null : clamped;
    setActiveIndex(clamped);
    scrollRef.current?.scrollTo({
      x: clamped * pageWidth,
      y: 0,
      animated: !reducedMotion,
    });
  };

  const syncIndexFromOffset = (offsetX: number, clearProgrammatic = false) => {
    if (pageWidth <= 0) return;
    const clamped = Math.max(0, Math.min(visibleCards.length - 1, Math.round(offsetX / pageWidth)));
    if (clearProgrammatic) {
      programmaticTargetRef.current = null;
    } else if (
      programmaticTargetRef.current !== null &&
      Math.abs(offsetX - programmaticTargetRef.current * pageWidth) > 2
    ) {
      return;
    } else {
      programmaticTargetRef.current = null;
    }
    setActiveIndex((prev) => (prev === clamped ? prev : clamped));
  };

  const handleSkipCard = (cardId: string) => {
    const remaining = visibleCards.filter((card) => card.id !== cardId);
    if (remaining.length === 0 || safeIndex >= remaining.length) {
      onCompleteTour();
      return;
    }
    setSkippedIds((prev) => ({ ...prev, [cardId]: true }));
    scrollRef.current?.scrollTo({
      x: safeIndex * pageWidth,
      y: 0,
      animated: !reducedMotion,
    });
  };

  const handleNext = () => {
    if (isLastCard) {
      onCompleteTour();
      return;
    }
    scrollToIndex(safeIndex + 1);
  };

  if (!activeCard) {
    return null;
  }

  return (
    <View style={styles.container}>
      <View style={styles.topBar}>
        {onBack ? (
          <Pressable
            onPress={onBack}
            accessibilityRole="button"
            accessibilityLabel="Back to local model step"
            style={styles.topActionBtn}
          >
            <Text style={styles.backText}>‹ Back</Text>
          </Pressable>
        ) : (
          <View />
        )}
        <Pressable
          onPress={onCompleteTour}
          accessibilityRole="button"
          accessibilityLabel="Skip feature tour"
          style={styles.topActionBtn}
        >
          <Text style={styles.skipTourText}>Skip tour</Text>
        </Pressable>
      </View>

      <View
        style={styles.carouselViewport}
        onLayout={(e) => {
          const measured = Math.floor(e.nativeEvent.layout.width);
          if (measured > 0 && measured !== pageWidth) {
            setPageWidth(measured);
          }
        }}
      >
        <ScrollView
          ref={scrollRef}
          horizontal
          pagingEnabled
          bounces={false}
          decelerationRate="fast"
          scrollEventThrottle={16}
          showsHorizontalScrollIndicator={false}
          onScroll={(e) => syncIndexFromOffset(e.nativeEvent.contentOffset.x)}
          onScrollEndDrag={(e) => syncIndexFromOffset(e.nativeEvent.contentOffset.x, true)}
          onMomentumScrollEnd={(e) => syncIndexFromOffset(e.nativeEvent.contentOffset.x, true)}
          contentContainerStyle={styles.scrollContent}
        >
          {visibleCards.map((card, index) => {
            const isCurrent = index === safeIndex;
            return (
              <View
                key={card.id}
                style={[styles.cardSlide, { width: pageWidth }]}
                accessibilityElementsHidden={!isCurrent}
                importantForAccessibility={isCurrent ? 'yes' : 'no-hide-descendants'}
              >
                <View style={styles.iconCircle}>
                  <TourCardIcon id={card.id} />
                </View>
                <Text style={styles.cardTitle}>{card.title}</Text>
                <Text style={styles.cardDescription}>{card.description}</Text>
                <View style={styles.highlightBox}>
                  <Text style={styles.highlightText}>{card.highlight}</Text>
                </View>
              </View>
            );
          })}
        </ScrollView>
      </View>

      <View style={styles.cardMetaRow}>
        <View style={styles.miniDots}>
          {visibleCards.map((card, idx) => (
            <View
              key={card.id}
              style={[styles.miniDot, idx === safeIndex && styles.miniDotActive]}
            />
          ))}
        </View>
        <Text style={styles.cardCount}>{`Card ${safeIndex + 1} of ${visibleCards.length}`}</Text>
      </View>

      <View style={styles.actionsRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Skip ${activeCard.title}`}
          onPress={() => handleSkipCard(activeCard.id)}
          style={({ pressed }) => [styles.skipBtn, pressed && styles.skipBtnPressed]}
        >
          <Text style={styles.skipBtnText}>Skip</Text>
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={isLastCard ? 'Got it' : 'Next feature card'}
          onPress={handleNext}
          style={({ pressed }) => [styles.nextBtn, pressed && styles.nextBtnPressed]}
        >
          <Text style={styles.nextBtnText}>{isLastCard ? 'Got it' : 'Next'}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    padding: 20,
    borderWidth: 1,
    borderColor: '#E8E0F2',
    ...DEFAULT_ELEVATION.e1,
    gap: 16,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  topActionBtn: {
    paddingVertical: 6,
    paddingHorizontal: 4,
    minHeight: 36,
    justifyContent: 'center',
  },
  backText: {
    color: '#801D78',
    fontSize: FONT_SIZES.medium.text,
    fontWeight: '600',
  },
  skipTourText: {
    color: '#5B1155',
    fontSize: FONT_SIZES.medium.sub,
    fontWeight: '700',
  },
  carouselViewport: {
    width: '100%',
    overflow: 'hidden',
  },
  scrollContent: {
    alignItems: 'stretch',
  },
  cardSlide: {
    paddingVertical: 8,
    paddingHorizontal: 4,
    alignItems: 'center',
  },
  iconCircle: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: '#F7F0FA',
    borderWidth: 1,
    borderColor: '#E8E0F2',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  cardTitle: {
    fontSize: 20,
    fontWeight: '700',
    color: '#1D1B20',
    textAlign: 'center',
    marginBottom: 8,
  },
  cardDescription: {
    fontSize: FONT_SIZES.medium.text,
    color: '#4B4654',
    textAlign: 'center',
    lineHeight: FONT_SIZES.medium.lineHeight,
    marginBottom: 12,
  },
  highlightBox: {
    backgroundColor: '#F3F0F7',
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: '#E8E0F2',
    width: '100%',
  },
  highlightText: {
    fontSize: FONT_SIZES.medium.sub,
    color: '#4B4654',
    textAlign: 'center',
    fontWeight: '600',
    lineHeight: FONT_SIZES.medium.subLineHeight,
  },
  cardMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
  },
  miniDots: {
    flexDirection: 'row',
    gap: 6,
    alignItems: 'center',
  },
  miniDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: '#D8CEE3',
  },
  miniDotActive: {
    backgroundColor: '#801D78',
  },
  cardCount: {
    fontSize: FONT_SIZES.small.sub,
    color: '#4B4654',
    fontWeight: '600',
  },
  actionsRow: {
    flexDirection: 'row',
    gap: 12,
    alignItems: 'center',
  },
  skipBtn: {
    flex: 1,
    minHeight: 48,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: '#E8E0F2',
    backgroundColor: '#F3F0F7',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
  },
  skipBtnPressed: {
    backgroundColor: '#E8E0F2',
  },
  skipBtnText: {
    color: '#4B4654',
    fontSize: 15,
    fontWeight: '600',
  },
  nextBtn: {
    flex: 2,
    minHeight: 48,
    borderRadius: 22,
    backgroundColor: '#801D78',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    ...DEFAULT_ELEVATION.e1,
  },
  nextBtnPressed: {
    backgroundColor: '#582bb8',
  },
  nextBtnText: {
    color: '#ffffff',
    fontSize: 15,
    fontWeight: '700',
  },
});
