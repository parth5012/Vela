import { Text } from 'react-native';

// Design-lint fixture: emoji in short labels, spaced en-dash prose, and fabricated
// precision on tok/s, fps, ms warn; typographic glyphs, long strings, ranges,
// 1-decimal rates, non-rate metrics, and comments stay clean.
// Ignored comment: '🚀 Launch' 'Vela – fast' `${rate.toFixed(2)} tok/s`
export function CopyExtended({
  rate = 12.34,
  fps = 59.95,
  latency = 42.12,
  confidence = 0.95,
}: {
  rate?: number;
  fps?: number;
  latency?: number;
  confidence?: number;
}) {
  return (
    <>
      <Text>{'🚀 Launch'}</Text>
      <Text>{'⚠️ Low battery'}</Text>
      <Text>{'✓ Done'}</Text>
      <Text>{'✕ Close'}</Text>
      <Text>{'◀ Back'}</Text>
      <Text>{'▶ Next'}</Text>
      <Text>{'⟳ Retry'}</Text>
      <Text>{'‹ Prev'}</Text>
      <Text>{'› Next'}</Text>
      <Text>{'· Dot'}</Text>
      <Text>{'• Bullet'}</Text>
      <Text>
        {'🚀 This explanatory description intentionally exceeds sixty characters so it is not a short UI label'}
      </Text>
      <Text>{'Vela – fast replies'}</Text>
      <Text>{'Takes 1–3 minutes'}</Text>
      <Text>{`${rate.toFixed(2)} tok/s`}</Text>
      <Text>{`${fps.toFixed(3)} fps`}</Text>
      <Text>{`${latency.toFixed(2)} ms`}</Text>
      <Text>{`${rate.toFixed(1)} tok/s`}</Text>
      <Text>{`${confidence.toFixed(2)} confidence`}</Text>
    </>
  );
}
