'use strict';

const GLOBAL_HOLDERS = new Set(['globalThis', 'window', 'self', 'global']);

function unwrapExpression(node) {
  let cur = node;
  while (cur) {
    if (cur.type === 'ChainExpression') {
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

function isTargetFetchCall(node) {
  const callee = unwrapExpression(node.callee);
  if (!callee) return false;
  if (callee.type === 'Identifier') {
    return callee.name === 'fetch' || callee.name === 'fetchWithTimeout';
  }
  if (callee.type === 'MemberExpression') {
    const obj = unwrapExpression(callee.object);
    return Boolean(obj && obj.type === 'Identifier' && GLOBAL_HOLDERS.has(obj.name) && getPropertyName(callee) === 'fetch');
  }
  return false;
}

function typeHasAbortSignalMember(t) {
  if (!t) return false;
  if (t.type === 'TSTypeReference' && t.typeName.type === 'Identifier' && t.typeName.name === 'AbortSignal') {
    return true;
  }
  if (t.type === 'TSTypeLiteral' && Array.isArray(t.members)) {
    return t.members.some(
      (m) =>
        m.type === 'TSPropertySignature' &&
        !m.computed &&
        m.key &&
        ((m.key.type === 'Identifier' && m.key.name === 'signal') ||
          (m.key.type === 'Literal' && m.key.value === 'signal'))
    );
  }
  if (t.type === 'TSUnionType') {
    return t.types.some(typeHasAbortSignalMember);
  }
  return false;
}

function typeAnnotationIsAbortSignal(typeAnnNode) {
  if (!typeAnnNode || !typeAnnNode.typeAnnotation) return false;
  return typeHasAbortSignalMember(typeAnnNode.typeAnnotation);
}

function paramHasSignal(param) {
  if (!param) return false;
  if (param.type === 'Identifier') {
    return param.name === 'signal' || typeAnnotationIsAbortSignal(param.typeAnnotation);
  }
  if (param.type === 'AssignmentPattern') {
    return paramHasSignal(param.left);
  }
  if (param.type === 'ObjectPattern') {
    if (param.properties.some((prop) => {
      if (prop.type !== 'Property' || prop.computed) return false;
      return (prop.key.type === 'Identifier' && prop.key.name === 'signal') ||
        (prop.key.type === 'Literal' && prop.key.value === 'signal');
    })) {
      return true;
    }
  }
  return false;
}

function findEnclosingSignalFunction(node, sourceCode) {
  const ancestors = sourceCode.getAncestors ? sourceCode.getAncestors(node) : [];
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const anc = ancestors[i];
    if (
      anc.type === 'FunctionDeclaration' ||
      anc.type === 'FunctionExpression' ||
      anc.type === 'ArrowFunctionExpression'
    ) {
      if (anc.params && anc.params.some(paramHasSignal)) {
        return anc;
      }
    }
  }
  return null;
}

function exprContainsSignalObject(node) {
  const expr = unwrapExpression(node);
  if (!expr) return false;
  if (expr.type === 'ObjectExpression') return objectHasSignalProperty(expr);
  if (expr.type === 'ConditionalExpression') {
    return exprContainsSignalObject(expr.consequent) || exprContainsSignalObject(expr.alternate);
  }
  if (expr.type === 'LogicalExpression') {
    return exprContainsSignalObject(expr.left) || exprContainsSignalObject(expr.right);
  }
  return false;
}

function objectHasSignalProperty(objExpr) {
  return objExpr.properties.some((prop) => {
    if (prop.type === 'SpreadElement') {
      return exprContainsSignalObject(prop.argument);
    }
    if (prop.type !== 'Property' || prop.computed) return false;
    return (
      (prop.key.type === 'Identifier' && prop.key.name === 'signal') ||
      (prop.key.type === 'Literal' && prop.key.value === 'signal')
    );
  });
}

function hasSignalMemberAssignment(root, varName, visitorKeys) {
  if (!root || typeof root !== 'object') return false;
  if (
    root.type === 'AssignmentExpression' &&
    root.left.type === 'MemberExpression' &&
    root.left.object.type === 'Identifier' &&
    root.left.object.name === varName &&
    getPropertyName(root.left) === 'signal'
  ) {
    return true;
  }
  const keys = visitorKeys[root.type] || [];
  for (const key of keys) {
    if (key === 'typeAnnotation') continue;
    const child = root[key];
    if (Array.isArray(child)) {
      for (const item of child) {
        if (hasSignalMemberAssignment(item, varName, visitorKeys)) return true;
      }
    } else if (child && typeof child.type === 'string') {
      if (hasSignalMemberAssignment(child, varName, visitorKeys)) return true;
    }
  }
  return false;
}

function optionsPassesSignal(optionsArg, sourceCode, enclosingFn, visitorKeys) {
  const expr = unwrapExpression(optionsArg);
  if (!expr) return false;
  if (expr.type === 'ObjectExpression') {
    return objectHasSignalProperty(expr);
  }
  if (expr.type === 'Identifier' && sourceCode.getScope) {
    let scope = sourceCode.getScope(expr);
    while (scope) {
      const variable = scope.set && scope.set.get(expr.name);
      if (variable && variable.defs && variable.defs.length === 1 && variable.defs[0].type === 'Variable') {
        const init = variable.defs[0].node.init ? unwrapExpression(variable.defs[0].node.init) : null;
        if (init && init.type === 'ObjectExpression' && objectHasSignalProperty(init)) {
          return true;
        }
        if (enclosingFn && hasSignalMemberAssignment(enclosingFn.body, expr.name, visitorKeys)) {
          return true;
        }
        return false;
      }
      if (scope.block === enclosingFn) break;
      scope = scope.upper;
    }
  }
  return false;
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'require forwarding signal in fetch/fetchWithTimeout options when enclosing function accepts an AbortSignal',
    },
    schema: [],
    messages: {
      requireSignalForward:
        'Forward `signal` in the options object passed to fetch/fetchWithTimeout inside a cancellable function.',
    },
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode();
    const visitorKeys = sourceCode.visitorKeys || {};

    return {
      CallExpression(node) {
        if (!isTargetFetchCall(node)) return;
        const enclosingSignalFn = findEnclosingSignalFunction(node, sourceCode);
        if (!enclosingSignalFn) return;
        const optionsArg = node.arguments[1];
        if (!optionsArg || !optionsPassesSignal(optionsArg, sourceCode, enclosingSignalFn, visitorKeys)) {
          context.report({ node, messageId: 'requireSignalForward' });
        }
      },
    };
  },
};
