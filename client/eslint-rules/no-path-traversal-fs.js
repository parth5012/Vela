'use strict';

const FS_SAFE_DIR_PROPS = new Set(['documentDirectory', 'cacheDirectory', 'bundleDirectory']);
const SAFE_MODEL_FORMAT_TYPES = new Set(['SupportedModelFormat']);
const PATH_ARG_INDEX_BY_METHOD = new Map([
  ['downloadAsync', [1]],
  ['createDownloadResumable', [1]],
]);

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

function isFileSystemSafeDirExpr(node) {
  const expr = unwrapExpression(node);
  if (!expr || expr.type !== 'MemberExpression') return false;
  const obj = unwrapExpression(expr.object);
  const prop = getPropertyName(expr);
  return Boolean(
    obj &&
      obj.type === 'Identifier' &&
      (obj.name === 'FileSystem' || obj.name === 'fs') &&
      prop &&
      FS_SAFE_DIR_PROPS.has(prop)
  );
}

function resolveVariableInScope(idNode, sourceCode) {
  if (!sourceCode || !sourceCode.getScope) return null;
  let scope = sourceCode.getScope(idNode);
  while (scope) {
    const variable = scope.set && scope.set.get(idNode.name);
    if (variable) return variable;
    scope = scope.upper;
  }
  return null;
}

function hasSafeTypeAnnotation(idNode, sourceCode) {
  const variable = resolveVariableInScope(idNode, sourceCode);
  if (!variable || !variable.defs || variable.defs.length === 0) return false;
  for (const def of variable.defs) {
    const target = def.name || def.node;
    const ann = target && target.typeAnnotation && target.typeAnnotation.typeAnnotation;
    if (
      ann &&
      ann.type === 'TSTypeReference' &&
      ann.typeName &&
      ann.typeName.type === 'Identifier' &&
      SAFE_MODEL_FORMAT_TYPES.has(ann.typeName.name)
    ) {
      return true;
    }
  }
  return false;
}

function isNumericOrTimestampCall(callNode) {
  const callee = unwrapExpression(callNode.callee);
  if (!callee) return false;
  if (callee.type === 'Identifier') {
    return (
      callee.name === 'nowMs' ||
      callee.name === 'Number' ||
      callee.name === 'parseInt' ||
      callee.name === 'parseFloat'
    );
  }
  if (callee.type === 'MemberExpression') {
    const prop = getPropertyName(callee);
    const obj = unwrapExpression(callee.object);
    if (obj && obj.type === 'Identifier') {
      if (obj.name === 'Date' && (prop === 'now' || prop === 'UTC')) return true;
      if (obj.name === 'Math') return true;
    }
    if (prop === 'getTime' || prop === 'toISOString') return true;
    if ((prop === 'slice' || prop === 'substring') && obj && obj.type === 'CallExpression') {
      return isNumericOrTimestampCall(obj);
    }
    if (prop === 'toString' && obj && obj.type === 'CallExpression') {
      const innerCallee = unwrapExpression(obj.callee);
      if (innerCallee && innerCallee.type === 'MemberExpression' && getPropertyName(innerCallee) === 'random') {
        return true;
      }
    }
    if ((prop === 'slice' || prop === 'substring') && obj && obj.type === 'CallExpression') {
      const innerCallee = unwrapExpression(obj.callee);
      if (innerCallee && innerCallee.type === 'MemberExpression' && getPropertyName(innerCallee) === 'toString') {
        return true;
      }
    }
  }
  return false;
}

function isSafeNumericExpr(node) {
  const expr = unwrapExpression(node);
  if (!expr) return false;
  if (expr.type === 'Literal' && (typeof expr.value === 'number' || typeof expr.value === 'boolean')) {
    return true;
  }
  if (expr.type === 'CallExpression') {
    return isNumericOrTimestampCall(expr);
  }
  if (expr.type === 'UnaryExpression' && (expr.operator === '+' || expr.operator === '-')) {
    return isSafeNumericExpr(expr.argument);
  }
  if (expr.type === 'BinaryExpression' && ['+', '-', '*', '/', '%'].includes(expr.operator)) {
    return isSafeNumericExpr(expr.left) && isSafeNumericExpr(expr.right);
  }
  return false;
}

