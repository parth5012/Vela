import { StyleSheet } from 'react-native';

// Design-lint fixture: raw shadowColor literals and off-scale elevation warn;
// elevation scale {0, 2, 4, 8}, dynamic shadow tokens, and comments stay clean.
// Ignored comment: shadowColor: '#1D1B20', elevation: 5
const tokenShadowColor = 'dynamic-token';
const tokenElevation = 2;

export const elevationStyles = StyleSheet.create({
  rawHexShadow: {
    shadowColor: '#1D1B20',
    elevation: 1,
  },
  rawRgbShadow: {
    shadowColor: 'rgba(20, 15, 30, 0.45)',
    elevation: 3,
  },
  offScaleHigh: {
    shadowColor: tokenShadowColor,
    elevation: 6,
  },
  validScaleZero: {
    shadowColor: tokenShadowColor,
    elevation: 0,
  },
  validScaleTwo: {
    elevation: 2,
  },
  validScaleFour: {
    elevation: 4,
  },
  validScaleEight: {
    elevation: 8,
  },
  validDynamic: {
    elevation: tokenElevation,
  },
});
