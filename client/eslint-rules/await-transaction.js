'use strict';

const PROMISE_CHAIN_METHODS = new Set(['then', 'catch', 'finally']);
const PROMISE_COMBINATORS = new Set(['all', 'allSettled', 'race', 'any']);
const NON_DB_RECEIVER_RE =
  /^(?:payment|billing|checkout|stripe|wallet|order|receipt|bank|card|invoice|analytics|ledger)$/i;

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

function isWrapperType(type) {
  return (
    type === 'ChainExpression' ||
    type === 'ParenthesizedExpression' ||
    type === 'TSAsExpression' ||
    type === 'TSTypeAssertion' ||
    type === 'TSNonNullExpression' ||
    type === 'TSSatisfiesExpression'
  );
}

function isObviouslyNonDbReceiver(objNode) {
  const obj = unwrapExpression(objNode);
  if (!obj) return false;
  if (obj.type === 'Identifier') return NON_DB_RECEIVER_RE.test(obj.name);
  if (obj.type === 'MemberExpression') {
    const prop = getPropertyName(obj);
    return Boolean(prop && NON_DB_RECEIVER_RE.test(prop));
  }
  return false;
}

function isInsideForEach(callNode, sourceCode) {
  const ancestors = sourceCode.getAncestors ? sourceCode.getAncestors(callNode) : [];
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const anc = ancestors[i];
    if (anc.type === 'FunctionExpression' || anc.type === 'ArrowFunctionExpression') {
      const parent = i > 0 ? ancestors[i - 1] : null;
      if (parent && parent.type === 'CallExpression' && parent.arguments.includes(anc)) {
        const callee = unwrapExpression(parent.callee);
        if (callee && callee.type === 'MemberExpression' && getPropertyName(callee) === 'forEach') {
          return true;
        }
      }
    }
  }
  return false;
}

function isIdentifierHandled(idNode, sourceCode) {
  if (!idNode || idNode.type !== 'Identifier' || !sourceCode || !sourceCode.getScope) {
    return false;
  }
  let scope = sourceCode.getScope(idNode);
  let variable = null;
  while (scope) {
    variable = scope.set && scope.set.get(idNode.name);
    if (variable) break;
    scope = scope.upper;
  }
  if (!variable || !variable.references) return false;

  for (const ref of variable.references) {
    if (ref.isWrite()) continue;
    let cur = ref.identifier;
    let parent = cur.parent;
    while (parent && isWrapperType(parent.type)) {
      cur = parent;
      parent = cur.parent;
    }
    while (
      parent &&
      parent.type === 'MemberExpression' &&
      parent.object === cur &&
      PROMISE_CHAIN_METHODS.has(getPropertyName(parent) || '') &&
      parent.parent &&
      parent.parent.type === 'CallExpression' &&
      parent.parent.callee === parent
    ) {
      cur = parent.parent;
      parent = cur.parent;
      while (parent && isWrapperType(parent.type)) {
        cur = parent;
        parent = cur.parent;
      }
    }
    if (!parent) continue;
    if (parent.type === 'AwaitExpression' && parent.argument === cur) return true;
    if (parent.type === 'ReturnStatement' && parent.argument === cur) return true;
    if (parent.type === 'ArrowFunctionExpression' && parent.body === cur) return true;
    if (parent.type === 'ArrayExpression' && parent.elements.includes(cur)) {
      const arrParent = parent.parent;
      if (arrParent && arrParent.type === 'CallExpression') {
        const callee = unwrapExpression(arrParent.callee);
        if (
          callee &&
          callee.type === 'MemberExpression' &&
          unwrapExpression(callee.object)?.name === 'Promise' &&
          PROMISE_COMBINATORS.has(getPropertyName(callee) || '')
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

function isHandledParent(callNode, sourceCode) {
  const ancestors = sourceCode.getAncestors ? sourceCode.getAncestors(callNode) : [];
  let cur = callNode;
  let i = ancestors.length - 1;

  while (i >= 0) {
    const parent = ancestors[i];
    if (isWrapperType(parent.type)) {
      cur = parent;
      i--;
      continue;
    }
    if (
      parent.type === 'MemberExpression' &&
      parent.object === cur &&
      PROMISE_CHAIN_METHODS.has(getPropertyName(parent) || '') &&
      i > 0 &&
      ancestors[i - 1].type === 'CallExpression' &&
      ancestors[i - 1].callee === parent
    ) {
      cur = ancestors[i - 1];
      i -= 2;
      continue;
    }
    if (parent.type === 'AwaitExpression' && parent.argument === cur) return true;
    if (parent.type === 'ReturnStatement' && parent.argument === cur) return true;
    if (parent.type === 'ArrowFunctionExpression' && parent.body === cur) return true;
    if (parent.type === 'VariableDeclarator' && parent.init === cur) {
      return isIdentifierHandled(parent.id, sourceCode);
    }
    if (parent.type === 'AssignmentExpression' && parent.right === cur) {
      return isIdentifierHandled(unwrapExpression(parent.left), sourceCode);
    }
    if (parent.type === 'ArrayExpression' && parent.elements.includes(cur)) {
      const arrayParent = i > 0 ? ancestors[i - 1] : null;
      if (arrayParent && arrayParent.type === 'CallExpression') {
        const callee = unwrapExpression(arrayParent.callee);
        if (
          callee &&
          callee.type === 'MemberExpression' &&
          unwrapExpression(callee.object)?.name === 'Promise' &&
          PROMISE_COMBINATORS.has(getPropertyName(callee) || '')
        ) {
          cur = arrayParent;
          i--;
          continue;
        }
      }
    }
    return false;
  }
  return false;
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'require DB .transaction() calls to be awaited or returned, and disallow them inside .forEach()',
    },
    schema: [],
    messages: {
      awaitTransaction:
        'Await or return the Promise returned by .transaction() instead of leaving it unhandled.',
      noTransactionInForEach:
        'Do not call .transaction() inside .forEach(); use a `for ... of` loop with `await` instead.',
    },
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode();

    return {
      CallExpression(node) {
        const callee = unwrapExpression(node.callee);
        if (!callee || callee.type !== 'MemberExpression') return;
        if (getPropertyName(callee) !== 'transaction') return;
        if (isObviouslyNonDbReceiver(callee.object)) return;

        if (isInsideForEach(node, sourceCode)) {
          context.report({ node, messageId: 'noTransactionInForEach' });
          return;
        }
        if (!isHandledParent(node, sourceCode)) {
          context.report({ node, messageId: 'awaitTransaction' });
        }
      },
    };
  },
};
