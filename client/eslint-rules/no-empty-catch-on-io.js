'use strict';

const IO_OBJECTS = new Set(['AsyncStorage', 'SecureStore', 'db', 'FileSystem', 'expoDb']);
const IO_METHOD_PREFIX = /^(?:save|fetch|delete|sync)/;
const IO_EXACT_FUNCTIONS = new Set(['fetch', 'fetchWithTimeout']);

function unwrapExpr(expr) {
  let cur = expr;
  while (
    cur &&
    (cur.type === 'ChainExpression' ||
      cur.type === 'TSAsExpression' ||
      cur.type === 'TSSatisfiesExpression' ||
      cur.type === 'TSTypeAssertion' ||
      cur.type === 'TSNonNullExpression' ||
      cur.type === 'ParenthesizedExpression')
  ) {
    cur = cur.expression;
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

function isSwallowValueExpr(expr) {
  const node = unwrapExpr(expr);
  if (!node) return false;
  if (node.type === 'Identifier' && node.name === 'undefined') return true;
  if (node.type === 'UnaryExpression' && node.operator === 'void') return true;
  if (node.type === 'Literal' && (node.value === null || node.value === false)) return true;
  if (node.type === 'ArrayExpression' && node.elements.length === 0) return true;
  return false;
}

function isEmptyOrSwallowingFn(fn) {
  const node = unwrapExpr(fn);
  if (
    !node ||
    (node.type !== 'ArrowFunctionExpression' && node.type !== 'FunctionExpression')
  ) {
    return false;
  }
  if (node.body.type === 'BlockStatement') {
    if (node.body.body.length === 0) return true;
    if (node.body.body.length === 1 && node.body.body[0].type === 'ReturnStatement') {
      return node.body.body[0].argument === null || isSwallowValueExpr(node.body.body[0].argument);
    }
    return false;
  }
  return isSwallowValueExpr(node.body);
}

function isIoCall(expr) {
  const target = unwrapExpr(expr);
  if (!target || target.type !== 'CallExpression') return false;
  const callee = unwrapExpr(target.callee);
  if (!callee) return false;

  if (callee.type === 'Identifier') {
    return IO_EXACT_FUNCTIONS.has(callee.name) || IO_METHOD_PREFIX.test(callee.name);
  }

  if (callee.type === 'MemberExpression') {
    const prop = getPropertyName(callee);
    if (prop && IO_METHOD_PREFIX.test(prop)) {
      return true;
    }
    let obj = unwrapExpr(callee.object);
    while (obj) {
      if (obj.type === 'Identifier' && IO_OBJECTS.has(obj.name)) {
        return true;
      }
      if (obj.type === 'MemberExpression') {
        const objProp = getPropertyName(obj);
        if (objProp && IO_OBJECTS.has(objProp)) {
          return true;
        }
        obj = unwrapExpr(obj.object);
        continue;
      }
      if (obj.type === 'CallExpression') {
        return isIoCall(obj);
      }
      break;
    }
  }

  return false;
}

function subtreeContainsIoCall(root, visitorKeys) {
  if (!root || typeof root !== 'object') return false;
  if (root.type === 'CallExpression' && isIoCall(root)) return true;
  if (
    root.type === 'FunctionDeclaration' ||
    root.type === 'FunctionExpression' ||
    root.type === 'ArrowFunctionExpression'
  ) {
    return false;
  }
  const keys = visitorKeys[root.type] || [];
  for (const key of keys) {
    if (key === 'typeAnnotation') continue;
    const child = root[key];
    if (Array.isArray(child)) {
      for (const item of child) {
        if (subtreeContainsIoCall(item, visitorKeys)) return true;
      }
    } else if (child && typeof child.type === 'string') {
      if (subtreeContainsIoCall(child, visitorKeys)) return true;
    }
  }
  return false;
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'disallow empty or value-swallowing .catch() handlers and empty catch blocks on storage, db, FileSystem, or I/O calls',
    },
    schema: [],
    messages: {
      noEmptyCatchOnIo:
        'Do not silently swallow I/O errors with an empty/no-op catch; log, surface, or record a failure metric instead.',
    },
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode();
    const visitorKeys = sourceCode.visitorKeys || {};

    return {
      CallExpression(node) {
        const callee = unwrapExpr(node.callee);
        if (!callee || callee.type !== 'MemberExpression') return;
        if (getPropertyName(callee) !== 'catch') return;
        if (!node.arguments || node.arguments.length === 0) return;
        if (!isEmptyOrSwallowingFn(node.arguments[0])) return;
        if (isIoCall(callee.object)) {
          context.report({ node, messageId: 'noEmptyCatchOnIo' });
        }
      },
      TryStatement(node) {
        if (!node.handler || !node.handler.body) return;
        if (node.handler.body.body.length > 0) return;
        if (subtreeContainsIoCall(node.block, visitorKeys)) {
          context.report({ node: node.handler, messageId: 'noEmptyCatchOnIo' });
        }
      },
    };
  },
};
