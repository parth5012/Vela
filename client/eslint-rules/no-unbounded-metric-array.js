'use strict';

const TARGET_FILE_RE =
  /(?:^|\/)(?:utils\/(?:[^/]*metrics[^/]*|perfTracker)|store\/useTurnMetricsStore|hooks\/useTurnMetrics|db\/messageMetricsRepository)\.[jt]sx?$/i;
const EVICTION_METHODS = new Set(['shift', 'pop', 'splice']);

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

function extractTargetKey(objNode) {
  const expr = unwrapExpression(objNode);
  if (!expr) return null;
  if (expr.type === 'Identifier') {
    return { name: expr.name, isThisProp: false };
  }
  if (expr.type === 'MemberExpression') {
    const prop = getPropertyName(expr);
    if (!prop) return null;
    const base = unwrapExpression(expr.object);
    return { name: prop, isThisProp: Boolean(base && base.type === 'ThisExpression') };
  }
  return null;
}

function isNegativeOrCappedSlice(callNode) {
  const callee = unwrapExpression(callNode.callee);
  if (!callee || callee.type !== 'MemberExpression') return false;
  if (getPropertyName(callee) !== 'slice') return false;
  if (callNode.arguments.length === 0) return false;
  const firstArg = unwrapExpression(callNode.arguments[0]);
  if (!firstArg) return false;
  if (firstArg.type === 'UnaryExpression' && firstArg.operator === '-') return true;
  if (firstArg.type === 'Literal' && typeof firstArg.value === 'number' && firstArg.value < 0) return true;
  if (callNode.arguments.length >= 2) return true;
  return false;
}

function subtreeBoundsTarget(root, targetName, visitorKeys) {
  if (!root || typeof root !== 'object') return false;

  if (root.type === 'CallExpression') {
    const callee = unwrapExpression(root.callee);
    if (callee && callee.type === 'MemberExpression') {
      const method = getPropertyName(callee);
      const recvKey = extractTargetKey(callee.object);
      if (recvKey && recvKey.name === targetName) {
        if (EVICTION_METHODS.has(method)) return true;
        if (method === 'slice' && isNegativeOrCappedSlice(root)) return true;
      }
    }
  }

  if (root.type === 'MemberExpression' && getPropertyName(root) === 'length') {
    const arrKey = extractTargetKey(root.object);
    if (arrKey && arrKey.name === targetName) {
      const p = root.parent;
      if (
        p &&
        p.type === 'BinaryExpression' &&
        (p.operator === '>' || p.operator === '>=' || p.operator === '<' || p.operator === '<=' || p.operator === '===')
      ) {
        return true;
      }
    }
  }

  if (root.type === 'MemberExpression' && root.computed) {
    const arrKey = extractTargetKey(root.object);
    if (arrKey && arrKey.name === targetName) {
      const idx = unwrapExpression(root.property);
      if (idx && idx.type === 'BinaryExpression' && idx.operator === '%') return true;
    }
  }

  const keys = visitorKeys[root.type] || [];
  for (const key of keys) {
    if (key === 'typeAnnotation') continue;
    const child = root[key];
    if (Array.isArray(child)) {
      for (const item of child) {
        if (subtreeBoundsTarget(item, targetName, visitorKeys)) return true;
      }
    } else if (child && typeof child.type === 'string') {
      if (subtreeBoundsTarget(child, targetName, visitorKeys)) return true;
    }
  }
  return false;
}

function isEphemeralLocalArray(pushCallNode, targetObj, sourceCode) {
  const expr = unwrapExpression(targetObj);
  if (!expr || expr.type !== 'Identifier' || !sourceCode.getScope) return false;

  const ancestors = sourceCode.getAncestors ? sourceCode.getAncestors(pushCallNode) : [];
  let enclosingFn = null;
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const anc = ancestors[i];
    if (
      anc.type === 'FunctionDeclaration' ||
      anc.type === 'FunctionExpression' ||
      anc.type === 'ArrowFunctionExpression'
    ) {
      enclosingFn = anc;
      break;
    }
  }
  if (!enclosingFn) return false;

  let scope = sourceCode.getScope(pushCallNode);
  while (scope) {
    const variable = scope.set && scope.set.get(expr.name);
    if (variable && variable.defs && variable.defs.length > 0) {
      const def = variable.defs[0];
      if (def.type !== 'Variable') return false;
      const defStart = def.node.range ? def.node.range[0] : -1;
      const fnStart = enclosingFn.range ? enclosingFn.range[0] : -1;
      const fnEnd = enclosingFn.range ? enclosingFn.range[1] : -1;
      return defStart >= fnStart && defStart <= fnEnd;
    }
    if (scope.block === enclosingFn) break;
    scope = scope.upper;
  }
  return false;
}

