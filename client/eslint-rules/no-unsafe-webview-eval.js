'use strict';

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

function getJsxTagName(openingElement) {
  if (!openingElement || !openingElement.name) return null;
  if (openingElement.name.type === 'JSXIdentifier') {
    return openingElement.name.name;
  }
  if (openingElement.name.type === 'JSXMemberExpression' && openingElement.name.property) {
    return openingElement.name.property.name;
  }
  return null;
}

function isInjectJavaScriptCall(node) {
  const callee = unwrapExpression(node.callee);
  if (!callee) return false;
  if (callee.type === 'Identifier' && callee.name === 'injectJavaScript') return true;
  if (callee.type === 'MemberExpression' && getPropertyName(callee) === 'injectJavaScript') return true;
  return false;
}

function isDirectEvalCall(node) {
  const callee = unwrapExpression(node.callee);
  if (!callee) return false;
  if (callee.type === 'Identifier' && callee.name === 'eval') return true;
  if (callee.type === 'MemberExpression' && getPropertyName(callee) === 'eval') {
    const obj = unwrapExpression(callee.object);
    return Boolean(
      obj &&
        obj.type === 'Identifier' &&
        (obj.name === 'window' || obj.name === 'globalThis' || obj.name === 'self' || obj.name === 'global')
    );
  }
  return false;
}

function isJsonStringifyCall(node) {
  const expr = unwrapExpression(node);
  if (!expr || expr.type !== 'CallExpression') return false;
  const callee = unwrapExpression(expr.callee);
  if (!callee || callee.type !== 'MemberExpression') return false;
  const obj = unwrapExpression(callee.object);
  return Boolean(obj && obj.type === 'Identifier' && obj.name === 'JSON' && getPropertyName(callee) === 'stringify');
}

function resolveVariable(identNode, sourceCode) {
  if (!identNode || identNode.type !== 'Identifier' || !sourceCode || !sourceCode.getScope) {
    return null;
  }
  let scope = sourceCode.getScope(identNode);
  while (scope) {
    const variable = scope.set && scope.set.get(identNode.name);
    if (variable) return variable;
    scope = scope.upper;
  }
  return null;
}

function isExportedDeclaration(fnNode, sourceCode) {
  const ancestors = sourceCode.getAncestors ? sourceCode.getAncestors(fnNode) : [];
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const anc = ancestors[i];
    if (anc.type === 'ExportNamedDeclaration' || anc.type === 'ExportDefaultDeclaration') {
      return true;
    }
    if (anc.type === 'Program') break;
  }
  return false;
}

function collectReturnExpressions(fnNode, visitorKeys) {
  if (!fnNode || !fnNode.body) return [];
  if (fnNode.body.type !== 'BlockStatement') {
    return [fnNode.body];
  }
  const returns = [];
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (
      node !== fnNode.body &&
      (node.type === 'FunctionDeclaration' ||
        node.type === 'FunctionExpression' ||
        node.type === 'ArrowFunctionExpression')
    ) {
      return;
    }
    if (node.type === 'ReturnStatement') {
      if (node.argument) returns.push(node.argument);
      return;
    }
    const keys = visitorKeys[node.type] || [];
    for (const key of keys) {
      if (key === 'typeAnnotation') continue;
      const child = node[key];
      if (Array.isArray(child)) {
        for (const item of child) visit(item);
      } else if (child && typeof child.type === 'string') {
        visit(child);
      }
    }
  }
  visit(fnNode.body);
  return returns;
}

function getFunctionNodeFromVar(variable) {
  if (!variable || !variable.defs || variable.defs.length !== 1) return null;
  const def = variable.defs[0];
  if (def.type === 'FunctionName') return def.node;
  if (def.type === 'Variable' && def.node && def.node.init) {
    const init = unwrapExpression(def.node.init);
    if (
      init &&
      (init.type === 'FunctionExpression' || init.type === 'ArrowFunctionExpression')
    ) {
      return init;
    }
  }
  return null;
}

