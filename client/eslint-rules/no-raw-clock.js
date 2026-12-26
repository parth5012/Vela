'use strict';

const ALLOWLIST_PATTERNS = [
  /(?:^|\/)utils\/(?:monotonicClock|perfTracker)\.[jt]s$/,
  /(?:^|\/)perf\//,
];

const GLOBAL_HOLDERS = new Set(['globalThis', 'window', 'self', 'global']);
const EPOCH_NAME_RE =
  /(?:^timestamp$|Timestamp$|_at$|^(?:created|updated|expires|expired|fetched|persisted|saved|synced|cached|published|last\w*)(?:At|Ms|Time)?$)/;
const ELAPSED_START_NAME_RE = /^(?:start(?:Time|Ms|At|edAt)?|t0|begin(?:Time|Ms|At)?|deadline(?:Ms)?|openedAt)$/i;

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

function unwrapNumericCoercion(node) {
  let cur = unwrapExpression(node);
  while (cur && cur.type === 'CallExpression') {
    const callee = unwrapExpression(cur.callee);
    if (
      callee &&
      callee.type === 'Identifier' &&
      (callee.name === 'Number' || callee.name === 'parseInt' || callee.name === 'parseFloat') &&
      cur.arguments.length >= 1
    ) {
      cur = unwrapExpression(cur.arguments[0]);
      continue;
    }
    if (
      callee &&
      callee.type === 'MemberExpression' &&
      unwrapExpression(callee.object)?.name === 'Math' &&
      cur.arguments.length >= 1
    ) {
      cur = unwrapExpression(cur.arguments[0]);
      continue;
    }
    break;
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

function isGlobalRootObject(node, expectedName) {
  const expr = unwrapExpression(node);
  if (!expr) return false;
  if (expr.type === 'Identifier' && expr.name === expectedName) return true;
  if (expr.type === 'MemberExpression') {
    const obj = unwrapExpression(expr.object);
    if (obj && obj.type === 'Identifier' && GLOBAL_HOLDERS.has(obj.name)) {
      return getPropertyName(expr) === expectedName;
    }
  }
  return false;
}

function isZeroArgNewDate(node) {
  const expr = unwrapExpression(node);
  if (!expr || expr.type !== 'NewExpression') return false;
  if (!isGlobalRootObject(expr.callee, 'Date')) return false;
  return !expr.arguments || expr.arguments.length === 0;
}

function isPerformanceNowCall(node) {
  const expr = unwrapExpression(node);
  if (!expr || expr.type !== 'CallExpression') return false;
  const callee = unwrapExpression(expr.callee);
  if (!callee || callee.type !== 'MemberExpression') return false;
  return getPropertyName(callee) === 'now' && isGlobalRootObject(callee.object, 'performance');
}

function isDateNowCall(node) {
  const expr = unwrapExpression(node);
  if (!expr) return false;
  if (expr.type === 'UnaryExpression' && expr.operator === '+' && isZeroArgNewDate(expr.argument)) {
    return true;
  }
  if (expr.type !== 'CallExpression') return false;
  const callee = unwrapExpression(expr.callee);
  if (!callee) return false;
  if (callee.type === 'Identifier' && callee.name === 'Number' && expr.arguments.length === 1) {
    return isZeroArgNewDate(expr.arguments[0]);
  }
  if (callee.type !== 'MemberExpression') return false;
  const prop = getPropertyName(callee);
  if (prop === 'now' && isGlobalRootObject(callee.object, 'Date')) return true;
  if ((prop === 'getTime' || prop === 'valueOf') && isZeroArgNewDate(callee.object)) return true;
  return false;
}

function resolveIdentifierInit(idNode, sourceCode) {
  if (!sourceCode || !sourceCode.getScope) return null;
  let scope = sourceCode.getScope(idNode);
  while (scope) {
    const variable = scope.set && scope.set.get(idNode.name);
    if (variable) {
      if (variable.defs && variable.defs.length === 1 && variable.defs[0].type === 'Variable') {
        return variable.defs[0].node.init || null;
      }
      return null;
    }
    scope = scope.upper;
  }
  return null;
}

function isPersistedEpochTimestamp(node, sourceCode) {
  const expr = unwrapNumericCoercion(node);
  if (!expr) return false;
  if (expr.type === 'Identifier') {
    const init = resolveIdentifierInit(expr, sourceCode);
    if (init && isDateNowCall(init)) return false;
    if (ELAPSED_START_NAME_RE.test(expr.name)) return false;
    return EPOCH_NAME_RE.test(expr.name);
  }
  if (expr.type === 'MemberExpression') {
    const prop = getPropertyName(expr);
    if (!prop) return false;
    if (ELAPSED_START_NAME_RE.test(prop)) return false;
    return EPOCH_NAME_RE.test(prop);
  }
  return false;
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'disallow raw performance.now() and elapsed Date.now() / new Date().getTime() arithmetic outside monotonicClock, perfTracker, and perf/',
    },
    schema: [],
    messages: {
      noPerformanceNow:
        'Use nowMs() from utils/monotonicClock.ts instead of raw performance.now().',
      noDateNowElapsed:
        'Use nowMs() from utils/monotonicClock.ts instead of Date.now() for elapsed time arithmetic.',
    },
  },
  create(context) {
    const rawFilename = context.filename ?? (context.getFilename ? context.getFilename() : '');
    const normalized = rawFilename.replace(/\\/g, '/');
    if (ALLOWLIST_PATTERNS.some((pattern) => pattern.test(normalized))) {
      return {};
    }

    const sourceCode = context.sourceCode ?? context.getSourceCode();

    return {
      CallExpression(node) {
        if (isPerformanceNowCall(node)) {
          context.report({ node, messageId: 'noPerformanceNow' });
        }
      },
      BinaryExpression(node) {
        if (node.operator !== '-') return;
        const leftClock = isDateNowCall(node.left);
        const rightClock = isDateNowCall(node.right);
        if (!leftClock && !rightClock) return;
        if (leftClock && rightClock) {
          context.report({ node, messageId: 'noDateNowElapsed' });
          return;
        }
        const other = leftClock ? node.right : node.left;
        if (isPersistedEpochTimestamp(other, sourceCode)) return;
        context.report({ node, messageId: 'noDateNowElapsed' });
      },
    };
  },
};
