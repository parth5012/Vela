'use strict';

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

function isMemoCall(node) {
  if (!node || node.type !== 'CallExpression') return false;
  const callee = node.callee;
  if (callee.type === 'Identifier' && callee.name === 'memo') return true;
  if (
    callee.type === 'MemberExpression' &&
    !callee.computed &&
    callee.object &&
    callee.object.type === 'Identifier' &&
    callee.object.name === 'React' &&
    callee.property &&
    callee.property.type === 'Identifier' &&
    callee.property.name === 'memo'
  ) {
    return true;
  }
  return false;
}

function isForwardRefCall(node) {
  if (!node || node.type !== 'CallExpression') return false;
  const callee = node.callee;
  if (callee.type === 'Identifier' && callee.name === 'forwardRef') return true;
  if (
    callee.type === 'MemberExpression' &&
    !callee.computed &&
    callee.object &&
    callee.object.type === 'Identifier' &&
    callee.object.name === 'React' &&
    callee.property &&
    callee.property.type === 'Identifier' &&
    callee.property.name === 'forwardRef'
  ) {
    return true;
  }
  return false;
}

function getTargetFunctionOrName(arg) {
  const unwrapped = unwrapExpr(arg);
  if (!unwrapped) return { fnNode: null, name: null };
  if (unwrapped.type === 'ArrowFunctionExpression' || unwrapped.type === 'FunctionExpression') {
    return { fnNode: unwrapped, name: null };
  }
  if (unwrapped.type === 'Identifier') {
    return { fnNode: null, name: unwrapped.name };
  }
  if (isForwardRefCall(unwrapped) && unwrapped.arguments[0]) {
    return getTargetFunctionOrName(unwrapped.arguments[0]);
  }
  return { fnNode: null, name: null };
}

function getComponentNameForFunction(fnNode) {
  if (fnNode.type === 'FunctionDeclaration' && fnNode.id) {
    return fnNode.id.name;
  }
  if (
    (fnNode.type === 'FunctionExpression' || fnNode.type === 'ArrowFunctionExpression') &&
    fnNode.parent &&
    fnNode.parent.type === 'VariableDeclarator' &&
    fnNode.parent.id &&
    fnNode.parent.id.type === 'Identifier'
  ) {
    return fnNode.parent.id.name;
  }
  return null;
}

module.exports = {
  meta: {
    type: 'suggestion',
    docs: {
      description: 'disallow inline object literal style={{...}} inside React.memo / memo components',
    },
    schema: [],
    messages: {
      noInlineStyleInMemo:
        'Avoid inline style objects inside memoized components; extract to StyleSheet.create or useMemo so object identity stays stable.',
    },
  },
  create(context) {
    const memoFnNodes = new Set();
    const memoComponentNames = new Set();
    const inlineStyleAttrs = [];

    function isInsideMemoComponent(node) {
      let cur = node;
      while (cur.parent) {
        const parent = cur.parent;
        if (
          parent.type === 'ArrowFunctionExpression' ||
          parent.type === 'FunctionExpression' ||
          parent.type === 'FunctionDeclaration'
        ) {
          if (memoFnNodes.has(parent)) return true;
          const compName = getComponentNameForFunction(parent);
          if (compName && memoComponentNames.has(compName)) return true;
        }
        cur = parent;
      }
      return false;
    }

    return {
      CallExpression(node) {
        if (!isMemoCall(node) || !node.arguments || node.arguments.length === 0) return;
        const { fnNode, name } = getTargetFunctionOrName(node.arguments[0]);
        if (fnNode) memoFnNodes.add(fnNode);
        if (name) memoComponentNames.add(name);
      },
      JSXAttribute(node) {
        if (!node.name || node.name.type !== 'JSXIdentifier' || node.name.name !== 'style') {
          return;
        }
        if (!node.value || node.value.type !== 'JSXExpressionContainer') return;
        const expr = unwrapExpr(node.value.expression);
        if (expr && expr.type === 'ObjectExpression') {
          inlineStyleAttrs.push(node);
        }
      },
      'Program:exit'() {
        for (const attr of inlineStyleAttrs) {
          if (isInsideMemoComponent(attr)) {
            context.report({ node: attr, messageId: 'noInlineStyleInMemo' });
          }
        }
      },
    };
  },
};
