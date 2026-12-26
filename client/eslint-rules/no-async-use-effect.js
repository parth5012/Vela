'use strict';

const EFFECT_HOOKS = new Set(['useEffect', 'useLayoutEffect']);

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
  if (!member.computed && member.property && member.property.type === 'Identifier') {
    return member.property.name;
  }
  if (member.computed && member.property && member.property.type === 'Literal' && typeof member.property.value === 'string') {
    return member.property.value;
  }
  return null;
}

function getEffectHookName(node) {
  const callee = unwrapExpression(node.callee);
  if (!callee) return null;
  if (callee.type === 'Identifier' && EFFECT_HOOKS.has(callee.name)) {
    return callee.name;
  }
  if (callee.type === 'MemberExpression') {
    const obj = unwrapExpression(callee.object);
    const prop = getPropertyName(callee);
    if (obj && obj.type === 'Identifier' && obj.name === 'React' && prop && EFFECT_HOOKS.has(prop)) {
      return prop;
    }
  }
  return null;
}

const WRAPPER_HOOKS = new Set(['useCallback', 'useMemo']);

function resolveAsyncFunction(node, sourceCode, depth = 0) {
  if (depth > 3) return null;
  const cb = unwrapExpression(node);
  if (!cb) return null;
  if (
    (cb.type === 'ArrowFunctionExpression' || cb.type === 'FunctionExpression') &&
    cb.async === true
  ) {
    return cb;
  }
  if (cb.type === 'CallExpression') {
    const callee = unwrapExpression(cb.callee);
    const name =
      callee && callee.type === 'Identifier'
        ? callee.name
        : callee && callee.type === 'MemberExpression'
          ? getPropertyName(callee)
          : null;
    if (name && WRAPPER_HOOKS.has(name) && cb.arguments.length > 0) {
      return resolveAsyncFunction(cb.arguments[0], sourceCode, depth + 1);
    }
    return null;
  }
  if (cb.type === 'Identifier' && sourceCode && sourceCode.getScope) {
    let scope = sourceCode.getScope(cb);
    while (scope) {
      const variable = scope.set && scope.set.get(cb.name);
      if (variable) {
        for (const def of variable.defs || []) {
          if (def.type === 'Variable' && def.node && def.node.init) {
            return resolveAsyncFunction(def.node.init, sourceCode, depth + 1);
          }
          if (def.type === 'FunctionName' && def.node && def.node.async === true) {
            return def.node;
          }
        }
        return null;
      }
      scope = scope.upper;
    }
  }
  return null;
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'disallow passing an async function directly to useEffect or useLayoutEffect',
    },
    schema: [],
    messages: {
      noAsyncUseEffect:
        'Do not pass an async function directly to {{hook}}; define and invoke an async helper inside the effect and return a synchronous cleanup function if needed.',
    },
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode();
    return {
      CallExpression(node) {
        const hookName = getEffectHookName(node);
        if (!hookName) return;
        const cb = resolveAsyncFunction(node.arguments[0], sourceCode);
        if (cb) {
          context.report({
            node: cb,
            messageId: 'noAsyncUseEffect',
            data: { hook: hookName },
          });
        }
      },
    };
  },
};
