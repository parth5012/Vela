'use strict';

const SAFE_LITERAL_URL_RE = /^(?:https?:\/\/|app-settings:)/i;
const SAFE_STARTSWITH_PREFIXES = new Set(['https://', 'http://', 'https:', 'http:']);
const SAFE_SCHEME_HELPER_RE = /^(?:isSafeUrl|validateUrl|isValidHttpUrl|isAllowedUrl)$/i;
const SCHEME_ALLOWLIST_RE = /^(?:ALLOWED_SCHEMES|SAFE_SCHEMES|ALLOWED_PROTOCOLS|SAFE_PROTOCOLS)$/i;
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

function getSinkArgument(node) {
  if (node.type === 'CallExpression') {
    const callee = unwrapExpression(node.callee);
    if (!callee || callee.type !== 'MemberExpression') return null;
    const obj = unwrapExpression(callee.object);
    const method = getPropertyName(callee);
    if (!obj || obj.type !== 'Identifier') return null;
    if (obj.name === 'Linking' && (method === 'openURL' || method === 'canOpenURL')) {
      return node.arguments[0] || null;
    }
    if (obj.name === 'WebBrowser' && method === 'openBrowserAsync') {
      return node.arguments[0] || null;
    }
    return null;
  }
  if (node.type === 'AssignmentExpression' && node.operator === '=') {
    const left = unwrapExpression(node.left);
    if (!left || left.type !== 'MemberExpression' || getPropertyName(left) !== 'href') {
      return null;
    }
    const locObj = unwrapExpression(left.object);
    if (!locObj) return null;
    if (locObj.type === 'Identifier' && locObj.name === 'location') {
      return node.right;
    }
    if (locObj.type === 'MemberExpression' && getPropertyName(locObj) === 'location') {
      const root = unwrapExpression(locObj.object);
      if (root && root.type === 'Identifier' && GLOBAL_HOLDERS.has(root.name)) {
        return node.right;
      }
    }
  }
  return null;
}

function getStaticSafeLiteral(node, sourceCode, visited = new Set()) {
  const expr = unwrapExpression(node);
  if (!expr) return null;
  if (expr.type === 'Literal' && typeof expr.value === 'string') {
    return expr.value;
  }
  if (expr.type === 'TemplateLiteral') {
    let acc = '';
    for (let i = 0; i < expr.quasis.length; i++) {
      acc += expr.quasis[i].value.raw;
      if (i < expr.expressions.length) {
        const sub = getStaticSafeLiteral(expr.expressions[i], sourceCode, visited);
        if (sub === null) return null;
        acc += sub;
      }
    }
    return acc;
  }
  if (expr.type === 'BinaryExpression' && expr.operator === '+') {
    const left = getStaticSafeLiteral(expr.left, sourceCode, visited);
    const right = getStaticSafeLiteral(expr.right, sourceCode, visited);
    return left !== null && right !== null ? `${left}${right}` : null;
  }
  if (expr.type === 'Identifier' && sourceCode && sourceCode.getScope) {
    let scope = sourceCode.getScope(expr);
    while (scope) {
      const variable = scope.set && scope.set.get(expr.name);
      if (variable && !visited.has(variable) && variable.defs && variable.defs.length === 1) {
        const def = variable.defs[0];
        if (def.type === 'Variable' && def.parent && def.parent.kind === 'const' && def.node.init) {
          visited.add(variable);
          return getStaticSafeLiteral(def.node.init, sourceCode, visited);
        }
        return null;
      }
      scope = scope.upper;
    }
  }
  return null;
}

function isStaticSafeUrlArg(argNode, sourceCode) {
  const lit = getStaticSafeLiteral(argNode, sourceCode);
  return lit !== null && SAFE_LITERAL_URL_RE.test(lit);
}

