'use strict';

const ALLOWED_FILE = /(?:^|\/)utils\/motion\.ts$/;

function unwrapExpr(expr) {
  let cur = expr;
  while (
    cur &&
    (cur.type === 'TSAsExpression' ||
      cur.type === 'TSSatisfiesExpression' ||
      cur.type === 'TSTypeAssertion' ||
      cur.type === 'ParenthesizedExpression')
  ) {
    cur = cur.expression;
  }
  return cur;
}

function isAnimatedTimingCallee(callee) {
  if (!callee || callee.type !== 'MemberExpression' || callee.computed) return false;
  if (!callee.property || callee.property.type !== 'Identifier' || callee.property.name !== 'timing') {
    return false;
  }
  const obj = callee.object;
  if (!obj) return false;
  if (obj.type === 'Identifier' && obj.name === 'Animated') return true;
  if (obj.type === 'MemberExpression' && !obj.computed && obj.property && obj.property.name === 'Animated') {
    return true;
  }
  return false;
}

module.exports = {
  meta: {
    type: 'suggestion',
    docs: {
      description: 'disallow hardcoded numeric duration literals in Animated.timing() outside utils/motion.ts',
    },
    schema: [],
    messages: {
      noUnbudgetedDuration:
        'Replace hardcoded Animated.timing duration ({{duration}}ms) with a DURATIONS.* motion token from utils/motion.ts.',
    },
  },
  create(context) {
    const filename = (context.filename || context.getFilename() || '').replace(/\\/g, '/');
    if (ALLOWED_FILE.test(filename)) return {};

    return {
      CallExpression(node) {
        if (!isAnimatedTimingCallee(node.callee)) return;
        if (!node.arguments || node.arguments.length < 2) return;
        const config = unwrapExpr(node.arguments[1]);
        if (!config || config.type !== 'ObjectExpression') return;

        for (const prop of config.properties) {
          if (prop.type !== 'Property' || prop.computed || !prop.key) continue;
          const keyName =
            prop.key.type === 'Identifier'
              ? prop.key.name
              : prop.key.type === 'Literal'
                ? prop.key.value
                : null;
          if (keyName !== 'duration') continue;

          if (prop.value && prop.value.type === 'Literal' && typeof prop.value.value === 'number') {
            context.report({
              node: prop,
              messageId: 'noUnbudgetedDuration',
              data: { duration: String(prop.value.value) },
            });
          }
        }
      },
    };
  },
};
