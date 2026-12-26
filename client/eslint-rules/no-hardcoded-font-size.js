'use strict';

const ALLOWED_FILES = /(?:^|\/)(?:utils\/theme\.ts|components\/ui\/settingsKitStyles\.ts)$/;

module.exports = {
  meta: {
    type: 'suggestion',
    docs: {
      description: 'disallow numeric literal fontSize values in StyleSheet and style objects',
    },
    schema: [],
    messages: {
      noHardcodedFontSize:
        'Avoid hardcoded fontSize ({{size}}); use responsive sizes from useAurora().sizes or FONT_SIZES tokens instead.',
    },
  },
  create(context) {
    const filename = (context.filename || context.getFilename() || '').replace(/\\/g, '/');
    if (ALLOWED_FILES.test(filename)) return {};

    return {
      Property(node) {
        if (node.computed || !node.key) return;
        const keyName =
          node.key.type === 'Identifier'
            ? node.key.name
            : node.key.type === 'Literal'
              ? node.key.value
              : null;
        if (keyName !== 'fontSize') return;

        if (node.value && node.value.type === 'Literal' && typeof node.value.value === 'number') {
          context.report({
            node,
            messageId: 'noHardcodedFontSize',
            data: { size: String(node.value.value) },
          });
        }
      },
    };
  },
};
