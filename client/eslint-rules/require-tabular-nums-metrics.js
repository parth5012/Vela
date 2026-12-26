'use strict';

const METRIC_FORMATTERS = new Set([
  'formatDuration',
  'formatDurationMs',
  'formatRate',
  'formatCount',
  'formatFps',
  'formatMib',
  'formatBytes',
  'formatLatency',
]);
const EXEMPT_ANCESTORS = new Set(['MetricValue', 'StatRow']);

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

function isTextElement(node) {
  return node && node.type === 'JSXElement' && getJsxTagName(node.openingElement) === 'Text';
}

function isMetricIdentifierName(name) {
  if (!name) return false;
  return (
    METRIC_FORMATTERS.has(name) ||
    /PerSec$/.test(name) ||
    /TtftMs$/.test(name) ||
    /LatencyMs$/.test(name) ||
    /Fps$/.test(name)
  );
}

function containsTabularLiteral(node, sourceCode) {
  if (!node || typeof node !== 'object') return false;
  if (node.type === 'Literal' && node.value === 'tabular-nums') return true;
  const keys = sourceCode.visitorKeys[node.type] || [];
  for (const key of keys) {
    const child = node[key];
    if (Array.isArray(child)) {
      for (const item of child) {
        if (item && typeof item.type === 'string' && containsTabularLiteral(item, sourceCode)) {
          return true;
        }
      }
    } else if (child && typeof child.type === 'string' && containsTabularLiteral(child, sourceCode)) {
      return true;
    }
  }
  return false;
}

function hasMetricInChildren(textNode, sourceCode) {
  const visitorKeys = sourceCode.visitorKeys;
  let found = false;

  function visit(node, insideExpr) {
    if (!node || typeof node !== 'object' || found) return;

    if (node !== textNode && node.type === 'JSXElement') {
      const tag = getJsxTagName(node.openingElement);
      if (tag === 'Text' || EXEMPT_ANCESTORS.has(tag)) {
        return;
      }
    }

    if (node.type === 'CallExpression') {
      const callee = node.callee;
      const calleeName =
        callee && callee.type === 'Identifier'
          ? callee.name
          : callee && callee.type === 'MemberExpression' && !callee.computed && callee.property
            ? callee.property.name
            : null;
      if (isMetricIdentifierName(calleeName)) {
        found = true;
        return;
      }
    }

    if (insideExpr && node.type === 'Identifier' && isMetricIdentifierName(node.name)) {
      found = true;
      return;
    }

    if (
      insideExpr &&
      node.type === 'MemberExpression' &&
      !node.computed &&
      node.property &&
      node.property.type === 'Identifier' &&
      isMetricIdentifierName(node.property.name)
    ) {
      found = true;
      return;
    }

    const keys = visitorKeys[node.type] || [];
    const nextInsideExpr = insideExpr || node.type === 'JSXExpressionContainer';
    for (const key of keys) {
      if (node === textNode && key === 'openingElement') continue;
      const child = node[key];
      if (Array.isArray(child)) {
        for (const item of child) {
          if (item && typeof item.type === 'string') visit(item, nextInsideExpr);
        }
      } else if (child && typeof child.type === 'string') {
        visit(child, nextInsideExpr);
      }
    }
  }

  visit(textNode, false);
  return found;
}

function unwrapExpr(expr) {
  let cur = expr;
  while (
    cur &&
    (cur.type === 'TSAsExpression' ||
      cur.type === 'TSSatisfiesExpression' ||
      cur.type === 'TSTypeAssertion' ||
      cur.type === 'ParenthesizedExpression')
  ) {
    cur = cur.expression;
  }
  return cur;
}