function collectExprNames(node, out = new Set()) {
  const expr = unwrapExpression(node);
  if (!expr) return out;
  if (expr.type === 'Identifier') {
    out.add(expr.name);
    return out;
  }
  if (expr.type === 'MemberExpression') {
    const prop = getPropertyName(expr);
    if (prop) out.add(prop);
    collectExprNames(expr.object, out);
    return out;
  }
  if (expr.type === 'CallExpression') {
    const callee = unwrapExpression(expr.callee);
    if (callee && callee.type === 'MemberExpression') {
      collectExprNames(callee.object, out);
    }
    for (const arg of expr.arguments || []) {
      collectExprNames(arg, out);
    }
  }
  return out;
}

function exprReferencesAnyName(node, targetNames) {
  if (!node || typeof node !== 'object') return false;
  const expr = unwrapExpression(node);
  if (!expr) return false;
  if (expr.type === 'Identifier') return targetNames.has(expr.name);
  if (expr.type === 'MemberExpression') {
    const prop = getPropertyName(expr);
    if (prop && targetNames.has(prop)) return true;
    return exprReferencesAnyName(expr.object, targetNames);
  }
  if (expr.type === 'NewExpression') {
    return (expr.arguments || []).some((arg) => exprReferencesAnyName(arg, targetNames));
  }
  if (expr.type === 'CallExpression') {
    const callee = unwrapExpression(expr.callee);
    if (callee && callee.type === 'MemberExpression' && exprReferencesAnyName(callee.object, targetNames)) {
      return true;
    }
    return (expr.arguments || []).some((arg) => exprReferencesAnyName(arg, targetNames));
  }
  return false;
}

function isProtocolAccess(node, targetNames, urlAliases) {
  const expr = unwrapExpression(node);
  if (!expr || expr.type !== 'MemberExpression' || getPropertyName(expr) !== 'protocol') {
    return false;
  }
  const obj = unwrapExpression(expr.object);
  if (!obj) return false;
  if (obj.type === 'Identifier' && urlAliases.has(obj.name)) return true;
  if (obj.type === 'NewExpression') {
    const callee = unwrapExpression(obj.callee);
    if (
      callee &&
      callee.type === 'Identifier' &&
      callee.name === 'URL' &&
      obj.arguments &&
      obj.arguments[0] &&
      exprReferencesAnyName(obj.arguments[0], targetNames)
    ) {
      return true;
    }
  }
  return false;
}

function isSchemeCheckAtom(node, targetNames, urlAliases, validatedVars) {
  const expr = unwrapExpression(node);
  if (!expr) return false;
  if (expr.type === 'Identifier' && validatedVars.has(expr.name)) {
    return true;
  }
  if (expr.type === 'CallExpression') {
    const callee = unwrapExpression(expr.callee);
    if (callee && callee.type === 'Identifier' && SAFE_SCHEME_HELPER_RE.test(callee.name)) {
      return (expr.arguments || []).some((arg) => exprReferencesAnyName(arg, targetNames));
    }
    if (callee && callee.type === 'MemberExpression') {
      const method = getPropertyName(callee);
      if (method === 'startsWith') {
        const arg0 = unwrapExpression(expr.arguments[0]);
        if (
          arg0 &&
          arg0.type === 'Literal' &&
          typeof arg0.value === 'string' &&
          SAFE_STARTSWITH_PREFIXES.has(arg0.value.toLowerCase())
        ) {
          return (
            exprReferencesAnyName(callee.object, targetNames) ||
            isProtocolAccess(callee.object, targetNames, urlAliases)
          );
        }
      }
      if (method === 'test') {
        const obj = unwrapExpression(callee.object);
        if (obj && obj.type === 'Literal' && obj.regex && /https?/i.test(obj.regex.pattern)) {
          return (
            (expr.arguments || []).some((arg) => exprReferencesAnyName(arg, targetNames)) ||
            (expr.arguments || []).some((arg) => isProtocolAccess(arg, targetNames, urlAliases))
          );
        }
      }
      if (method === 'includes' || method === 'has') {
        const obj = unwrapExpression(callee.object);
        const objName = obj && obj.type === 'Identifier' ? obj.name : getPropertyName(obj);
        const arg0 = expr.arguments && expr.arguments[0];
        if (
          objName &&
          SCHEME_ALLOWLIST_RE.test(objName) &&
          arg0 &&
          (exprReferencesAnyName(arg0, targetNames) || isProtocolAccess(arg0, targetNames, urlAliases))
        ) {
          return true;
        }
      }
    }
  }
  if (expr.type === 'BinaryExpression' && (expr.operator === '===' || expr.operator === '==' || expr.operator === '!==' || expr.operator === '!=')) {
    const leftProto = isProtocolAccess(expr.left, targetNames, urlAliases);
    const rightProto = isProtocolAccess(expr.right, targetNames, urlAliases);
    if (leftProto || rightProto) {
      const other = unwrapExpression(leftProto ? expr.right : expr.left);
      if (other && other.type === 'Literal' && typeof other.value === 'string') {
        return /^https?:$/i.test(other.value);
      }
    }
  }
  return false;
}

