'use strict';

const METRIC_LEFT_RE =
  /(ttft|duration|latency|tokens|perSec|peakRam|batteryDelta|temperatureDelta|thermalStatus|fps|rtt)/i;
const STRICT_PAYLOAD_KEY_RE =
  /(ttft|perSec|peakRam|batteryDelta|temperatureDelta|thermalStatus|fps|rtt)/i;
const DISPLAY_VAR_RE = /(?:Text|Label|Display|Message|Title)$/i;
const TELEMETRY_CONTEXT_NAME_RE =
  /(benchmark|telemetry|metrics?|perf|cuj|turnMetrics|runInference|runSuite)/i;
const TELEMETRY_FILE_RE =
  /(?:benchmark|telemetry|turnMetrics|chatTurnMetrics|metricsBudgets|perfTracker)/i;
const TELEMETRY_CALL_NAMES = new Set([
  'record',
  'counter',
  'timer',
  'histogram',
  'recordMetric',
  'setTurnMetrics',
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

function getLeftIdentifierName(node) {
  const expr = unwrapExpression(node);
  if (!expr) return null;
  if (expr.type === 'Identifier') return expr.name;
  if (expr.type === 'MemberExpression') return getPropertyName(expr);
  return null;
}

function isNonNullLiteral(node) {
  const expr = unwrapExpression(node);
  if (!expr) return false;
  if (expr.type === 'Literal') return expr.value !== null;
  if (
    expr.type === 'UnaryExpression' &&
    (expr.operator === '-' || expr.operator === '+') &&
    expr.argument.type === 'Literal' &&
    typeof expr.argument.value === 'number'
  ) {
    return true;
  }
  return false;
}

function isNullishOrTruthyTest(testNode) {
  const test = unwrapExpression(testNode);
  if (!test) return false;
  if (test.type === 'Identifier' || test.type === 'MemberExpression') return true;
  if (test.type === 'UnaryExpression' && test.operator === '!') return true;
  if (
    test.type === 'BinaryExpression' &&
    (test.operator === '!=' || test.operator === '!==' || test.operator === '==' || test.operator === '===')
  ) {
    const left = unwrapExpression(test.left);
    const right = unwrapExpression(test.right);
    const isNullOrUndef = (n) =>
      Boolean(
        n &&
          ((n.type === 'Literal' && n.value === null) ||
            (n.type === 'Identifier' && n.name === 'undefined'))
      );
    return isNullOrUndef(left) || isNullOrUndef(right);
  }
  if (test.type === 'LogicalExpression') {
    return isNullishOrTruthyTest(test.left) || isNullishOrTruthyTest(test.right);
  }
  return false;
}

function getCalleeNames(calleeNode) {
  const callee = unwrapExpression(calleeNode);
  if (!callee) return { name: null, full: null };
  if (callee.type === 'Identifier') return { name: callee.name, full: callee.name };
  if (callee.type === 'MemberExpression') {
    const prop = getPropertyName(callee);
    const obj = unwrapExpression(callee.object);
    const objName = obj && obj.type === 'Identifier' ? obj.name : null;
    return {
      name: prop,
      full: objName && prop ? `${objName}.${prop}` : prop,
    };
  }
  return { name: null, full: null };
}

function isTelemetryCall(callNode) {
  const callee = unwrapExpression(callNode.callee);
  const { name, full } = getCalleeNames(callNode.callee);
  if (!name) return false;
  if (callee && callee.type === 'Identifier') {
    return TELEMETRY_CALL_NAMES.has(name);
  }
  if (name === 'recordMetric' || name === 'setTurnMetrics') return true;
  if (full && /(telemetry|benchmark|metric)/i.test(full)) return true;
  return false;
}

function getKeyName(key) {
  if (!key) return null;
  if (key.type === 'Identifier') return key.name;
  if (key.type === 'Literal' && typeof key.value === 'string') return key.value;
  return null;
}

function objectHasStrictMetricKey(objExpr) {
  return objExpr.properties.some((prop) => {
    if (prop.type !== 'Property' || prop.computed) return false;
    const keyName = getKeyName(prop.key);
    return Boolean(keyName && STRICT_PAYLOAD_KEY_RE.test(keyName));
  });
}

function isTelemetryObjectContext(objExpr, ancestors) {
  if (objectHasStrictMetricKey(objExpr)) return true;
  const objIdx = ancestors.lastIndexOf(objExpr);
  if (objIdx <= 0) return false;
  for (let i = objIdx - 1; i >= 0; i--) {
    const anc = ancestors[i];
    if (anc.type === 'CallExpression' && isTelemetryCall(anc)) {
      return true;
    }
    if (anc.type === 'VariableDeclarator') {
      if (anc.id.type === 'Identifier' && TELEMETRY_CONTEXT_NAME_RE.test(anc.id.name)) {
        return true;
      }
      const typeAnn = anc.id.typeAnnotation && anc.id.typeAnnotation.typeAnnotation;
      if (
        typeAnn &&
        typeAnn.type === 'TSTypeReference' &&
        typeAnn.typeName.type === 'Identifier' &&
        TELEMETRY_CONTEXT_NAME_RE.test(typeAnn.typeName.name)
      ) {
        return true;
      }
      break;
    }
    if (anc.type === 'Property') {
      const keyName = getKeyName(anc.key);
      if (keyName && TELEMETRY_CONTEXT_NAME_RE.test(keyName)) return true;
    }
    if (anc.type === 'AssignmentExpression') {
      const leftName = getLeftIdentifierName(anc.left);
      if (leftName && TELEMETRY_CONTEXT_NAME_RE.test(leftName)) return true;
      break;
    }
    if (
      anc.type === 'FunctionDeclaration' ||
      anc.type === 'FunctionExpression' ||
      anc.type === 'ArrowFunctionExpression'
    ) {
      if (anc.id && TELEMETRY_CONTEXT_NAME_RE.test(anc.id.name)) return true;
      const fnParent = i > 0 ? ancestors[i - 1] : null;
      if (fnParent) {
        if (fnParent.type === 'Property' || fnParent.type === 'MethodDefinition' || fnParent.type === 'PropertyDefinition') {
          const k = getKeyName(fnParent.key);
          if (k && TELEMETRY_CONTEXT_NAME_RE.test(k)) return true;
        }
        if (fnParent.type === 'VariableDeclarator' && fnParent.id.type === 'Identifier') {
          if (TELEMETRY_CONTEXT_NAME_RE.test(fnParent.id.name)) return true;
        }
      }
      break;
    }
  }
  return false;
}

function isInTelemetryFunction(ancestors) {
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const anc = ancestors[i];
    if (
      anc.type === 'FunctionDeclaration' ||
      anc.type === 'FunctionExpression' ||
      anc.type === 'ArrowFunctionExpression'
    ) {
      if (anc.id && TELEMETRY_CONTEXT_NAME_RE.test(anc.id.name)) return true;
      const fnParent = i > 0 ? ancestors[i - 1] : null;
      if (fnParent && fnParent.type === 'VariableDeclarator' && fnParent.id.type === 'Identifier') {
        if (TELEMETRY_CONTEXT_NAME_RE.test(fnParent.id.name)) return true;
      }
      if (
        fnParent &&
        (fnParent.type === 'Property' || fnParent.type === 'MethodDefinition' || fnParent.type === 'PropertyDefinition')
      ) {
        const k = getKeyName(fnParent.key);
        if (k && TELEMETRY_CONTEXT_NAME_RE.test(k)) return true;
      }
      break;
    }
  }
  return false;
}

function isVariableUsedInTelemetry(idNode, sourceCode) {
  if (!sourceCode || !sourceCode.getScope) return false;
  const scope = sourceCode.getScope(idNode);
  const variable = scope && scope.set && scope.set.get(idNode.name);
  if (!variable || !variable.references) return false;
  for (const ref of variable.references) {
    if (ref.isWrite()) continue;
    let cur = ref.identifier;
    while (cur && cur.parent) {
      const p = cur.parent;
      if (p.type === 'CallExpression' && isTelemetryCall(p)) return true;
      if (p.type === 'ObjectExpression' && objectHasStrictMetricKey(p)) return true;
      if (
        p.type === 'FunctionDeclaration' ||
        p.type === 'FunctionExpression' ||
        p.type === 'ArrowFunctionExpression'
      ) {
        break;
      }
      cur = p;
    }
  }
  return false;
}

function isInBenchmarkOrTelemetry(node, sourceCode, normalizedFilename) {
  const ancestors = sourceCode.getAncestors ? sourceCode.getAncestors(node) : [];
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const anc = ancestors[i];
    if (anc.type === 'CallExpression' && isTelemetryCall(anc)) {
      return true;
    }
    if (anc.type === 'ObjectExpression' && isTelemetryObjectContext(anc, ancestors)) {
      return true;
    }
    if (anc.type === 'VariableDeclarator') {
      const varName = anc.id && anc.id.type === 'Identifier' ? anc.id.name : null;
      if (
        varName &&
        !DISPLAY_VAR_RE.test(varName) &&
        METRIC_LEFT_RE.test(varName) &&
        (TELEMETRY_FILE_RE.test(normalizedFilename) ||
          isInTelemetryFunction(ancestors) ||
          isVariableUsedInTelemetry(anc.id, sourceCode))
      ) {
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
      description: 'disallow fallback literal fabrication for benchmark or telemetry metrics',
    },
    schema: [],
    messages: {
      noFabricatedMetric:
        'Do not fabricate a metric value with `|| <literal>`, `?? <literal>`, or ternary fallback; surface unmeasured telemetry honestly.',
    },
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode();
    const rawFilename = context.filename ?? (context.getFilename ? context.getFilename() : '');
    const normalized = rawFilename.replace(/\\/g, '/');

    function reportIfTelemetry(node, valueName) {
      const parentKeyName =
        node.parent && node.parent.type === 'Property' && !node.parent.computed
          ? getKeyName(node.parent.key)
          : null;
      const parentVarName =
        node.parent && node.parent.type === 'VariableDeclarator' && node.parent.id.type === 'Identifier'
          ? node.parent.id.name
          : null;
      if (parentVarName && DISPLAY_VAR_RE.test(parentVarName)) return;
      const matchesMetricName =
        (valueName && METRIC_LEFT_RE.test(valueName)) ||
        (parentKeyName && METRIC_LEFT_RE.test(parentKeyName)) ||
        (parentVarName && METRIC_LEFT_RE.test(parentVarName));
      if (!matchesMetricName) return;
      if (!isInBenchmarkOrTelemetry(node, sourceCode, normalized)) return;
      context.report({ node, messageId: 'noFabricatedMetric' });
    }

    return {
      LogicalExpression(node) {
        if (node.operator !== '||' && node.operator !== '??') return;
        if (!isNonNullLiteral(node.right)) return;
        reportIfTelemetry(node, getLeftIdentifierName(node.left));
      },
      ConditionalExpression(node) {
        if (!isNullishOrTruthyTest(node.test)) return;
        const altLit = isNonNullLiteral(node.alternate);
        const consLit = isNonNullLiteral(node.consequent);
        if (altLit === consLit) return;
        const nonLitBranch = altLit ? node.consequent : node.alternate;
        const valueName = getLeftIdentifierName(nonLitBranch);
        if (!valueName) return;
        reportIfTelemetry(node, valueName);
      },
    };
  },
};
