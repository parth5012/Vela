'use strict';

const SECRET_KEY_RE =
  /(api_?key|token|secret|password|bearer|jwt|private_?key|credential|cookie)/i;
const COOKIE_FLAG_EXEMPT_RE = /^cookie_(?:sync_consented|auto_sync|consent)$/i;
const SINGLE_KEY_METHODS = new Set(['setItem', 'getItem', 'mergeItem']);
const PAIR_LIST_METHODS = new Set(['multiSet', 'multiMerge']);
const KEY_LIST_METHODS = new Set(['multiGet']);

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

function getAsyncStorageMethod(callNode) {
  const callee = unwrapExpression(callNode.callee);
  if (!callee || callee.type !== 'MemberExpression') return null;
  const obj = unwrapExpression(callee.object);
  if (!obj || obj.type !== 'Identifier' || obj.name !== 'AsyncStorage') return null;
  const method = getPropertyName(callee);
  if (
    method &&
    (SINGLE_KEY_METHODS.has(method) || PAIR_LIST_METHODS.has(method) || KEY_LIST_METHODS.has(method))
  ) {
    return method;
  }
  return null;
}

function resolveVariableInit(identifier, sourceCode, visited) {
  if (!sourceCode || !sourceCode.getScope) return null;
  let scope = sourceCode.getScope(identifier);
  while (scope) {
    const variable = scope.set && scope.set.get(identifier.name);
    if (variable) {
      if (visited.has(variable) || !variable.defs || variable.defs.length !== 1) return null;
      const def = variable.defs[0];
      if (def.type === 'Variable' && def.node && def.node.init) {
        visited.add(variable);
        return def.node.init;
      }
      return null;
    }
    scope = scope.upper;
  }
  return null;
}

function getStaticPropertyKey(prop) {
  if (!prop || prop.type !== 'Property' || prop.computed || !prop.key) return null;
  if (prop.key.type === 'Identifier') return prop.key.name;
  if (prop.key.type === 'Literal' && typeof prop.key.value === 'string') return prop.key.value;
  return null;
}

function extractStaticKeyText(node, sourceCode, visited = new Set()) {
  const expr = unwrapExpression(node);
  if (!expr) return null;
  if (expr.type === 'Literal' && typeof expr.value === 'string') {
    return expr.value;
  }
  if (expr.type === 'TemplateLiteral') {
    let acc = '';
    for (let i = 0; i < expr.quasis.length; i++) {
      acc += expr.quasis[i].value.raw;
      if (i < expr.expressions.length) {
        const sub = extractStaticKeyText(expr.expressions[i], sourceCode, visited);
        if (sub !== null) acc += sub;
      }
    }
    return acc;
  }
  if (expr.type === 'BinaryExpression' && expr.operator === '+') {
    const left = extractStaticKeyText(expr.left, sourceCode, visited);
    const right = extractStaticKeyText(expr.right, sourceCode, visited);
    if (left !== null || right !== null) {
      return `${left || ''}${right || ''}`;
    }
  }
  if (expr.type === 'MemberExpression') {
    const propName = getPropertyName(expr);
    const object = unwrapExpression(expr.object);
    if (propName && object && object.type === 'Identifier') {
      const objectInit = unwrapExpression(resolveVariableInit(object, sourceCode, visited));
      if (objectInit && objectInit.type === 'ObjectExpression') {
        for (const prop of objectInit.properties) {
          if (getStaticPropertyKey(prop) === propName) {
            return extractStaticKeyText(prop.value, sourceCode, visited);
          }
        }
      }
    }
    return null;
  }
  if (expr.type === 'Identifier') {
    const init = resolveVariableInit(expr, sourceCode, visited);
    if (init) {
      return extractStaticKeyText(init, sourceCode, visited);
    }
  }
  return null;
}

function isSecretKeyName(text) {
  if (!text) return false;
  if (COOKIE_FLAG_EXEMPT_RE.test(text.trim())) return false;
  return SECRET_KEY_RE.test(text);
}

function checkKeyNode(keyNode, sourceCode, context) {
  const staticText = extractStaticKeyText(keyNode, sourceCode);
  if (staticText !== null && isSecretKeyName(staticText)) {
    context.report({ node: keyNode, messageId: 'noSecretInAsyncStorage' });
  }
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'disallow storing or reading secret keys in AsyncStorage instead of expo-secure-store',
    },
    schema: [],
    messages: {
      noSecretInAsyncStorage:
        'Do not store or read secret keys in AsyncStorage; use expo-secure-store instead.',
    },
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode();

    return {
      CallExpression(node) {
        const method = getAsyncStorageMethod(node);
        if (!method) return;
        const firstArg = unwrapExpression(node.arguments[0]);
        if (!firstArg) return;
        if (PAIR_LIST_METHODS.has(method)) {
          if (firstArg.type !== 'ArrayExpression') return;
          for (const element of firstArg.elements) {
            const pair = unwrapExpression(element);
            if (pair && pair.type === 'ArrayExpression' && pair.elements.length > 0 && pair.elements[0]) {
              checkKeyNode(pair.elements[0], sourceCode, context);
            }
          }
          return;
        }
        if (KEY_LIST_METHODS.has(method)) {
          if (firstArg.type !== 'ArrayExpression') return;
          for (const element of firstArg.elements) {
            if (element) {
              checkKeyNode(element, sourceCode, context);
            }
          }
          return;
        }
        checkKeyNode(firstArg, sourceCode, context);
      },
    };
  },
};
