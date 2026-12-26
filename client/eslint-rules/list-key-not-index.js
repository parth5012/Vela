'use strict';

const ARRAY_ITERATORS = new Set(['map', 'flatMap']);

function extractParamIdentifiers(pattern, out) {
  if (!pattern) return;
  switch (pattern.type) {
    case 'Identifier':
      out.add(pattern.name);
      break;
    case 'AssignmentPattern':
      extractParamIdentifiers(pattern.left, out);
      break;
    case 'RestElement':
      extractParamIdentifiers(pattern.argument, out);
      break;
    case 'ArrayPattern':
      for (const el of pattern.elements) {
        if (el) extractParamIdentifiers(el, out);
      }
      break;
    case 'ObjectPattern':
      for (const prop of pattern.properties) {
        if (prop.type === 'Property') extractParamIdentifiers(prop.value, out);
        else if (prop.type === 'RestElement') extractParamIdentifiers(prop.argument, out);
      }
      break;
    default:
      break;
  }
}

function getSecondParamName(fnNode) {
  if (!fnNode.params || fnNode.params.length < 2) return null;
  const second = fnNode.params[1];
  if (second.type === 'Identifier') return second.name;
  if (second.type === 'AssignmentPattern' && second.left && second.left.type === 'Identifier') {
    return second.left.name;
  }
  return null;
}

function isMapCallback(fnNode) {
  const parent = fnNode.parent;
  if (!parent || parent.type !== 'CallExpression') return false;
  if (!parent.arguments || parent.arguments[0] !== fnNode) return false;
  const callee = parent.callee;
  return (
    callee &&
    callee.type === 'MemberExpression' &&
    !callee.computed &&
    callee.property &&
    callee.property.type === 'Identifier' &&
    ARRAY_ITERATORS.has(callee.property.name)
  );
}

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

function isActiveIndexParam(name, scopeStack) {
  for (let i = scopeStack.length - 1; i >= 0; i--) {
    const scope = scopeStack[i];
    if (scope.indexParamName === name) return true;
    if (scope.paramNames.has(name)) return false;
  }
  return false;
}

function findActiveIndexName(expr, scopeStack) {
  const node = unwrapExpr(expr);
  if (!node) return null;
  switch (node.type) {
    case 'Identifier':
      return isActiveIndexParam(node.name, scopeStack) ? node.name : null;
    case 'BinaryExpression':
      return (
        findActiveIndexName(node.left, scopeStack) ||
        findActiveIndexName(node.right, scopeStack)
      );
    case 'TemplateLiteral': {
      let matched = null;
      for (const sub of node.expressions) {
        const inner = unwrapExpr(sub);
        if (!inner || inner.type !== 'Identifier') return null;
        if (isActiveIndexParam(inner.name, scopeStack)) matched = inner.name;
      }
      return matched;
    }
    case 'CallExpression': {
      const callee = unwrapExpr(node.callee);
      if (
        callee &&
        callee.type === 'Identifier' &&
        callee.name === 'String' &&
        node.arguments &&
        node.arguments[0]
      ) {
        return findActiveIndexName(node.arguments[0], scopeStack);
      }
      return null;
    }
    case 'ConditionalExpression':
      return (
        findActiveIndexName(node.consequent, scopeStack) ||
        findActiveIndexName(node.alternate, scopeStack)
      );
    default:
      return null;
  }
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'disallow using the .map() / .flatMap() index parameter as a JSX key prop',
    },
    schema: [],
    messages: {
      listKeyNotIndex:
        'Do not use .map()/.flatMap() index "{{name}}" as a JSX key; use a stable unique item identifier instead.',
    },
  },
  create(context) {
    const scopeStack = [];

    function pushFunctionScope(fnNode) {
      const paramNames = new Set();
      for (const param of fnNode.params || []) {
        extractParamIdentifiers(param, paramNames);
      }
      const indexParamName = isMapCallback(fnNode) ? getSecondParamName(fnNode) : null;
      scopeStack.push({ indexParamName, paramNames });
    }

    function popFunctionScope() {
      scopeStack.pop();
    }

    return {
      ArrowFunctionExpression: pushFunctionScope,
      'ArrowFunctionExpression:exit': popFunctionScope,
      FunctionExpression: pushFunctionScope,
      'FunctionExpression:exit': popFunctionScope,
      FunctionDeclaration: pushFunctionScope,
      'FunctionDeclaration:exit': popFunctionScope,
      JSXAttribute(node) {
        if (!node.name || node.name.type !== 'JSXIdentifier' || node.name.name !== 'key') {
          return;
        }
        if (!node.value || node.value.type !== 'JSXExpressionContainer') return;
        const expr = unwrapExpr(node.value.expression);
        if (!expr) return;

        const indexName = findActiveIndexName(expr, scopeStack);
        if (indexName) {
          context.report({
            node,
            messageId: 'listKeyNotIndex',
            data: { name: indexName },
          });
        }
      },
    };
  },
};
