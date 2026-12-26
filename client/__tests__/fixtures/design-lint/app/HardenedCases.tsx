import type React from 'react';
import { Animated, Text } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';

const MaskedView = (_props: { maskElement?: React.ReactNode; children?: React.ReactNode }) => null;
const Surface = (_props: { elevation?: number; children?: React.ReactNode }) => null;

// Regex with apostrophe must not swallow subsequent JSX/strings into a quoted string.
const apostropheRegex = /don't/i;

export function HardenedCases() {
  const anim = new Animated.Value(0);
  Animated.timing(anim, { toValue: 1, duration: 200 } as unknown as Animated.TimingAnimationConfig).start();

  return (
    <Surface elevation={5}>
      <Text>Don't elevate your workflow — seamless – 🚀 Launch</Text>
      <Text>{apostropheRegex.source}</Text>
      <MaskedView maskElement={<Text>Title</Text>}>
        <Text>Safe non-gradient masked content</Text>
      </MaskedView>
      <LinearGradient colors={['#6D3AE8', '#B69BF7']} />
    </Surface>
  );
}

export const splitNeonStyles = {
  radiusOnly: {
    textShadowRadius: 12,
  },
  colorOnly: {
    textShadowColor: '#00FF88',
  },
};