function isPositiveSchemeGuard(node, targetNames, urlAliases, validatedVars) {
  const expr = unwrapExpression(node);
  if (!expr) return false;
  if (expr.type === 'LogicalExpression') {
    if (expr.operator === '&&') {
      return (
        isPositiveSchemeGuard(expr.left, targetNames, urlAliases, validatedVars) ||
        isPositiveSchemeGuard(expr.right, targetNames, urlAliases, validatedVars)
      );
    }
    if (expr.operator === '||') {
      return (
        isPositiveSchemeGuard(expr.left, targetNames, urlAliases, validatedVars) &&
        isPositiveSchemeGuard(expr.right, targetNames, urlAliases, validatedVars)
      );
    }
  }
  if (expr.type === 'BinaryExpression' && (expr.operator === '!==' || expr.operator === '!=')) {
    return false;
  }
  return isSchemeCheckAtom(expr, targetNames, urlAliases, validatedVars);
}

function isNegatedSchemeGuard(node, targetNames, urlAliases, validatedVars) {
  const expr = unwrapExpression(node);
  if (!expr) return false;
  if (expr.type === 'UnaryExpression' && expr.operator === '!') {
    return isPositiveSchemeGuard(expr.argument, targetNames, urlAliases, validatedVars);
  }
  if (expr.type === 'BinaryExpression' && (expr.operator === '!==' || expr.operator === '!=')) {
    return isSchemeCheckAtom(expr, targetNames, urlAliases, validatedVars);
  }
  if (expr.type === 'LogicalExpression' && expr.operator === '||') {
    return (
      isNegatedSchemeGuard(expr.left, targetNames, urlAliases, validatedVars) ||
      isNegatedSchemeGuard(expr.right, targetNames, urlAliases, validatedVars)
    );
  }
  if (expr.type === 'LogicalExpression' && expr.operator === '&&') {
    return (
      isNegatedSchemeGuard(expr.left, targetNames, urlAliases, validatedVars) &&
      isNegatedSchemeGuard(expr.right, targetNames, urlAliases, validatedVars)
    );
  }
  return false;
}

function stmtAlwaysExits(stmt) {
  if (!stmt) return false;
  if (
    stmt.type === 'ReturnStatement' ||
    stmt.type === 'ThrowStatement' ||
    stmt.type === 'BreakStatement' ||
    stmt.type === 'ContinueStatement'
  ) {
    return true;
  }
  if (stmt.type === 'BlockStatement') {
    return stmt.body.some((s) => stmtAlwaysExits(s));
  }
  return false;
}

function recordDeclarationsFromStatement(stmt, targetNames, urlAliases, validatedVars) {
  if (!stmt) return;
  if (stmt.type === 'VariableDeclaration') {
    for (const decl of stmt.declarations) {
      if (!decl.id || decl.id.type !== 'Identifier' || !decl.init) continue;
      const init = unwrapExpression(decl.init);
      if (
        init &&
        init.type === 'NewExpression' &&
        unwrapExpression(init.callee)?.name === 'URL' &&
        init.arguments &&
        init.arguments[0] &&
        exprReferencesAnyName(init.arguments[0], targetNames)
      ) {
        urlAliases.add(decl.id.name);
      } else if (isPositiveSchemeGuard(init, targetNames, urlAliases, validatedVars)) {
        validatedVars.add(decl.id.name);
      }
    }
  } else if (stmt.type === 'TryStatement' && stmt.block) {
    for (const inner of stmt.block.body || []) {
      recordDeclarationsFromStatement(inner, targetNames, urlAliases, validatedVars);
    }
  }
}

