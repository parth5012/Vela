'use strict';

const LIVE_VALUES = new Set(['polite', 'assertive']);
const LIVE_ATTR_NAMES = new Set(['accessibilityLiveRegion', 'aria-live']);
const METRIC_CALL_EXACT = new Set(['formatDuration', 'formatRate', 'formatCount']);

function getAttrStaticString(attr) {
  if (!attr || !attr.value) return null;
  if (attr.value.type === 'Literal' && typeof attr.value.value === 'string') {
    return attr.value.value;
  }
  if (attr.value.type === 'JSXExpressionContainer') {
    const expr = attr.value.expression;
    if (expr.type === 'Literal' && typeof expr.value === 'string') {
      return expr.value;
    }
    if (expr.type === 'TemplateLiteral' && expr.expressions.length === 0 && expr.quasis.length === 1) {
      return expr.quasis[0].value.cooked;
    }
  }
  return null;
}

function isMetricIdentifierName(name) {
  if (!name) return false;
  if (METRIC_CALL_EXACT.has(name)) return true;
  if (/^(?:fps|.*Fps)$/i.test(name)) return true;
  if (/PerSec$/.test(name)) return true;
  if (/LatencyMs$/.test(name) || /Ms$/.test(name)) return true;
  return false;
}

function getCalleeName(callee) {
  if (!callee) return null;
  if (callee.type === 'Identifier') return callee.name;
  if (callee.type === 'MemberExpression' && !callee.computed && callee.property.type === 'Identifier') {
    return callee.property.name;
  }
  return null;
}

function containsAnimatedOrMetric(root, sourceCode) {
  const visitorKeys = sourceCode.visitorKeys;
  let found = false;

  function visit(node, insideExpression) {
    if (!node || typeof node !== 'object' || found) return;

    if (node.type === 'JSXMemberExpression') {
      if (node.object && node.object.type === 'JSXIdentifier' && node.object.name === 'Animated') {
        found = true;
        return;
      }
    }

    if (node.type === 'MemberExpression' && !node.computed) {
      if (node.object && node.object.type === 'Identifier' && node.object.name === 'Animated') {
        found = true;
        return;
      }
      if (insideExpression && node.property && node.property.type === 'Identifier' && isMetricIdentifierName(node.property.name)) {
        found = true;
        return;
      }
    }

    if (node.type === 'JSXIdentifier' && node.name === 'MetricValue') {
      found = true;
      return;
    }

    if (node.type === 'CallExpression') {
      const name = getCalleeName(node.callee);
      if (name && (METRIC_CALL_EXACT.has(name) || /fps/i.test(name) || /PerSec$/.test(name) || /Ms$/.test(name))) {
        found = true;
        return;
      }
    }

    if (insideExpression && node.type === 'Identifier') {
      if (node.name === 'MetricValue' || isMetricIdentifierName(node.name)) {
        found = true;
        return;
      }
    }

    const keys = visitorKeys[node.type] || [];
    const nextInsideExpr = insideExpression || node.type === 'JSXExpressionContainer';
    for (const key of keys) {
      const child = node[key];
      if (Array.isArray(child)) {
        for (const item of child) {
          if (item && typeof item.type === 'string') {
            visit(item, nextInsideExpr);
          }
        }
      } else if (child && typeof child.type === 'string') {
        if (node.type === 'JSXElement' && key === 'openingElement') {
          visit(child.name, false);
        } else {
          visit(child, nextInsideExpr);
        }
      }
    }
  }

  visit(root, false);
  return found;
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'disallow accessibilityLiveRegion / aria-live "polite" or "assertive" on animated or live-updating metric elements',
    },
    schema: [],
    messages: {
      noFrequentLiveRegion:
        'Avoid {{attr}}="{{value}}" on elements with animations or rapidly updating metrics; screen readers will interrupt the user continuously.',
    },
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode();

    return {
      JSXElement(node) {
        const attrs = node.openingElement && node.openingElement.attributes;
        if (!attrs) return;
        const liveAttr = attrs.find(
          (attr) =>
            attr.type === 'JSXAttribute' &&
            attr.name &&
            LIVE_ATTR_NAMES.has(attr.name.name),
        );
        if (!liveAttr) return;

        const liveValue = getAttrStaticString(liveAttr);
        if (!liveValue || !LIVE_VALUES.has(liveValue)) return;

        if (containsAnimatedOrMetric(node, sourceCode)) {
          context.report({
            node: liveAttr,
            messageId: 'noFrequentLiveRegion',
            data: { attr: liveAttr.name.name, value: liveValue },
          });
        }
      },
    };
  },
};
