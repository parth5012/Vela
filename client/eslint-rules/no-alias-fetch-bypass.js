'use strict';

const ALLOWLIST_PATTERNS = [
  /(?:^|\/)utils\/sse\.[jt]s$/,
  /(?:^|\/)utils\/fetchWithTimeout\.[jt]s$/,
];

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
  return null;
}

function isLocallyShadowed(identifierNode, sourceCode, fallbackNode) {
  let scope = sourceCode.getScope ? sourceCode.getScope(fallbackNode || identifierNode) : null;
  while (scope) {
    if (scope.type !== 'global' && scope.set && scope.set.has('fetch')) {
      return true;
    }
    scope = scope.upper;
  }
  return false;
}

function isGlobalHolder(node) {
  const expr = unwrapExpression(node);
  return Boolean(expr && expr.type === 'Identifier' && GLOBAL_HOLDERS.has(expr.name));
}

function containsFetchReference(node, sourceCode) {
  const expr = unwrapExpression(node);
  if (!expr) return false;
  if (expr.type === 'Identifier' && expr.name === 'fetch') {
    return !isLocallyShadowed(expr, sourceCode, expr);
  }
  if (expr.type === 'MemberExpression') {
    return isGlobalHolder(expr.object) && getPropertyName(expr) === 'fetch';
  }
  if (expr.type === 'CallExpression') {
    const callee = unwrapExpression(expr.callee);
    if (callee && callee.type === 'MemberExpression' && getPropertyName(callee) === 'bind') {
      return containsFetchReference(callee.object, sourceCode);
    }
    return false;
  }
  if (expr.type === 'SequenceExpression' && expr.expressions.length > 0) {
    return containsFetchReference(expr.expressions[expr.expressions.length - 1], sourceCode);
  }
  if (expr.type === 'LogicalExpression' && (expr.operator === '||' || expr.operator === '??')) {
    return (
      containsFetchReference(expr.left, sourceCode) ||
      containsFetchReference(expr.right, sourceCode)
    );
  }
  if (expr.type === 'ConditionalExpression') {
    return (
      containsFetchReference(expr.consequent, sourceCode) ||
      containsFetchReference(expr.alternate, sourceCode)
    );
  }
  return false;
}

function hasDestructuredFetch(pattern) {
  if (!pattern || pattern.type !== 'ObjectPattern') return false;
  return pattern.properties.some((prop) => {
    if (prop.type !== 'Property' || prop.computed) return false;
    if (prop.key.type === 'Identifier' && prop.key.name === 'fetch') return true;
    if (prop.key.type === 'Literal' && prop.key.value === 'fetch') return true;
    return false;
  });
}

function isTypeofFetchAnnotation(idNode) {
  const ann = idNode && idNode.typeAnnotation && idNode.typeAnnotation.typeAnnotation;
  return Boolean(
    ann &&
      ann.type === 'TSTypeQuery' &&
      ann.exprName &&
      ann.exprName.type === 'Identifier' &&
      ann.exprName.name === 'fetch'
  );
}

function isSafeDiDefaultParam(assignPattern, sourceCode) {
  const parent = assignPattern.parent;
  if (
    !parent ||
    (parent.type !== 'FunctionDeclaration' &&
      parent.type !== 'FunctionExpression' &&
      parent.type !== 'ArrowFunctionExpression') ||
    !Array.isArray(parent.params) ||
    !parent.params.includes(assignPattern)
  ) {
    return false;
  }
  const left = assignPattern.left;
  if (!left || left.type !== 'Identifier') return false;
  if (!/fetch/i.test(left.name) && !isTypeofFetchAnnotation(left)) {
    return false;
  }
  const right = unwrapExpression(assignPattern.right);
  return Boolean(
    right &&
      right.type === 'Identifier' &&
      right.name === 'fetch' &&
      !isLocallyShadowed(right, sourceCode, right)
  );
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'disallow aliasing fetch or calling globalThis.fetch/window.fetch to bypass raw-fetch restrictions outside allowlisted files',
    },
    schema: [],
    messages: {
      noAliasFetchBypass:
        'Do not alias fetch to a variable; use fetchWithTimeout from utils/fetchWithTimeout.ts instead.',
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
      VariableDeclarator(node) {
        if (!node.init) return;
        if (containsFetchReference(node.init, sourceCode)) {
          context.report({ node, messageId: 'noAliasFetchBypass' });
          return;
        }
        if (hasDestructuredFetch(node.id) && isGlobalHolder(node.init)) {
          context.report({ node, messageId: 'noAliasFetchBypass' });
        }
      },
      AssignmentExpression(node) {
        if (containsFetchReference(node.right, sourceCode)) {
          context.report({ node, messageId: 'noAliasFetchBypass' });
        }
      },
      AssignmentPattern(node) {
        if (isSafeDiDefaultParam(node, sourceCode)) return;
        if (containsFetchReference(node.right, sourceCode)) {
          context.report({ node, messageId: 'noAliasFetchBypass' });
        }
      },
      Property(node) {
        if (!node.parent || node.parent.type !== 'ObjectExpression') return;
        if (containsFetchReference(node.value, sourceCode)) {
          context.report({ node, messageId: 'noAliasFetchBypass' });
        }
      },
      CallExpression(node) {
        const callee = unwrapExpression(node.callee);
        if (!callee || callee.type !== 'MemberExpression') return;
        if (isGlobalHolder(callee.object) && getPropertyName(callee) === 'fetch') {
          context.report({ node, messageId: 'noAliasFetchBypass' });
        }
      },
    };
  },
};