function isSplitPopSanitizer(callNode) {
  const callee = unwrapExpression(callNode.callee);
  if (!callee || callee.type !== 'MemberExpression' || getPropertyName(callee) !== 'pop') return false;
  const recv = unwrapExpression(callee.object);
  if (!recv || recv.type !== 'CallExpression') return false;
  const recvCallee = unwrapExpression(recv.callee);
  return Boolean(recvCallee && recvCallee.type === 'MemberExpression' && getPropertyName(recvCallee) === 'split');
}

function isSafeReplaceRegex(regex) {
  if (!regex || typeof regex.pattern !== 'string') return false;
  const p = regex.pattern;
  if (p.includes('\\.\\.')) return true;
  const negClassMatch = /^\[\^([^\]]+)\]$/.exec(p);
  if (negClassMatch) {
    const allowed = negClassMatch[1];
    return !allowed.includes('.') && !allowed.includes('/') && !allowed.includes('\\');
  }
  return false;
}

function isDirectSanitizerCall(callNode) {
  const callee = unwrapExpression(callNode.callee);
  if (!callee) return false;
  if (callee.type === 'Identifier' && /sanitize/i.test(callee.name)) {
    return true;
  }
  if (callee.type === 'MemberExpression') {
    const prop = getPropertyName(callee);
    if (prop && /sanitize/i.test(prop)) return true;
    if (isSplitPopSanitizer(callNode)) return true;
    if (prop === 'replace' || prop === 'replaceAll') {
      const arg0 = unwrapExpression(callNode.arguments[0]);
      if (arg0 && arg0.type === 'Literal') {
        if (typeof arg0.value === 'string' && arg0.value.includes('..')) return true;
        if (arg0.regex && isSafeReplaceRegex(arg0.regex)) return true;
      }
      if (isSafeSegmentExpr(callee.object, callNode, null, new Set())) {
        return true;
      }
    }
    if ((prop === 'toLowerCase' || prop === 'toUpperCase' || prop === 'trim' || prop === 'slice') && callee.object) {
      if (callee.object.type === 'CallExpression' && isDirectSanitizerCall(callee.object)) {
        return true;
      }
    }
  }
  return false;
}

function isValidationGuardForVar(stmt, varName) {
  if (!stmt) return false;
  if (stmt.type === 'ExpressionStatement' && stmt.expression.type === 'AssignmentExpression') {
    const assign = stmt.expression;
    const left = unwrapExpression(assign.left);
    if (left && left.type === 'Identifier' && left.name === varName) {
      return isDirectSanitizerCall(assign.right);
    }
  }
  if (stmt.type === 'IfStatement') {
    const testText = stmt.test;
    const exits =
      stmt.consequent &&
      (stmt.consequent.type === 'ReturnStatement' ||
        stmt.consequent.type === 'ThrowStatement' ||
        (stmt.consequent.type === 'BlockStatement' &&
          stmt.consequent.body.some((s) => s.type === 'ReturnStatement' || s.type === 'ThrowStatement')));
    if (exits && testHasDotDotCheckForVar(testText, varName)) {
      return true;
    }
  }
  return false;
}

