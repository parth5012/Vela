'use strict';

const PRESSABLE_NAMES = new Set([
  'Pressable',
  'PressableScale',
  'TouchableOpacity',
  'TouchableWithoutFeedback',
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

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'disallow nesting pressable components inside another pressable ancestor',
    },
    schema: [],
    messages: {
      noNestedPressable:
        'Nested <{{child}}> inside <{{parent}}> breaks touch handling and accessibility focus; keep interactive targets sibling rather than nested.',
    },
  },
  create(context) {
    return {
      JSXElement(node) {
        const childName = getJsxTagName(node.openingElement);
        if (!childName || !PRESSABLE_NAMES.has(childName)) return;

        let cur = node;
        while (cur.parent) {
          const parent = cur.parent;
          if (parent.type === 'JSXElement' && cur !== parent.openingElement) {
            const parentName = getJsxTagName(parent.openingElement);
            if (parentName && PRESSABLE_NAMES.has(parentName)) {
              context.report({
                node,
                messageId: 'noNestedPressable',
                data: { child: childName, parent: parentName },
              });
              return;
            }
          }
          cur = parent;
        }
      },
    };
  },
};
