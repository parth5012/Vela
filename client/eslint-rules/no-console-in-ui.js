'use strict';

const UI_PATH = /(?:^|\/)(?:app|components)\//;
const DISALLOWED_CONSOLE_METHODS = new Set(['log', 'debug']);
const GLOBAL_HOLDERS = new Set(['globalThis', 'window', 'self', 'global']);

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
  if (!member.computed && member.property && member.property.type === 'Identifier') {
    return member.property.name;
  }
  if (member.computed && member.property && member.property.type === 'Literal' && typeof member.property.value === 'string') {
    return member.property.value;
  }
  return null;
}

function isConsoleObject(node) {
  const obj = unwrapExpr(node);
  if (!obj) return false;
  if (obj.type === 'Identifier' && obj.name === 'console') return true;
  if (obj.type === 'MemberExpression' && getPropertyName(obj) === 'console') {
    const root = unwrapExpr(obj.object);
    return Boolean(root && root.type === 'Identifier' && GLOBAL_HOLDERS.has(root.name));
  }
  return false;
}

function exprHasPositiveDevCheck(expr) {
  const node = unwrapExpr(expr);
  if (!node) return false;
  if (node.type === 'Identifier') return node.name === '__DEV__';
  if (node.type === 'LogicalExpression' && node.operator === '&&') {
    return exprHasPositiveDevCheck(node.left) || exprHasPositiveDevCheck(node.right);
  }
  if (node.type === 'BinaryExpression' && (node.operator === '===' || node.operator === '==')) {
    const left = unwrapExpr(node.left);
    const right = unwrapExpr(node.right);
    return (
      (left && left.type === 'Identifier' && left.name === '__DEV__' && right && right.type === 'Literal' && right.value === true) ||
      (right && right.type === 'Identifier' && right.name === '__DEV__' && left && left.type === 'Literal' && left.value === true)
    );
  }
  return false;
}

function exprHasNegatedDevCheck(expr) {
  const node = unwrapExpr(expr);
  if (!node) return false;
  if (node.type === 'UnaryExpression' && node.operator === '!') {
    return exprHasPositiveDevCheck(node.argument);
  }
  if (node.type === 'BinaryExpression' && (node.operator === '===' || node.operator === '==')) {
    const left = unwrapExpr(node.left);
    const right = unwrapExpr(node.right);
    return (
      (left && left.type === 'Identifier' && left.name === '__DEV__' && right && right.type === 'Literal' && right.value === false) ||
      (right && right.type === 'Identifier' && right.name === '__DEV__' && left && left.type === 'Literal' && left.value === false)
    );
  }
  if (node.type === 'BinaryExpression' && (node.operator === '!==' || node.operator === '!=')) {
    const left = unwrapExpr(node.left);
    const right = unwrapExpr(node.right);
    return (
      (left && left.type === 'Identifier' && left.name === '__DEV__' && right && right.type === 'Literal' && right.value === true) ||
      (right && right.type === 'Identifier' && right.name === '__DEV__' && left && left.type === 'Literal' && left.value === true)
    );
  }
  return false;
}

function stmtAlwaysExits(stmt) {
  if (!stmt) return false;
  if (stmt.type === 'ReturnStatement' || stmt.type === 'ThrowStatement') return true;
  if (stmt.type === 'BlockStatement' && stmt.body.length > 0) {
    return stmt.body.some((s) => stmtAlwaysExits(s));
  }
  return false;
}

function isGuardedByDev(node) {
  let cur = node;
  while (cur.parent) {
    const parent = cur.parent;
    if (parent.type === 'IfStatement') {
      if (cur === parent.consequent && exprHasPositiveDevCheck(parent.test)) {
        return true;
      }
      if (cur === parent.alternate && exprHasNegatedDevCheck(parent.test)) {
        return true;
      }
    }
    if (parent.type === 'LogicalExpression' && parent.operator === '&&' && cur === parent.right) {
      if (exprHasPositiveDevCheck(parent.left)) return true;
    }
    if (parent.type === 'ConditionalExpression') {
      if (cur === parent.consequent && exprHasPositiveDevCheck(parent.test)) return true;
      if (cur === parent.alternate && exprHasNegatedDevCheck(parent.test)) return true;
    }
    if (
      (parent.type === 'BlockStatement' || parent.type === 'Program') &&
      Array.isArray(parent.body)
    ) {
      const idx = parent.body.indexOf(cur);
      for (let i = 0; i < idx; i++) {
        const prev = parent.body[i];
        if (
          prev &&
          prev.type === 'IfStatement' &&
          exprHasNegatedDevCheck(prev.test) &&
          stmtAlwaysExits(prev.consequent)
        ) {
          return true;
        }
      }
    }
    cur = parent;
  }
  return false;
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'disallow unguarded console.log and console.debug calls in UI files',
    },
    schema: [],
    messages: {
      noConsoleInUi:
        'Avoid console.{{method}} in UI files unless guarded by __DEV__ (console.warn and console.error are allowed).',
    },
  },
  create(context) {
    const filename = (context.filename || context.getFilename() || '').replace(/\\/g, '/');
    if (!UI_PATH.test(filename)) return {};

    return {
      CallExpression(node) {
        const callee = unwrapExpr(node.callee);
        if (!callee || callee.type !== 'MemberExpression') return;
        if (!isConsoleObject(callee.object)) return;
        const method = getPropertyName(callee);
        if (!method || !DISALLOWED_CONSOLE_METHODS.has(method)) return;
        if (isGuardedByDev(node)) return;

        context.report({
          node,
          messageId: 'noConsoleInUi',
          data: { method },
        });
      },
    };
  },
};
