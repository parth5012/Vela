'use strict';

function unwrapExpression(node) {
  let cur = node;
  while (cur) {
    if (cur.type === 'ChainExpression' || cur.type === 'ParenthesizedExpression') {
      cur = cur.expression;
    } else if (
      cur.type === 'TSAsExpression' ||
      cur.type === 'TSTypeAssertion' ||
      cur.type === 'TSNonNullExpression' ||
      cur.type === 'TSSatisfiesExpression'
    ) {
      cur = cur.expression;
    } else {
      break;
    }
  }
  return cur;
}

function getPropertyName(member) {
  if (!member || member.type !== 'MemberExpression') return null;
  if (!member.computed && member.property && member.property.type === 'Identifier') {
    return member.property.name;
  }
  if (member.computed && member.property && member.property.type === 'Literal' && typeof member.property.value === 'string') {
    return member.property.value;
  }
  return null;
}

function isStreamControllerStartStream(rawCallee) {
  const callee = unwrapExpression(rawCallee);
  if (!callee || callee.type !== 'MemberExpression') return false;
  if (getPropertyName(callee) !== 'startStream') {
    return false;
  }
  const obj = unwrapExpression(callee.object);
  if (!obj) return false;
  if (obj.type === 'Identifier' && obj.name === 'streamController') return true;
  if (obj.type === 'MemberExpression' && getPropertyName(obj) === 'streamController') {
    return true;
  }
  return false;
}

function isMissingOrNullish(rawArg) {
  const arg = unwrapExpression(rawArg);
  if (!arg) return true;
  if (arg.type === 'Identifier' && arg.name === 'undefined') return true;
  if (arg.type === 'Literal' && arg.value === null) return true;
  return false;
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'require the 3rd options argument on streamController.startStream calls for turn capture / metrics instrumentation',
    },
    schema: [],
    messages: {
      engineMetricsRequired:
        'streamController.startStream(...) must include the 3rd options argument for turn capture and metrics instrumentation.',
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        if (!isStreamControllerStartStream(node.callee)) return;
        if (!node.arguments || node.arguments.length < 3 || isMissingOrNullish(node.arguments[2])) {
          context.report({ node, messageId: 'engineMetricsRequired' });
        }
      },
    };
  },
};
