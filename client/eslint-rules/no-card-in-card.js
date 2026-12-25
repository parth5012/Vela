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

module.exports = {
  meta: {
    type: 'suggestion',
    docs: {
      description: 'disallow nesting <Card> inside another <Card>',
    },
    schema: [],
    messages: {
      noCardInCard:
        'Do not nest <Card> inside another <Card>; keep card surfaces flat with single-level elevation.',
    },
  },
  create(context) {
    return {
      JSXElement(node) {
        if (getJsxTagName(node.openingElement) !== 'Card') return;

        let cur = node;
        while (cur.parent) {
          const parent = cur.parent;
          if (
            parent.type === 'JSXElement' &&
            getJsxTagName(parent.openingElement) === 'Card'
          ) {
            context.report({ node, messageId: 'noCardInCard' });
            return;
          }
          cur = parent;
        }
      },
    };
  },
};
