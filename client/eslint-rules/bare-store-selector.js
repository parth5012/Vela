'use strict';

const STORE_HOOK_PATTERN = /^use[A-Z]\w*Store$/;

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

function isUseShallowWrapped(argNode, secondArg) {
  if (argNode && argNode.type === 'CallExpression') {
    const callee = unwrapExpression(argNode.callee);
    if (callee && callee.type === 'Identifier' && (callee.name === 'useShallow' || callee.name === 'shallow')) {
      return true;
    }
  }
  const arg2 = unwrapExpression(secondArg);
  if (arg2 && arg2.type === 'Identifier' && (arg2.name === 'shallow' || arg2.name === 'useShallow')) {
    return true;
  }
  return false;
}

function getSingleReturnedExpr(fnNode) {
  if (fnNode.type === 'ArrowFunctionExpression' && fnNode.body.type !== 'BlockStatement') {
    return unwrapExpression(fnNode.body);
  }
  if (fnNode.body && fnNode.body.type === 'BlockStatement' && fnNode.body.body.length === 1) {
    const stmt = fnNode.body.body[0];
    if (stmt.type === 'ReturnStatement' && stmt.argument) {
      return unwrapExpression(stmt.argument);
    }
  }
  return null;
}

function isIdentityOrObjectLiteralSelector(argNode) {
  const fn = unwrapExpression(argNode);
  if (!fn || (fn.type !== 'ArrowFunctionExpression' && fn.type !== 'FunctionExpression')) {
    return false;
  }
  const returned = getSingleReturnedExpr(fn);
  if (!returned) return false;
  if (returned.type === 'ObjectExpression') {
    return true;
  }
  if (returned.type === 'Identifier' && fn.params && fn.params.length >= 1) {
    const firstParam = fn.params[0];
    if (firstParam.type === 'Identifier' && firstParam.name === returned.name) {
      return true;
    }
  }
  return false;
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'disallow calling Zustand store hooks without a selector, with an identity selector, or with an un-shallowed object-literal selector',
    },
    schema: [],
    messages: {
      bareStoreSelector:
        'Call {{name}} with a targeted selector (e.g. {{name}}((s) => s.field)) or wrap object selectors in useShallow() instead of subscribing to the entire store.',
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        const callee = unwrapExpression(node.callee);
        if (!callee || callee.type !== 'Identifier' || !STORE_HOOK_PATTERN.test(callee.name)) {
          return;
        }
        if (node.arguments.length === 0) {
          context.report({
            node,
            messageId: 'bareStoreSelector',
            data: { name: callee.name },
          });
          return;
        }
        const arg0 = unwrapExpression(node.arguments[0]);
        if (isUseShallowWrapped(arg0, node.arguments[1])) return;
        if (isIdentityOrObjectLiteralSelector(arg0)) {
          context.report({
            node,
            messageId: 'bareStoreSelector',
            data: { name: callee.name },
          });
        }
      },
    };
  },
};
