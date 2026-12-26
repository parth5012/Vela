'use strict';

function isAnimatedLoopCallee(callee) {
  if (!callee || callee.type !== 'MemberExpression' || callee.computed) return false;
  if (!callee.property || callee.property.type !== 'Identifier' || callee.property.name !== 'loop') {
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
    type: 'problem',
    docs: {
      description: 'require useReducedMotion in files that invoke Animated.loop',
    },
    schema: [],
    messages: {
      requireReducedMotionLoop:
        'Animated.loop(...) requires checking useReducedMotion so looping animations are suppressed when reduced motion is enabled.',
    },
  },
  create(context) {
    let hasReducedMotion = false;
    const loopNodes = [];

    return {
      Identifier(node) {
        if (node.name === 'useReducedMotion') {
          hasReducedMotion = true;
        }
      },
      CallExpression(node) {
        if (isAnimatedLoopCallee(node.callee)) {
          loopNodes.push(node);
        }
      },
      'Program:exit'() {
        if (hasReducedMotion) return;
        for (const node of loopNodes) {
          context.report({ node, messageId: 'requireReducedMotionLoop' });
        }
      },
    };
  },
};
