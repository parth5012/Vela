'use strict';

const TARGET_COMPONENTS = new Set(['FlatList', 'FlashList']);
const TARGET_PROPS = new Set([
  'renderItem',
  'keyExtractor',
  'getItemType',
  'ItemSeparatorComponent',
]);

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
      description: 'disallow inline function expressions in FlatList and FlashList render/extractor props',
    },
    schema: [],
    messages: {
      unstableListProp:
        'Extract {{prop}} from <{{component}}> into a stable callback or top-level function to prevent unnecessary row re-renders and recycling churn.',
    },
  },
  create(context) {
    return {
      JSXOpeningElement(node) {
        const componentName = getJsxTagName(node);
        if (!componentName || !TARGET_COMPONENTS.has(componentName)) return;

        for (const attr of node.attributes) {
          if (attr.type !== 'JSXAttribute' || !attr.name || attr.name.type !== 'JSXIdentifier') {
            continue;
          }
          const propName = attr.name.name;
          if (!TARGET_PROPS.has(propName)) continue;
          if (!attr.value || attr.value.type !== 'JSXExpressionContainer') continue;

          const expr = unwrapExpr(attr.value.expression);
          if (
            expr &&
            (expr.type === 'ArrowFunctionExpression' || expr.type === 'FunctionExpression')
          ) {
            context.report({
              node: attr,
              messageId: 'unstableListProp',
              data: { prop: propName, component: componentName },
            });
          }
        }
      },
    };
  },
};