function isStaticLiteralExpr(node) {
  const expr = unwrapExpression(node);
  if (!expr) return false;
  if (expr.type === 'Literal') return true;
  if (expr.type === 'TemplateLiteral' && expr.expressions.length === 0) return true;
  return false;
}

function endsWithEvalCall(staticText) {
  return /\b(?:eval|Function)\s*\(\s*$/.test(staticText);
}

function flattenPlusOperands(node, out) {
  const expr = unwrapExpression(node);
  if (!expr) return;
  if (expr.type === 'BinaryExpression' && expr.operator === '+') {
    flattenPlusOperands(expr.left, out);
    flattenPlusOperands(expr.right, out);
    return;
  }
  out.push(expr);
}

function isSafeHelperParameter(variable, sourceCode, visitorKeys, visited) {
  const def = variable.defs[0];
  const fnNode = def.node;
  if (!fnNode || isExportedDeclaration(fnNode, sourceCode)) return false;

  const paramIndex = fnNode.params ? fnNode.params.indexOf(def.name) : -1;
  if (paramIndex < 0) return false;

  let fnVar = null;
  if (fnNode.id && fnNode.id.type === 'Identifier') {
    fnVar = resolveVariable(fnNode.id, sourceCode);
  } else if (
    fnNode.parent &&
    fnNode.parent.type === 'VariableDeclarator' &&
    fnNode.parent.id &&
    fnNode.parent.id.type === 'Identifier'
  ) {
    fnVar = resolveVariable(fnNode.parent.id, sourceCode);
  }
  if (!fnVar || !fnVar.references) return false;

  const callArgs = [];
  for (const ref of fnVar.references) {
    if (!ref.isRead()) continue;
    const id = ref.identifier;
    const call = id.parent;
    if (!call || call.type !== 'CallExpression' || unwrapExpression(call.callee) !== id) {
      return false;
    }
    if (!call.arguments || call.arguments.length <= paramIndex) return false;
    callArgs.push(call.arguments[paramIndex]);
  }
  if (callArgs.length === 0) return false;
  return callArgs.every((arg) => isSafeScriptExpr(arg, sourceCode, visitorKeys, new Set(visited), false));
}

function isSafeInterpolatedExpr(node, sourceCode, visitorKeys, visited) {
  const expr = unwrapExpression(node);
  if (!expr) return false;
  if (isJsonStringifyCall(expr)) return true;
  return isSafeScriptExpr(expr, sourceCode, visitorKeys, new Set(visited), true);
}

function isSafeTemplateLiteral(tpl, sourceCode, visitorKeys, visited) {
  if (tpl.expressions.length === 0) return true;
  let runningText = '';
  for (let i = 0; i < tpl.expressions.length; i++) {
    runningText += tpl.quasis[i].value.raw;
    const expr = tpl.expressions[i];
    if (endsWithEvalCall(runningText) && !isStaticLiteralExpr(expr)) {
      return false;
    }
    if (!isSafeInterpolatedExpr(expr, sourceCode, visitorKeys, visited)) {
      return false;
    }
  }
  return true;
}

function isSafeConcatExpr(node, sourceCode, visitorKeys, visited) {
  const operands = [];
  flattenPlusOperands(node, operands);
  if (operands.length < 2) return false;
  let prevStatic = '';
  for (const op of operands) {
    if (op.type === 'Literal' && typeof op.value === 'string') {
      prevStatic += op.value;
      continue;
    }
    if (op.type === 'TemplateLiteral' && op.expressions.length === 0) {
      prevStatic += op.quasis.map((q) => q.value.raw).join('');
      continue;
    }
    if (endsWithEvalCall(prevStatic) && !isStaticLiteralExpr(op)) {
      return false;
    }
    if (!isSafeInterpolatedExpr(op, sourceCode, visitorKeys, visited)) {
      return false;
    }
    prevStatic = '';
  }
  return true;
}

function isSafeScriptExpr(argNode, sourceCode, visitorKeys, visited, allowJsonStringify) {
  const expr = unwrapExpression(argNode);
  if (!expr) return false;
  if (expr.type === 'Literal') return true;
  if (allowJsonStringify && isJsonStringifyCall(expr)) return true;
  if (expr.type === 'TemplateLiteral') {
    return isSafeTemplateLiteral(expr, sourceCode, visitorKeys, visited);
  }
  if (expr.type === 'BinaryExpression' && expr.operator === '+') {
    return isSafeConcatExpr(expr, sourceCode, visitorKeys, visited);
  }
  if (expr.type === 'Identifier') {
    const variable = resolveVariable(expr, sourceCode);
    if (!variable || visited.has(variable)) return false;
    if (variable.defs && variable.defs.length === 1) {
      const def = variable.defs[0];
      if (def.type === 'Variable' && def.node && def.node.init) {
        const hasOtherWrites = variable.references.some(
          (r) => r.isWrite() && r.identifier !== def.name
        );
        if (!hasOtherWrites) {
          const nextVisited = new Set(visited);
          nextVisited.add(variable);
          return isSafeScriptExpr(def.node.init, sourceCode, visitorKeys, nextVisited, allowJsonStringify);
        }
      }
      if (def.type === 'Parameter') {
        const nextVisited = new Set(visited);
        nextVisited.add(variable);
        return isSafeHelperParameter(variable, sourceCode, visitorKeys, nextVisited);
      }
    }
    return false;
  }
  if (expr.type === 'CallExpression') {
    const callee = unwrapExpression(expr.callee);
    if (callee && callee.type === 'Identifier') {
      const fnVar = resolveVariable(callee, sourceCode);
      if (!fnVar || visited.has(fnVar)) return false;
      const fnNode = getFunctionNodeFromVar(fnVar);
      if (!fnNode) return false;
      const nextVisited = new Set(visited);
      nextVisited.add(fnVar);
      const returns = collectReturnExpressions(fnNode, visitorKeys);
      if (returns.length === 0) return false;
      return returns.every((ret) => isSafeScriptExpr(ret, sourceCode, visitorKeys, new Set(nextVisited), allowJsonStringify));
    }
    return false;
  }
  return false;
}

const INJECTED_JS_PROPS = new Set(['injectedJavaScript', 'injectedJavaScriptBeforeContentLoaded']);

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'disallow unescaped template interpolation, concatenation, unverified dynamic scripts, or nested eval inside WebView injection',
    },
    schema: [],
    messages: {
      unsafeWebviewEval:
        'Pass only statically safe literals or JSON.stringify()-escaped template/concat strings (never eval() or dynamic variables) to injectJavaScript() / WebView injectedJavaScript.',
    },
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode();
    const visitorKeys = sourceCode.visitorKeys || {};

    return {
      CallExpression(node) {
        if (isInjectJavaScriptCall(node)) {
          const firstArg = node.arguments[0];
          if (!firstArg) return;
          if (!isSafeScriptExpr(firstArg, sourceCode, visitorKeys, new Set(), false)) {
            context.report({ node: firstArg, messageId: 'unsafeWebviewEval' });
          }
          return;
        }
        if (isDirectEvalCall(node)) {
          const firstArg = node.arguments[0];
          if (!firstArg) return;
          if (!isStaticLiteralExpr(firstArg)) {
            context.report({ node: firstArg, messageId: 'unsafeWebviewEval' });
          }
        }
      },
      JSXAttribute(node) {
        if (!node.name || node.name.type !== 'JSXIdentifier') return;
        if (!INJECTED_JS_PROPS.has(node.name.name)) return;
        if (!node.parent || node.parent.type !== 'JSXOpeningElement') return;
        if (getJsxTagName(node.parent) !== 'WebView') return;
        if (!node.value || node.value.type !== 'JSXExpressionContainer') return;
        const expr = node.value.expression;
        if (!expr || expr.type === 'JSXEmptyExpression') return;
        if (!isSafeScriptExpr(expr, sourceCode, visitorKeys, new Set(), false)) {
          context.report({ node: node.value, messageId: 'unsafeWebviewEval' });
        }
      },
    };
  },
};