function isRebuildFromSlicedInSameFn(pushCallNode, targetName, sourceCode, visitorKeys) {
  const ancestors = sourceCode.getAncestors ? sourceCode.getAncestors(pushCallNode) : [];
  let enclosingFn = null;
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const anc = ancestors[i];
    if (
      anc.type === 'FunctionDeclaration' ||
      anc.type === 'FunctionExpression' ||
      anc.type === 'ArrowFunctionExpression'
    ) {
      enclosingFn = anc;
      break;
    }
  }
  if (!enclosingFn) return false;

  let hasReset = false;
  let hasSlice = false;
  function scan(node) {
    if (!node || typeof node !== 'object') return;
    if (
      node.type === 'AssignmentExpression' &&
      node.operator === '=' &&
      unwrapExpression(node.left)?.name === targetName &&
      unwrapExpression(node.right)?.type === 'ArrayExpression' &&
      unwrapExpression(node.right).elements.length === 0
    ) {
      hasReset = true;
    }
    if (node.type === 'CallExpression' && isNegativeOrCappedSlice(node)) {
      hasSlice = true;
    }
    const keys = visitorKeys[node.type] || [];
    for (const key of keys) {
      if (key === 'typeAnnotation') continue;
      const child = node[key];
      if (Array.isArray(child)) {
        for (const item of child) scan(item);
      } else if (child && typeof child.type === 'string') {
        scan(child);
      }
    }
  }
  scan(enclosingFn.body);
  return hasReset && hasSlice;
}

function isMapInternPush(pushCallNode, ancestors, visitorKeys) {
  const forIf = [...ancestors].reverse().find((a) => a.type === 'IfStatement');
  if (!forIf) return false;
  let hasUndefinedCheck = false;
  let hasMapSet = false;
  function checkTest(node) {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'Identifier' && node.name === 'undefined') hasUndefinedCheck = true;
    for (const key of visitorKeys[node.type] || []) {
      const child = node[key];
      if (Array.isArray(child)) child.forEach(checkTest);
      else if (child && typeof child.type === 'string') checkTest(child);
    }
  }
  function checkBody(node) {
    if (!node || typeof node !== 'object') return;
    if (
      node.type === 'CallExpression' &&
      node.callee?.type === 'MemberExpression' &&
      getPropertyName(node.callee) === 'set'
    ) {
      hasMapSet = true;
    }
    for (const key of visitorKeys[node.type] || []) {
      const child = node[key];
      if (Array.isArray(child)) child.forEach(checkBody);
      else if (child && typeof child.type === 'string') checkBody(child);
    }
  }
  checkTest(forIf.test);
  checkBody(forIf.consequent);
  return hasUndefinedCheck && hasMapSet;
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'disallow unbounded array .push() in metric tracking utilities without per-array eviction or size cap',
    },
    schema: [],
    messages: {
      unboundedMetricArray:
        'Unbounded array .push() on "{{name}}" in metrics module; bound this array with .shift(), .splice(), .slice(-N), or a length cap check.',
    },
  },
  create(context) {
    const rawFilename = context.filename ?? (context.getFilename ? context.getFilename() : '');
    const normalized = rawFilename.replace(/\\/g, '/');
    if (!TARGET_FILE_RE.test(normalized)) {
      return {};
    }

    const sourceCode = context.sourceCode ?? context.getSourceCode();
    const visitorKeys = sourceCode.visitorKeys || {};
    let programNode = null;

    function isBoundedForTarget(pushCallNode, targetKey) {
      const ancestors = sourceCode.getAncestors ? sourceCode.getAncestors(pushCallNode) : [];
      if (isEphemeralLocalArray(pushCallNode, pushCallNode.callee.object, sourceCode)) {
        return true;
      }
      if (isRebuildFromSlicedInSameFn(pushCallNode, targetKey.name, sourceCode, visitorKeys)) {
        return true;
      }
      if (targetKey.isThisProp && isMapInternPush(pushCallNode, ancestors, visitorKeys)) {
        return true;
      }
      for (let i = ancestors.length - 1; i >= 0; i--) {
        const anc = ancestors[i];
        if (anc.type === 'ClassDeclaration' || anc.type === 'ClassExpression') {
          return subtreeBoundsTarget(anc, targetKey.name, visitorKeys);
        }
      }
      return programNode ? subtreeBoundsTarget(programNode, targetKey.name, visitorKeys) : false;
    }

    return {
      Program(node) {
        programNode = node;
      },
      CallExpression(node) {
        const callee = unwrapExpression(node.callee);
        if (!callee || callee.type !== 'MemberExpression') return;
        if (getPropertyName(callee) !== 'push') return;
        const targetKey = extractTargetKey(callee.object);
        if (!targetKey) return;
        if (!isBoundedForTarget(node, targetKey)) {
          context.report({
            node,
            messageId: 'unboundedMetricArray',
            data: { name: targetKey.name },
          });
        }
      },
    };
  },
};
