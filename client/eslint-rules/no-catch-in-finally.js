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
  if (!member.computed && member.property.type === 'Identifier') {
    return member.property.name;
  }
  if (member.computed && member.property.type === 'Literal' && typeof member.property.value === 'string') {
    return member.property.value;
  }
  return null;
}

function isInsideFinallyBlock(node, sourceCode) {
  const ancestors = sourceCode.getAncestors ? sourceCode.getAncestors(node) : [];
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const anc = ancestors[i];
    const child = i + 1 < ancestors.length ? ancestors[i + 1] : node;
    if (
      anc.type === 'FunctionDeclaration' ||
      anc.type === 'FunctionExpression' ||
      anc.type === 'ArrowFunctionExpression'
    ) {
      return false;
    }
    if (anc.type === 'TryStatement' && anc.finalizer && anc.finalizer === child) {
      return true;
    }
  }
  return false;
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'disallow chaining .catch() inside finally blocks; use explicit try { await ... } catch {}',
    },
    schema: [],
    messages: {
      noCatchInFinally:
        'Do not use .catch() inside a finally block; use explicit `try { await ... } catch {}` instead.',
    },
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode();

    return {
      CallExpression(node) {
        const callee = unwrapExpression(node.callee);
        if (!callee || callee.type !== 'MemberExpression') return;
        if (getPropertyName(callee) !== 'catch') return;
        if (isInsideFinallyBlock(node, sourceCode)) {
          context.report({ node, messageId: 'noCatchInFinally' });
        }
      },
    };
  },
};
