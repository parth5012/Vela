'use strict';

const TARGET_METHOD_NAMES = new Set(['cancel', 'abort']);
const CANCEL_FLAG_RE =
  /^(?:is|was)?(?:cancel(?:led|ed|Requested|InProgress)?|abort(?:ed|Requested|InProgress)?)$/i;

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

function resolveFunctionName(fnNode, parent) {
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
  return null;
}

function isCancelFlagAssignment(node) {
  const expr = unwrapExpression(node);
  if (!expr || expr.type !== 'AssignmentExpression' || expr.operator !== '=') return false;
  const right = unwrapExpression(expr.right);
  if (!right || right.type !== 'Literal' || right.value !== true) return false;
  const left = unwrapExpression(expr.left);
  if (!left) return false;
  if (left.type === 'Identifier') {
    return CANCEL_FLAG_RE.test(left.name);
  }
  if (left.type === 'MemberExpression') {
    const prop = getPropertyName(left);
    if (prop && CANCEL_FLAG_RE.test(prop)) return true;
    if (prop === 'current' && left.object.type === 'Identifier' && /(?:cancel|abort)/i.test(left.object.name)) {
      return true;
    }
  }
  return false;
}

function collectInFunctionBody(node, visitorKeys, awaits, flagAssigns) {
  if (!node || typeof node !== 'object') return;
  if (
    node.type === 'FunctionDeclaration' ||
    node.type === 'FunctionExpression' ||
    node.type === 'ArrowFunctionExpression'
  ) {
    return;
  }
  if (node.type === 'AwaitExpression') {
    awaits.push(node);
  } else if (node.type === 'ForOfStatement' && node.await === true) {
    awaits.push(node);
  } else if (isCancelFlagAssignment(node)) {
    flagAssigns.push(node);
  }

  const keys = visitorKeys[node.type] || [];
  for (const key of keys) {
    if (key === 'typeAnnotation') continue;
    const child = node[key];
    if (Array.isArray(child)) {
      for (const item of child) {
        collectInFunctionBody(item, visitorKeys, awaits, flagAssigns);
      }
    } else if (child && typeof child.type === 'string') {
      collectInFunctionBody(child, visitorKeys, awaits, flagAssigns);
    }
  }
}

function collectUnconditionalTopLevelFlagAssigns(bodyNode) {
  const results = [];
  if (!bodyNode || bodyNode.type !== 'BlockStatement') return results;
  for (const stmt of bodyNode.body || []) {
    if (stmt.type === 'ExpressionStatement' && isCancelFlagAssignment(stmt.expression)) {
      results.push(stmt.expression);
    }
  }
  return results;
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'require unconditional synchronous cancel/abort flag assignment before the first await in cancel() or abort()',
    },
    schema: [],
    messages: {
      cancelFlagFirst:
        'Set the synchronous cancel/abort boolean flag unconditionally at top-level before awaiting inside cancel() or abort().',
    },
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode();
    const visitorKeys = sourceCode.visitorKeys || {};

    function checkFunction(node) {
      if (!node.async) return;
      const ancestors = sourceCode.getAncestors ? sourceCode.getAncestors(node) : [];
      const parent = ancestors.length > 0 ? ancestors[ancestors.length - 1] : node.parent;
      const name = resolveFunctionName(node, parent);
      if (!name || !TARGET_METHOD_NAMES.has(name)) return;

      const awaits = [];
      const flagAssigns = [];
      collectInFunctionBody(node.body, visitorKeys, awaits, flagAssigns);
      if (flagAssigns.length === 0 || awaits.length === 0) return;

      const topLevelAssigns = collectUnconditionalTopLevelFlagAssigns(node.body);
      if (topLevelAssigns.length === 0) {
        context.report({ node: awaits[0], messageId: 'cancelFlagFirst' });
        return;
      }

      const earliestAssignStart = Math.min(...topLevelAssigns.map((n) => n.range[0]));
      for (const awaitNode of awaits) {
        if (awaitNode.range[0] < earliestAssignStart) {
          context.report({ node: awaitNode, messageId: 'cancelFlagFirst' });
        }
      }
    }

    return {
      FunctionDeclaration: checkFunction,
      FunctionExpression: checkFunction,
      ArrowFunctionExpression: checkFunction,
    };
  },
};
