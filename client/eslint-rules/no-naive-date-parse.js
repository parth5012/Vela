'use strict';

const ALLOWED_FILE = /(?:^|\/)utils\/date\.ts$/;
const CLEAR_MS_NAME = /^(?:ms|ts|now|epoch)$/i;
const CLEAR_MS_SUFFIX = /(?:Ms|Timestamp|Epoch)$/;
const CLEAR_TIMESTAMP_NAME = /^timestamp$/i;
const STRING_TIMESTAMP_HINT = /(?:^(?:raw|iso|str|date|formatted)|(?:Str|String|Iso|Text)$)/i;
const PURE_NUMERIC_BINARY_OPS = new Set([
  '-',
  '*',
  '/',
  '%',
  '**',
  '<<',
  '>>',
  '>>>',
  '|',
  '&',
  '^',
]);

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

function isStringLike(expr) {
  const node = unwrapExpr(expr);
  if (!node) return false;
  if (node.type === 'Literal') return typeof node.value === 'string';
  if (node.type === 'TemplateLiteral') return true;
  if (node.type === 'CallExpression') {
    const callee = unwrapExpr(node.callee);
    if (
      callee &&
      callee.type === 'MemberExpression' &&
      callee.property &&
      callee.property.type === 'Identifier' &&
      (callee.property.name === 'toISOString' || callee.property.name === 'trim')
    ) {
      return true;
    }
  }
  return false;
}

function hasStringTypeOrInit(idNode, sourceCode) {
  if (!sourceCode || !sourceCode.getScope) return false;
  let scope = sourceCode.getScope(idNode);
  while (scope) {
    const variable = scope.set && scope.set.get(idNode.name);
    if (variable) {
      for (const def of variable.defs || []) {
        const target = def.name || def.node;
        const ann = target && target.typeAnnotation && target.typeAnnotation.typeAnnotation;
        if (ann && ann.type === 'TSStringKeyword') return true;
        if (def.type === 'Variable' && def.node.init && isStringLike(def.node.init)) {
          return true;
        }
      }
      return false;
    }
    scope = scope.upper;
  }
  return false;
}

function isClearMsIdentifier(name) {
  if (!name) return false;
  if (STRING_TIMESTAMP_HINT.test(name)) return false;
  return CLEAR_MS_NAME.test(name) || CLEAR_MS_SUFFIX.test(name) || CLEAR_TIMESTAMP_NAME.test(name);
}

function isNumericOrMsExpression(expr, sourceCode) {
  const node = unwrapExpr(expr);
  if (!node) return false;

  if (node.type === 'Literal') {
    return typeof node.value === 'number';
  }
  if (node.type === 'UnaryExpression') {
    return node.operator === '+' || node.operator === '-';
  }
  if (node.type === 'BinaryExpression') {
    if (node.operator === '+') {
      return isNumericOrMsExpression(node.left, sourceCode) && isNumericOrMsExpression(node.right, sourceCode);
    }
    return PURE_NUMERIC_BINARY_OPS.has(node.operator);
  }
  if (node.type === 'Identifier') {
    if (!isClearMsIdentifier(node.name)) return false;
    if (hasStringTypeOrInit(node, sourceCode)) return false;
    return true;
  }
  if (node.type === 'MemberExpression' && !node.computed && node.property) {
    return node.property.type === 'Identifier' && isClearMsIdentifier(node.property.name);
  }
  if (node.type === 'CallExpression') {
    const callee = unwrapExpr(node.callee);
    if (callee && callee.type === 'Identifier') {
      return callee.name === 'Number' || callee.name === 'parseInt' || callee.name === 'parseFloat';
    }
    if (
      callee &&
      callee.type === 'MemberExpression' &&
      !callee.computed &&
      callee.object &&
      callee.object.type === 'Identifier' &&
      callee.property &&
      callee.property.type === 'Identifier'
    ) {
      if (callee.object.name === 'Date') {
        return callee.property.name === 'now' || callee.property.name === 'UTC';
      }
      if (callee.object.name === 'Math') return true;
      return isClearMsIdentifier(callee.property.name);
    }
  }
  if (node.type === 'ConditionalExpression') {
    return isNumericOrMsExpression(node.consequent, sourceCode) && isNumericOrMsExpression(node.alternate, sourceCode);
  }
  if (node.type === 'LogicalExpression') {
    return isNumericOrMsExpression(node.left, sourceCode) && isNumericOrMsExpression(node.right, sourceCode);
  }
  return false;
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'disallow naive Date.parse() or non-numeric new Date(arg) outside utils/date.ts',
    },
    schema: [],
    messages: {
      noDateParse:
        'Use parseSafeDate from utils/date.ts instead of Date.parse() so timezone-naive ISO strings are normalized to UTC.',
      noNaiveNewDate:
        'Use parseSafeDate from utils/date.ts instead of passing a non-numeric or string value to new Date().',
    },
  },
  create(context) {
    const filename = (context.filename || context.getFilename() || '').replace(/\\/g, '/');
    if (ALLOWED_FILE.test(filename)) return {};
    const sourceCode = context.sourceCode ?? context.getSourceCode();

    return {
      CallExpression(node) {
        const callee = unwrapExpr(node.callee);
        if (
          callee &&
          callee.type === 'MemberExpression' &&
          !callee.computed &&
          callee.object &&
          callee.object.type === 'Identifier' &&
          callee.object.name === 'Date' &&
          callee.property &&
          callee.property.type === 'Identifier' &&
          callee.property.name === 'parse'
        ) {
          context.report({ node, messageId: 'noDateParse' });
        }
      },
      NewExpression(node) {
        const callee = unwrapExpr(node.callee);
        if (!callee || callee.type !== 'Identifier' || callee.name !== 'Date') {
          return;
        }
        if (node.arguments.length !== 1) return;
        const arg = node.arguments[0];
        if (!isNumericOrMsExpression(arg, sourceCode)) {
          context.report({ node, messageId: 'noNaiveNewDate' });
        }
      },
    };
  },
};
