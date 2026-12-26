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

function isMapCall(node) {
  if (!node || node.type !== 'CallExpression') return false;
  const callee = node.callee;
  if (!callee || callee.type !== 'MemberExpression' || callee.computed) return false;
  return callee.property && callee.property.type === 'Identifier' && callee.property.name === 'map';
}

function isJoinedStringChain(callNode) {
  const parent = callNode.parent;
  return (
    parent &&
    parent.type === 'MemberExpression' &&
    !parent.computed &&
    parent.object === callNode &&
    parent.property &&
    parent.property.type === 'Identifier' &&
    parent.property.name === 'join'
  );
}

module.exports = {
  meta: {
    type: 'suggestion',
    docs: {
      description: 'disallow .map(...) rendering inside <ScrollView> children subtrees',
    },
    schema: [],
    messages: {
      noScrollViewMap:
        'Avoid rendering lists via .map(...) inside <ScrollView>; use <FlashList> or <FlatList> for virtualized scrolling.',
    },
  },
  create(context) {
    const sourceCode = context.sourceCode;

    function scanScrollViewChildren(scrollViewNode) {
      const visitorKeys = sourceCode.visitorKeys;
      const reported = new Set();

      function visit(node) {
        if (!node || typeof node !== 'object') return;

        if (node !== scrollViewNode && node.type === 'JSXElement') {
          if (getJsxTagName(node.openingElement) === 'ScrollView') {
            return;
          }
        }

        if (node.type === 'JSXOpeningElement' || node.type === 'JSXAttribute') {
          return;
        }

        if (isMapCall(node) && !isJoinedStringChain(node)) {
          if (!reported.has(node)) {
            reported.add(node);
            context.report({ node, messageId: 'noScrollViewMap' });
          }
          return;
        }

        const keys = visitorKeys[node.type] || [];
        for (const key of keys) {
          if (node === scrollViewNode && key === 'openingElement') continue;
          const child = node[key];
          if (Array.isArray(child)) {
            for (const item of child) {
              if (item && typeof item.type === 'string') visit(item);
            }
          } else if (child && typeof child.type === 'string') {
            visit(child);
          }
        }
      }

      for (const child of scrollViewNode.children || []) {
        visit(child);
      }
    }

    return {
      JSXElement(node) {
        if (getJsxTagName(node.openingElement) === 'ScrollView') {
          scanScrollViewChildren(node);
        }
      },
    };
  },
};
