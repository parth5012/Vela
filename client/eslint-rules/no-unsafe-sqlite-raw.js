'use strict';

const SQLITE_RAW_METHODS = new Set(['execSync', 'runSync', 'getAllSync', 'getFirstSync']);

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

function isTargetSqliteCall(node) {
  const callee = unwrapExpression(node.callee);
  if (!callee || callee.type !== 'MemberExpression') return false;
  const method = getPropertyName(callee);
  if (!method) return false;
  if (SQLITE_RAW_METHODS.has(method)) return true;
  if (method === 'raw') {
    const obj = unwrapExpression(callee.object);
    return Boolean(obj && obj.type === 'Identifier' && obj.name === 'sql');
  }
  return false;
}

function resolveIdentifierInit(identNode, sourceCode) {
  if (!identNode || identNode.type !== 'Identifier' || !sourceCode || !sourceCode.getScope) {
    return null;
  }
  let scope = sourceCode.getScope(identNode);
  while (scope) {
    const variable = scope.set && scope.set.get(identNode.name);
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

function isInterpolatedOrConcatSql(argNode, sourceCode, visited) {
  const expr = unwrapExpression(argNode);
  if (!expr) return false;
  if (expr.type === 'TemplateLiteral') {
    return expr.expressions.length > 0;
  }
  if (expr.type === 'BinaryExpression' && expr.operator === '+') {
    return true;
  }
  if (expr.type === 'Identifier' && !visited.has(expr.name)) {
    visited.add(expr.name);
    const init = resolveIdentifierInit(expr, sourceCode);
    if (init) {
      return isInterpolatedOrConcatSql(init, sourceCode, visited);
    }
  }
  return false;
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'disallow interpolated template literals or string concatenation in raw SQLite/Drizzle calls',
    },
    schema: [],
    messages: {
      unsafeSqliteRaw:
        'Do not interpolate or concatenate dynamic values into raw SQL ({{method}}); use parameterized bindings or Drizzle query builders.',
    },
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode();

    return {
      CallExpression(node) {
        if (!isTargetSqliteCall(node)) return;
        const firstArg = node.arguments[0];
        if (!firstArg) return;
        if (isInterpolatedOrConcatSql(firstArg, sourceCode, new Set())) {
          const callee = unwrapExpression(node.callee);
          const method = getPropertyName(callee) || 'sql';
          context.report({
            node: firstArg,
            messageId: 'unsafeSqliteRaw',
            data: { method },
          });
        }
      },
    };
  },
};
