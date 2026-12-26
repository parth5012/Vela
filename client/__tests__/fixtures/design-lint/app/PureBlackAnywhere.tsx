import { StyleSheet, View } from 'react-native';

// Design-lint fixture: pure black in color/borderColor/tintColor/textShadowColor
// is an error; rgba(0,0,0,...) scrims, non-black colors, and comments stay clean.
// Ignored comment: color: '#000', borderColor: '#000000', tintColor: '#000', textShadowColor: '#000000'
export function PureBlackAnywhere() {
  return <View style={styles.text} />;
}

const styles = StyleSheet.create({
  text: {
    color: '#000',
    borderColor: '#000000',
    tintColor: '#000',
    textShadowColor: '#000000',
  },
  scrim: {
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
    borderColor: 'rgba(0,0,0,0.3)',
    color: '#1D1B20',
  },
});
