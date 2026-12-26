'use strict';

const HOT_FUNCTION_NAMES = new Set([
  'appendChunk',
  'appendToken',
  'deliverTokens',
  'handleDelta',
  'onChunk',
  'onDelta',
  'onFrame',
  'onToken',
  'tick',
]);

const BARE_METRIC_CALLS = new Set([
  'record',
  'counter',
  'timer',
  'histogram',
  'setTurnMetrics',
]);

const METRICS_MODULE_METHODS = new Set(['record', 'counter', 'timer', 'histogram']);
const METRICS_SOURCE_RE = /(?:^|\/)metrics(?:\.[jt]s)?$/;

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

function getKeyName(key, computed) {
  if (!key || computed) return null;
  if (key.type === 'Identifier') return key.name;
  if (key.type === 'Literal' && typeof key.value === 'string') return key.value;
  return null;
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

function isRequestAnimationFrameCallback(fnNode, parent) {
  if (!parent || parent.type !== 'CallExpression') return false;
  if (!parent.arguments || !parent.arguments.includes(fnNode)) return false;
  const callee = unwrapExpression(parent.callee);
  if (!callee) return false;
  if (callee.type === 'Identifier' && callee.name === 'requestAnimationFrame') return true;
  if (callee.type === 'MemberExpression' && getPropertyName(callee) === 'requestAnimationFrame') {
    return true;
  }
  return false;
}

function resolveFunctionName(fnNode, parent, grandparent) {
  if (fnNode.id && fnNode.id.type === 'Identifier') {
    return fnNode.id.name;
  }
  if (!parent) return null;
  if (parent.type === 'VariableDeclarator' && parent.id.type === 'Identifier' && parent.init === fnNode) {
    return parent.id.name;
  }
  if (
    (parent.type === 'Property' ||
      parent.type === 'MethodDefinition' ||
      parent.type === 'PropertyDefinition') &&
    parent.value === fnNode
  ) {
    return getKeyName(parent.key, parent.computed);
  }
  if (parent.type === 'AssignmentExpression' && parent.right === fnNode) {
    if (parent.left.type === 'Identifier') return parent.left.name;
    if (parent.left.type === 'MemberExpression') return getPropertyName(parent.left);
  }
  if (parent.type === 'CallExpression' && Array.isArray(parent.arguments) && parent.arguments.includes(fnNode)) {
    const callee = unwrapExpression(parent.callee);
    if (callee) {
      if (callee.type === 'Identifier' && HOT_FUNCTION_NAMES.has(callee.name)) {
        return callee.name;
      }
      const prop = getPropertyName(callee);
      if (prop && HOT_FUNCTION_NAMES.has(prop)) {
        return prop;
      }
      const isWrapper =
        (callee.type === 'Identifier' && (callee.name === 'useCallback' || callee.name === 'useMemo')) ||
        prop === 'useCallback' ||
        prop === 'useMemo';
      if (
        isWrapper &&
        grandparent &&
        grandparent.type === 'VariableDeclarator' &&
        grandparent.id &&
        grandparent.id.type === 'Identifier' &&
        HOT_FUNCTION_NAMES.has(grandparent.id.name)
      ) {
        return grandparent.id.name;
      }
    }
  }
  return null;
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'disallow recording metrics inside per-chunk or per-frame hot-path callbacks',
    },
    schema: [],
    messages: {
      noPerChunkMetric:
        'Do not call metric recording helpers inside hot-path streaming/frame functions (appendChunk, appendToken, deliverTokens, handleDelta, onChunk, onDelta, onFrame, onToken, tick, requestAnimationFrame).',
    },
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode();
    const aliasedBareCalls = new Set();
    const metricsNamespaces = new Set(['metrics']);

    function isPerChunkMetricCall(node) {
      const callee = unwrapExpression(node.callee);
      if (!callee) return false;
      if (callee.type === 'Identifier') {
        return BARE_METRIC_CALLS.has(callee.name) || aliasedBareCalls.has(callee.name);
      }
      if (callee.type === 'MemberExpression') {
        const propName = getPropertyName(callee);
        if (!propName) return false;
        if (propName === 'setTurnMetrics') return true;
        const obj = unwrapExpression(callee.object);
        if (propName === 'recordMetric' && obj) {
          if (obj.type === 'Identifier' && obj.name === 'perfTracker') return true;
          if (obj.type === 'MemberExpression' && getPropertyName(obj) === 'perfTracker') return true;
        }
        if (METRICS_MODULE_METHODS.has(propName) && obj && obj.type === 'Identifier' && metricsNamespaces.has(obj.name)) {
          return true;
        }
      }
      return false;
    }

    return {
      ImportDeclaration(node) {
        if (!node.source || typeof node.source.value !== 'string') return;
        if (!METRICS_SOURCE_RE.test(node.source.value)) return;
        for (const spec of node.specifiers || []) {
          if (spec.type === 'ImportSpecifier' && spec.imported && spec.local) {
            if (BARE_METRIC_CALLS.has(spec.imported.name)) {
              aliasedBareCalls.add(spec.local.name);
            }
          } else if (spec.type === 'ImportNamespaceSpecifier' && spec.local) {
            metricsNamespaces.add(spec.local.name);
          }
        }
      },
      CallExpression(node) {
        if (!isPerChunkMetricCall(node)) return;
        const ancestors = sourceCode.getAncestors ? sourceCode.getAncestors(node) : [];
        for (let i = ancestors.length - 1; i >= 0; i--) {
          const anc = ancestors[i];
          if (
            anc.type === 'FunctionDeclaration' ||
            anc.type === 'FunctionExpression' ||
            anc.type === 'ArrowFunctionExpression'
          ) {
            const parent = i > 0 ? ancestors[i - 1] : null;
            const grandparent = i > 1 ? ancestors[i - 2] : null;
            if (isRequestAnimationFrameCallback(anc, parent)) {
              context.report({ node, messageId: 'noPerChunkMetric' });
              return;
            }
            const fnName = resolveFunctionName(anc, parent, grandparent);
            if (fnName && HOT_FUNCTION_NAMES.has(fnName)) {
              context.report({ node, messageId: 'noPerChunkMetric' });
              return;
            }
          }
        }
      },
    };
  },
};