function testHasDotDotCheckForVar(node, varName) {
  if (!node || typeof node !== 'object') return false;
  const expr = unwrapExpression(node);
  if (!expr) return false;
  if (expr.type === 'CallExpression') {
    const callee = unwrapExpression(expr.callee);
    if (callee && callee.type === 'MemberExpression') {
      const prop = getPropertyName(callee);
      if ((prop === 'includes' || prop === 'indexOf') && unwrapExpression(callee.object)?.name === varName) {
        const arg0 = unwrapExpression(expr.arguments[0]);
        if (arg0 && arg0.type === 'Literal' && typeof arg0.value === 'string' && arg0.value.includes('..')) {
          return true;
        }
      }
      if (prop === 'test' && expr.arguments[0] && unwrapExpression(expr.arguments[0])?.name === varName) {
        const obj = unwrapExpression(callee.object);
        if (obj && obj.type === 'Literal' && obj.regex && obj.regex.pattern.includes('\\.\\.')) {
          return true;
        }
      }
    }
  }
  if (expr.type === 'LogicalExpression') {
    return testHasDotDotCheckForVar(expr.left, varName) || testHasDotDotCheckForVar(expr.right, varName);
  }
  if (expr.type === 'BinaryExpression') {
    return testHasDotDotCheckForVar(expr.left, varName) || testHasDotDotCheckForVar(expr.right, varName);
  }
  return false;
}

function hasPrecedingGuardForIdentifier(varName, sinkNode, sourceCode) {
  if (!sourceCode || !sourceCode.getAncestors) return false;
  const ancestors = sourceCode.getAncestors(sinkNode);
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const anc = ancestors[i];
    if (anc.type === 'BlockStatement' || anc.type === 'Program') {
      const child = i + 1 < ancestors.length ? ancestors[i + 1] : sinkNode;
      const idx = anc.body.indexOf(child);
      const limit = idx === -1 ? anc.body.length : idx;
      for (let j = 0; j < limit; j++) {
        if (anc.body[j].range[1] <= sinkNode.range[0] && isValidationGuardForVar(anc.body[j], varName)) {
          return true;
        }
      }
    }
    if (
      anc.type === 'FunctionDeclaration' ||
      anc.type === 'FunctionExpression' ||
      anc.type === 'ArrowFunctionExpression'
    ) {
      break;
    }
  }
  return false;
}

function isSafeSegmentExpr(node, sinkNode, sourceCode, visited = new Set()) {
  const expr = unwrapExpression(node);
  if (!expr) return true;
  if (expr.type === 'Literal') return true;
  if (isFileSystemSafeDirExpr(expr)) return true;
  if (isSafeNumericExpr(expr)) return true;
  if (expr.type === 'CallExpression' && isDirectSanitizerCall(expr)) return true;

  if (expr.type === 'LogicalExpression' && (expr.operator === '||' || expr.operator === '??')) {
    return (
      isSafeSegmentExpr(expr.left, sinkNode, sourceCode, visited) &&
      isSafeSegmentExpr(expr.right, sinkNode, sourceCode, visited)
    );
  }
  if (expr.type === 'ConditionalExpression') {
    return (
      isSafeSegmentExpr(expr.consequent, sinkNode, sourceCode, visited) &&
      isSafeSegmentExpr(expr.alternate, sinkNode, sourceCode, visited)
    );
  }
  if (expr.type === 'TemplateLiteral') {
    return expr.expressions.every((e) => isSafeSegmentExpr(e, sinkNode, sourceCode, visited));
  }
  if (expr.type === 'BinaryExpression' && expr.operator === '+') {
    return (
      isSafeSegmentExpr(expr.left, sinkNode, sourceCode, visited) &&
      isSafeSegmentExpr(expr.right, sinkNode, sourceCode, visited)
    );
  }

  if (expr.type === 'Identifier' && sourceCode) {
    if (hasSafeTypeAnnotation(expr, sourceCode)) return true;
    if (hasPrecedingGuardForIdentifier(expr.name, sinkNode, sourceCode)) return true;
    const variable = resolveVariableInScope(expr, sourceCode);
    if (!variable || visited.has(variable)) return false;
    if (variable.defs.length === 1) {
      const def = variable.defs[0];
      if (def.type === 'Variable' && def.node.init && def.node.range[1] <= sinkNode.range[0]) {
        visited.add(variable);
        return isSafeSegmentExpr(def.node.init, def.node, sourceCode, visited);
      }
    }
    return false;
  }

  return false;
}

function templateContainsFsDir(tpl) {
  return tpl.expressions.some((expr) => isFileSystemSafeDirExpr(expr));
}