function hasEnclosingOrEarlyExitGuard(sinkNode, argNode, sourceCode) {
  const targetNames = collectExprNames(argNode);
  if (targetNames.size === 0) return false;

  const ancestors = sourceCode.getAncestors ? sourceCode.getAncestors(sinkNode) : [];
  let fnIdx = -1;
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const anc = ancestors[i];
    if (
      anc.type === 'FunctionDeclaration' ||
      anc.type === 'FunctionExpression' ||
      anc.type === 'ArrowFunctionExpression'
    ) {
      fnIdx = i;
      break;
    }
  }

  const startIdx = fnIdx >= 0 ? fnIdx + 1 : 0;
  const chain = [...ancestors.slice(startIdx), sinkNode];
  const urlAliases = new Set();
  const validatedVars = new Set();

  for (let i = 0; i < chain.length - 1; i++) {
    const parent = chain[i];
    const child = chain[i + 1];

    if (parent.type === 'BlockStatement' || parent.type === 'Program') {
      const idx = parent.body.indexOf(child);
      for (let j = 0; j < idx; j++) {
        const prev = parent.body[j];
        recordDeclarationsFromStatement(prev, targetNames, urlAliases, validatedVars);
        if (
          prev &&
          prev.type === 'IfStatement' &&
          stmtAlwaysExits(prev.consequent) &&
          isNegatedSchemeGuard(prev.test, targetNames, urlAliases, validatedVars)
        ) {
          return true;
        }
        if (prev && prev.type === 'TryStatement' && prev.block && stmtAlwaysExits(prev.handler?.body)) {
          for (const inner of prev.block.body || []) {
            if (
              inner.type === 'IfStatement' &&
              stmtAlwaysExits(inner.consequent) &&
              isNegatedSchemeGuard(inner.test, targetNames, urlAliases, validatedVars)
            ) {
              return true;
            }
          }
        }
      }
    }

    if (parent.type === 'IfStatement') {
      if (child === parent.consequent && isPositiveSchemeGuard(parent.test, targetNames, urlAliases, validatedVars)) {
        return true;
      }
      if (child === parent.alternate && isNegatedSchemeGuard(parent.test, targetNames, urlAliases, validatedVars)) {
        return true;
      }
    }

    if (parent.type === 'LogicalExpression') {
      if (
        parent.operator === '&&' &&
        child === parent.right &&
        isPositiveSchemeGuard(parent.left, targetNames, urlAliases, validatedVars)
      ) {
        return true;
      }
      if (
        parent.operator === '||' &&
        child === parent.right &&
        isNegatedSchemeGuard(parent.left, targetNames, urlAliases, validatedVars)
      ) {
        return true;
      }
    }

    if (parent.type === 'ConditionalExpression') {
      if (child === parent.consequent && isPositiveSchemeGuard(parent.test, targetNames, urlAliases, validatedVars)) {
        return true;
      }
      if (child === parent.alternate && isNegatedSchemeGuard(parent.test, targetNames, urlAliases, validatedVars)) {
        return true;
      }
    }
  }

  return false;
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'require a URL scheme check before Linking.openURL(), Linking.canOpenURL(), WebBrowser.openBrowserAsync(), or window.location.href assignment',
    },
    schema: [],
    messages: {
      unvalidatedLinking:
        'Validate the URL scheme (e.g. new URL(url).protocol === "https:", .startsWith("https://"), ALLOWED_SCHEMES, or isSafeUrl) before opening an external URL.',
    },
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode();

    function checkSink(node) {
      const arg = getSinkArgument(node);
      if (!arg) return;
      if (isStaticSafeUrlArg(arg, sourceCode)) return;
      if (!hasEnclosingOrEarlyExitGuard(node, arg, sourceCode)) {
        context.report({ node, messageId: 'unvalidatedLinking' });
      }
    }

    return {
      CallExpression: checkSink,
      AssignmentExpression: checkSink,
    };
  },
};
