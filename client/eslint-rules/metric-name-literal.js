'use strict';

const METRIC_FUNCTIONS = new Set(['record', 'counter', 'timer', 'histogram']);
const UPPERCASE_CONST_RE = /^[A-Z][A-Z0-9_]*$/;
const ALLOWLIST_PATTERNS = [/(?:^|\/)utils\/metrics\.[jt]s$/];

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

function isTargetMetricCall(node) {
  const callee = unwrapExpression(node.callee);
  if (!callee) return false;
  if (callee.type === 'Identifier') {
    return METRIC_FUNCTIONS.has(callee.name);
  }
  if (callee.type === 'MemberExpression') {
    const obj = unwrapExpression(callee.object);
    const prop = getPropertyName(callee);
    return Boolean(obj && obj.type === 'Identifier' && obj.name === 'metrics' && prop && METRIC_FUNCTIONS.has(prop));
  }
  return false;
}

function isUppercaseMemberAccess(node) {
  const parts = [];
  let cur = node;
  while (cur && cur.type === 'MemberExpression') {
    if (cur.computed || cur.property.type !== 'Identifier') return false;
    parts.unshift(cur.property.name);
    cur = unwrapExpression(cur.object);
  }
  if (!cur || cur.type !== 'Identifier') return false;
  parts.unshift(cur.name);
  const root = parts[0];
  const leaf = parts[parts.length - 1];
  return UPPERCASE_CONST_RE.test(leaf) || (root === 'METRIC_NAMES' && parts.length === 2);
}

function isApprovedTemplateLiteral(tpl) {
  if (tpl.expressions.length === 0) return true;
  if (tpl.expressions.length !== 1 || tpl.quasis.length !== 2) return false;
  const q0 = tpl.quasis[0].value.raw;
  const q1 = tpl.quasis[1].value.raw;
  if (q0 === 'sse.failures.' && q1 === '') return true;
  if (q0 === 'net.' && /^\.[a-zA-Z0-9_.-]+$/.test(q1)) return true;
  if (q0 === 'storage.source.' && q1 === '') return true;
  if (q0 === 'task.run.' && q1 === '.duration_ms') return true;
  return false;
}

function isValidMetricNameArg(argNode) {
  if (!argNode || argNode.type === 'SpreadElement') return false;
  const expr = unwrapExpression(argNode);
  if (!expr) return false;
  if (expr.type === 'Literal') return typeof expr.value === 'string';
  if (expr.type === 'TemplateLiteral') return isApprovedTemplateLiteral(expr);
  if (expr.type === 'Identifier') return UPPERCASE_CONST_RE.test(expr.name);
  if (expr.type === 'MemberExpression') return isUppercaseMemberAccess(expr);
  return false;
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'enforce metric names passed to record/counter/timer/histogram use literals, uppercase constants, or approved templates',
    },
    schema: [],
    messages: {
      invalidMetricName:
        'Metric name must be a string literal, uppercase constant (e.g. METRIC_NAMES.*), or an approved template (sse.failures.${...}, net.${...}.*, storage.source.${...}, task.run.${...}.duration_ms).',
    },
  },
  create(context) {
    const rawFilename = context.filename ?? (context.getFilename ? context.getFilename() : '');
    const normalized = rawFilename.replace(/\\/g, '/');
    if (ALLOWLIST_PATTERNS.some((pattern) => pattern.test(normalized))) {
      return {};
    }

    return {
      CallExpression(node) {
        if (!isTargetMetricCall(node)) return;
        const firstArg = node.arguments[0];
        if (!isValidMetricNameArg(firstArg)) {
          context.report({ node: firstArg || node, messageId: 'invalidMetricName' });
        }
      },
    };
  },
};