module.exports = {
  meta: {
    type: 'suggestion',
    docs: {
      description: 'require fontVariant: ["tabular-nums"] on <Text> rendering formatted metrics',
    },
    schema: [],
    messages: {
      requireTabularNums:
        '<Text> rendering metric values must include fontVariant: ["tabular-nums"] in its style prop (or render inside MetricValue / StatRow).',
    },
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode();
    const tabularVars = new Set();
    const tabularMemberKeys = new Set();
    const textNodes = [];

    function exprHasTabularNums(expr) {
      const node = unwrapExpr(expr);
      if (!node) return false;
      if (node.type === 'LogicalExpression') {
        if (node.operator === '&&') return false;
        return exprHasTabularNums(node.left) && exprHasTabularNums(node.right);
      }
      if (node.type === 'ConditionalExpression') {
        return exprHasTabularNums(node.consequent) && exprHasTabularNums(node.alternate);
      }
      if (node.type === 'ArrayExpression') {
        return node.elements.some((el) => el && exprHasTabularNums(el));
      }
      if (containsTabularLiteral(node, sourceCode)) return true;
      if (node.type === 'Identifier') return tabularVars.has(node.name);
      if (
        node.type === 'MemberExpression' &&
        !node.computed &&
        node.object &&
        node.object.type === 'Identifier' &&
        node.property &&
        node.property.type === 'Identifier'
      ) {
        return tabularMemberKeys.has(`${node.object.name}.${node.property.name}`);
      }
      return false;
    }

    function textHasTabularStyle(textNode) {
      const attrs = textNode.openingElement && textNode.openingElement.attributes;
      if (!attrs) return false;
      const styleAttr = attrs.find(
        (attr) => attr.type === 'JSXAttribute' && attr.name && attr.name.name === 'style',
      );
      if (!styleAttr || !styleAttr.value || styleAttr.value.type !== 'JSXExpressionContainer') {
        return false;
      }
      return exprHasTabularNums(styleAttr.value.expression);
    }

    function hasExemptAncestor(textNode) {
      let cur = textNode;
      while (cur.parent) {
        const parent = cur.parent;
        if (parent.type === 'JSXElement' && cur !== parent.openingElement) {
          const tag = getJsxTagName(parent.openingElement);
          if (EXEMPT_ANCESTORS.has(tag)) return true;
          if (tag === 'Text' && textHasTabularStyle(parent)) return true;
        }
        cur = parent;
      }
      return false;
    }

    function collectStyleSheetEntries(varName, objExpr) {
      if (!objExpr || objExpr.type !== 'ObjectExpression') return;
      for (const prop of objExpr.properties) {
        if (
          prop.type === 'Property' &&
          !prop.computed &&
          prop.key &&
          prop.key.type === 'Identifier' &&
          containsTabularLiteral(prop.value, sourceCode)
        ) {
          tabularMemberKeys.add(`${varName}.${prop.key.name}`);
        }
      }
    }

    return {
      VariableDeclarator(node) {
        if (!node.id || node.id.type !== 'Identifier' || !node.init) return;
        const init = unwrapExpr(node.init);
        if (
          init.type === 'CallExpression' &&
          init.callee &&
          init.callee.type === 'MemberExpression' &&
          !init.callee.computed &&
          init.callee.object &&
          init.callee.object.name === 'StyleSheet' &&
          init.callee.property &&
          init.callee.property.name === 'create' &&
          init.arguments[0]
        ) {
          collectStyleSheetEntries(node.id.name, unwrapExpr(init.arguments[0]));
          return;
        }
        if (init.type === 'ObjectExpression') {
          collectStyleSheetEntries(node.id.name, init);
        }
        if (containsTabularLiteral(init, sourceCode)) {
          tabularVars.add(node.id.name);
        }
      },
      JSXElement(node) {
        if (isTextElement(node)) {
          textNodes.push(node);
        }
      },
      'Program:exit'() {
        for (const node of textNodes) {
          if (hasExemptAncestor(node)) continue;
          if (!hasMetricInChildren(node, sourceCode)) continue;
          if (textHasTabularStyle(node)) continue;
          context.report({ node, messageId: 'requireTabularNums' });
        }
      },
    };
  },
};
