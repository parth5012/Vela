// Design-lint fixture: comments documenting banned values must never fire the
// lint. The old theme used background: '#000000', shadowColor: '#000',
// color: '#000', borderColor: '#000000', useNativeDriver: false, duration: 900,
// elevation: 5, '🚀 Launch', 'Vela – fast', `${x.toFixed(2)} tok/s`, and
// transition: 'all' — all of that lives in comments here and must be ignored.
export const ok = {
  backgroundColor: '#050505',
  shadowColor: '#15121c',
  elevation: 2,
};