function templateHasUnsafeExpr(tpl, sinkNode, sourceCode) {
  return tpl.expressions.some((expr) => !isSafeSegmentExpr(expr, sinkNode, sourceCode));
}

function concatContainsFsDir(node) {
  const expr = unwrapExpression(node);
  if (!expr) return false;
  if (isFileSystemSafeDirExpr(expr)) return true;
  if (expr.type === 'BinaryExpression' && expr.operator === '+') {
    return concatContainsFsDir(expr.left) || concatContainsFsDir(expr.right);
  }
  return false;
}

function concatHasUnsafeExpr(node, sinkNode, sourceCode) {
  return !isSafeSegmentExpr(node, sinkNode, sourceCode);
}

function getFileSystemMethod(node) {
  const callee = unwrapExpression(node.callee);
  if (!callee || callee.type !== 'MemberExpression') return null;
  const obj = unwrapExpression(callee.object);
  if (!obj || obj.type !== 'Identifier' || obj.name !== 'FileSystem') return null;
  return getPropertyName(callee);
}

function collectDynamicPathNodesFromArg(argNode, sinkNode, sourceCode, out, visited = new Set()) {
  const expr = unwrapExpression(argNode);
  if (!expr) return;
  if (expr.type === 'TemplateLiteral' && templateHasUnsafeExpr(expr, sinkNode, sourceCode)) {
    out.push(expr);
    return;
  }
  if (expr.type === 'BinaryExpression' && expr.operator === '+' && concatHasUnsafeExpr(expr, sinkNode, sourceCode)) {
    out.push(expr);
    return;
  }
  if (expr.type === 'ObjectExpression') {
    for (const prop of expr.properties) {
      if (prop.type === 'Property') {
        const keyName = prop.key.type === 'Identifier' ? prop.key.name : null;
        if (keyName === 'from' || keyName === 'to') {
          collectDynamicPathNodesFromArg(prop.value, sinkNode, sourceCode, out, visited);
        }
      }
    }
    return;
  }
  if (expr.type === 'Identifier') {
    const variable = resolveVariableInScope(expr, sourceCode);
    if (!variable || visited.has(variable) || variable.defs.length !== 1) return;
    const def = variable.defs[0];
    if (def.type !== 'Variable' || !def.node.init) return;
    visited.add(variable);
    collectDynamicPathNodesFromArg(def.node.init, sinkNode, sourceCode, out, visited);
  }
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'disallow unsanitized dynamic path interpolation with FileSystem operations',
    },
    schema: [],
    messages: {
      pathTraversalFs:
        'Sanitize dynamic filename/path segments (e.g. sanitize helper, .split(/[/\\\\]/).pop(), or .. replacement) before building FileSystem paths.',
    },
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode();
    const reported = new WeakSet();

    function report(node) {
      if (reported.has(node)) return;
      reported.add(node);
      context.report({ node, messageId: 'pathTraversalFs' });
    }

    return {
      TemplateLiteral(node) {
        if (templateContainsFsDir(node) && templateHasUnsafeExpr(node, node, sourceCode)) {
          report(node);
        }
      },
      BinaryExpression(node) {
        if (node.operator !== '+') return;
        const ancestors = sourceCode.getAncestors ? sourceCode.getAncestors(node) : [];
        const parent = ancestors[ancestors.length - 1];
        if (parent && parent.type === 'BinaryExpression' && parent.operator === '+') return;
        if (concatContainsFsDir(node) && concatHasUnsafeExpr(node, node, sourceCode)) {
          report(node);
        }
      },
      CallExpression(node) {
        const method = getFileSystemMethod(node);
        if (!method) return;
        const indices = PATH_ARG_INDEX_BY_METHOD.get(method) || [0];
        const hits = [];
        for (const idx of indices) {
          if (idx < node.arguments.length) {
            collectDynamicPathNodesFromArg(node.arguments[idx], node, sourceCode, hits);
          }
        }
        for (const hit of hits) {
          report(hit);
        }
      },
    };
  },
};
