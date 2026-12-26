'use strict';

const SECRET_ID_RE =
  /(apiKey|cloudApiKeys|privateKey|clientSecret|authToken|accessToken|refreshToken|password|bearer|credential|authorization|secret)/i;
const BOOLEAN_PREFIX_RE = /^(?:has|is)[A-Z]/;

const BARE_TARGET_CALLS = new Set([
  'record',
  'counter',
  'timer',
  'histogram',
  'setTurnMetrics',
]);

const METRICS_METHODS = new Set(['record', 'counter', 'timer', 'histogram']);
const GLOBAL_HOLDERS = new Set(['globalThis', 'window', 'self', 'global']);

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
  if (
    member.computed &&
    member.property.type === 'TemplateLiteral' &&
    member.property.expressions.length === 0 &&
    member.property.quasis.length === 1
  ) {
    return member.property.quasis[0].value.cooked ?? member.property.quasis[0].value.raw;
  }
  return null;
}

function isSecretName(name) {
  if (!name || typeof name !== 'string') return false;
  if (BOOLEAN_PREFIX_RE.test(name)) return false;
  return SECRET_ID_RE.test(name);
}

function isConsoleObject(node) {
  const expr = unwrapExpression(node);
  if (!expr) return false;
  if (expr.type === 'Identifier' && expr.name === 'console') return true;
  if (expr.type === 'MemberExpression') {
    const obj = unwrapExpression(expr.object);
    return Boolean(obj && obj.type === 'Identifier' && GLOBAL_HOLDERS.has(obj.name) && getPropertyName(expr) === 'console');
  }
  return false;
}

function isTargetSinkCall(node) {
  const callee = unwrapExpression(node.callee);
  if (!callee) return false;
  if (callee.type === 'Identifier') {
    return BARE_TARGET_CALLS.has(callee.name);
  }
  if (callee.type === 'MemberExpression') {
    const prop = getPropertyName(callee);
    const obj = unwrapExpression(callee.object);
    if (isConsoleObject(obj)) return true;
    if (prop === 'setTurnMetrics') return true;
    if (prop === 'recordMetric' && obj) {
      if (obj.type === 'Identifier' && obj.name === 'perfTracker') return true;
      if (obj.type === 'MemberExpression' && getPropertyName(obj) === 'perfTracker') return true;
    }
    if (prop && METRICS_METHODS.has(prop) && obj && obj.type === 'Identifier' && obj.name === 'metrics') {
      return true;
    }
  }
  return false;
}

function collectSecretHits(rawNode, visitorKeys, results) {
  const node = unwrapExpression(rawNode);
  if (!node || typeof node !== 'object') return;
  if (typeof node.type === 'string' && node.type.startsWith('TS')) {
    return;
  }
  if (
    node.type === 'FunctionDeclaration' ||
    node.type === 'FunctionExpression' ||
    node.type === 'ArrowFunctionExpression'
  ) {
    return;
  }
  if (node.type === 'Identifier') {
    if (isSecretName(node.name)) {
      results.push({ node, name: node.name });
    }
    return;
  }
  if (node.type === 'Property') {
    if (node.computed) {
      collectSecretHits(node.key, visitorKeys, results);
    }
    collectSecretHits(node.value, visitorKeys, results);
    return;
  }
  if (node.type === 'MemberExpression') {
    collectSecretHits(node.object, visitorKeys, results);
    const propName = getPropertyName(node);
    if (propName && isSecretName(propName)) {
      results.push({ node: node.property, name: propName });
    } else if (node.computed) {
      collectSecretHits(node.property, visitorKeys, results);
    }
    return;
  }

  const keys = visitorKeys[node.type] || [];
  for (const key of keys) {
    if (key === 'typeAnnotation') continue;
    const child = node[key];
    if (Array.isArray(child)) {
      for (const item of child) {
        collectSecretHits(item, visitorKeys, results);
      }
    } else if (child && typeof child.type === 'string') {
      collectSecretHits(child, visitorKeys, results);
    }
  }
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'disallow passing secret identifiers or secret member reads into metric recording or console logging calls',
    },
    schema: [],
    messages: {
      noSecretInMetric:
        'Do not pass secret or credential identifier "{{name}}" into metric or console calls.',
    },
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode();
    const visitorKeys = sourceCode.visitorKeys || {};

    return {
      CallExpression(node) {
        if (!isTargetSinkCall(node)) return;
        const hits = [];
        for (const arg of node.arguments) {
          collectSecretHits(arg, visitorKeys, hits);
        }
        for (const hit of hits) {
          context.report({
            node: hit.node,
            messageId: 'noSecretInMetric',
            data: { name: hit.name },
          });
        }
      },
    };
  },
};
