'use strict';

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

function hasAccessibilityLabelOrSpread(openingElement) {
  const attrs = openingElement.attributes || [];
  for (const attr of attrs) {
    if (attr.type === 'JSXSpreadAttribute') {
      return true;
    }
    if (
      attr.type === 'JSXAttribute' &&
      attr.name &&
      attr.name.type === 'JSXIdentifier' &&
      (attr.name.name === 'accessibilityLabel' || attr.name.name === 'aria-label')
    ) {
      if (!attr.value) return false;
      if (attr.value.type === 'Literal') {
        return typeof attr.value.value === 'string' && attr.value.value.trim().length > 0;
      }
      if (attr.value.type === 'JSXExpressionContainer') {
        const expr = attr.value.expression;
        if (expr.type === 'Literal') {
          return typeof expr.value === 'string' && expr.value.trim().length > 0;
        }
        if (expr.type === 'Identifier' && expr.name === 'undefined') {
          return false;
        }
        return true;
      }
      return true;
    }
  }
  return false;
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'require accessibilityLabel on <TextInput> elements',
    },
    schema: [],
    messages: {
      missingAccessibilityLabel:
        '<TextInput> must specify an accessibilityLabel so screen readers announce the field purpose.',
    },
  },
  create(context) {
    return {
      JSXOpeningElement(node) {
        if (getJsxTagName(node) !== 'TextInput') return;
        if (!hasAccessibilityLabelOrSpread(node)) {
          context.report({
            node,
            messageId: 'missingAccessibilityLabel',
          });
        }
      },
    };
  },
};
