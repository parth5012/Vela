import { RuleTester, type Linter } from 'eslint';
import * as tsParser from '@typescript-eslint/parser';
import rule from '../../eslint-rules/floating-needs-safe-area';

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser as unknown as Linter.Parser,
    ecmaVersion: 2022,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const ruleModule = rule as unknown as Parameters<RuleTester['run']>[1];

tester.run('floating-needs-safe-area', ruleModule, {
  valid: [
    {
      code: `
        import { useSafeAreaInsets } from 'react-native-safe-area-context';
        function Floating() {
          const insets = useSafeAreaInsets();
          return <View style={{ position: 'absolute', bottom: insets.bottom }} />;
        }
      `,
      filename: 'components/overlay/FloatingBubble.tsx',
    },
    {
      code: `
        function Modal() {
          return <SafeAreaView><View style={{ position: 'absolute', top: 0 }} /></SafeAreaView>;
        }
      `,
      filename: 'app/gallery.tsx',
    },
    {
      code: `
        function Visualizer() {
          return (
            <View style={styles.orb}>
              <Animated.View style={styles.innerPulse} />
            </View>
          );
        }
        const styles = StyleSheet.create({
          orb: { position: 'relative', width: 140, height: 140 },
          innerPulse: { position: 'absolute', width: 120, height: 120 },
        });
      `,
      filename: 'app/omni.tsx',
    },
    {
      code: `
        function ConfirmModal({ onCancel }: { onCancel: () => void }) {
          return (
            <Modal visible transparent>
              <View><Pressable style={StyleSheet.absoluteFill} onPress={onCancel} /></View>
            </Modal>
          );
        }
      `,
      filename: 'app/settings/performance.tsx',
    },
    {
      code: `export const webviewStyle = { position: 'absolute', top: 0 };`,
      filename: 'utils/persistentWebviewStyle.ts',
    },
    {
      code: `const styles = StyleSheet.create({ box: { position: 'absolute' } });`,
      filename: 'components/__tests__/Floating.test.tsx',
    },
  ],
  invalid: [
    {
      code: `
        function Badge() {
          return <View style={{ position: 'absolute', top: 8 }} />;
        }
      `,
      filename: 'components/ui/Badge.tsx',
      errors: [{ messageId: 'floatingNeedsSafeArea' }],
    },
    {
      code: `
        const styles = StyleSheet.create({ overlay: { position: 'absolute', left: 0 } });
      `,
      filename: 'app/omni.tsx',
      errors: [{ messageId: 'floatingNeedsSafeArea' }],
    },
    {
      code: `
        function SafeScreen() { return <SafeAreaView><Text>Ok</Text></SafeAreaView>; }
        function UnrelatedOverlay() { return <View style={{ position: 'absolute', top: 0 }} />; }
      `,
      filename: 'app/gallery.tsx',
      errors: [{ messageId: 'floatingNeedsSafeArea' }],
    },
    {
      code: `
        function FullOverlay() { return <View style={StyleSheet.absoluteFill} />; }
      `,
      filename: 'components/overlay/FloatingOverlayRoot.tsx',
      errors: [{ messageId: 'floatingNeedsSafeArea' }],
    },
  ],
});
