'use strict';

const ROLE_REQUIRED_TAGS = new Set([
  'Pressable',
  'TouchableOpacity',
  'TouchableWithoutFeedback',
]);
const LABEL_CHECK_TAGS = new Set([
  'PressableScale',
  'Pressable',
  'TouchableOpacity',
  'TouchableWithoutFeedback',
]);
const ICON_TAGS = new Set([
  'Svg',
  'Image',
  'Path',
  'Ionicons',
  'MaterialIcons',
  'Feather',
  'Icon',
]);

const EMOJI_CHAR = '[\\u{1F000}-\\u{1FAFF}\\u{2600}-\\u{26FF}]';
const HAS_EMOJI = new RegExp(EMOJI_CHAR, 'u');
const EMOJI_ONLY = new RegExp(`^(?:\\s|${EMOJI_CHAR}|\\u{FE0F}|\\u{200D}|[\\u{1F3FB}-\\u{1F3FF}])+$`, 'u');

function isIconTag(tag) {
  if (!tag) return false;
  return ICON_TAGS.has(tag) || /^Lucide/.test(tag);
}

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

function findAttr(openingElement, name) {
  if (!openingElement || !openingElement.attributes) return null;
  return openingElement.attributes.find(
    (attr) =>
      attr.type === 'JSXAttribute' &&
      attr.name &&
      attr.name.type === 'JSXIdentifier' &&
      attr.name.name === name,
  );
}

function hasNonEmptyLabelAttr(openingElement) {
  const attr = findAttr(openingElement, 'accessibilityLabel') || findAttr(openingElement, 'aria-label');
  if (!attr || !attr.value) return false;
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

function classifyText(text) {
  const trimmed = text.trim();
  if (!trimmed) return 'empty';
  if (HAS_EMOJI.test(trimmed) && EMOJI_ONLY.test(trimmed)) return 'emoji';
  return 'text';
}

function analyzeChildren(children) {
  let hasIconOrEmoji = false;
  let hasReadableText = false;

  function inspectExpr(expr) {
    if (!expr || hasReadableText) return;
    if (expr.type === 'Literal') {
      if (typeof expr.value === 'string') {
        const kind = classifyText(expr.value);
        if (kind === 'emoji') hasIconOrEmoji = true;
        else if (kind === 'text') hasReadableText = true;
      } else if (typeof expr.value === 'number') {
        hasReadableText = true;
      }
      return;
    }
    if (expr.type === 'TemplateLiteral') {
      if (expr.expressions.length === 0 && expr.quasis.length === 1) {
        const kind = classifyText(expr.quasis[0].value.cooked || '');
        if (kind === 'emoji') hasIconOrEmoji = true;
        else if (kind === 'text') hasReadableText = true;
      } else {
        hasReadableText = true;
      }
      return;
    }
    if (expr.type === 'JSXElement') {
      inspectNode(expr);
      return;
    }
    if (expr.type === 'JSXFragment') {
      for (const c of expr.children || []) inspectNode(c);
      return;
    }
    if (expr.type === 'LogicalExpression') {
      inspectExpr(expr.right);
      return;
    }
    if (expr.type === 'ConditionalExpression') {
      inspectExpr(expr.consequent);
      inspectExpr(expr.alternate);
      return;
    }
    if (expr.type === 'Identifier' && expr.name === 'undefined') {
      return;
    }
    if (expr.type !== 'JSXEmptyExpression') {
      hasReadableText = true;
    }
  }

  function inspectNode(node) {
    if (!node || hasReadableText) return;
    if (node.type === 'JSXText') {
      const kind = classifyText(node.value);
      if (kind === 'emoji') hasIconOrEmoji = true;
      else if (kind === 'text') hasReadableText = true;
      return;
    }
    if (node.type === 'JSXExpressionContainer') {
      inspectExpr(node.expression);
      return;
    }
    if (node.type === 'JSXFragment') {
      for (const c of node.children || []) inspectNode(c);
      return;
    }
    if (node.type === 'JSXElement') {
      const tag = getJsxTagName(node.openingElement);
      if (isIconTag(tag)) {
        hasIconOrEmoji = true;
        return;
      }
      for (const c of node.children || []) inspectNode(c);
    }
  }

  for (const child of children || []) {
    inspectNode(child);
  }

  return { hasIconOrEmoji, hasReadableText };
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'require accessibilityRole/role on interactive pressables and accessibilityLabel on icon/emoji-only pressables',
    },
    schema: [],
    messages: {
      missingAccessibilityRole:
        '<{{tag}}> must specify an accessibilityRole or role (e.g. accessibilityRole="button") for screen readers.',
      missingAccessibilityLabel:
        '<{{tag}}> with icon or emoji-only content must specify an accessibilityLabel.',
    },
  },
  create(context) {
    return {
      JSXElement(node) {
        const opening = node.openingElement;
        const tag = getJsxTagName(opening);
        if (!tag) return;

        if (
          ROLE_REQUIRED_TAGS.has(tag) &&
          !findAttr(opening, 'accessibilityRole') &&
          !findAttr(opening, 'role')
        ) {
          context.report({
            node: opening,
            messageId: 'missingAccessibilityRole',
            data: { tag },
          });
        }

        if (LABEL_CHECK_TAGS.has(tag) && !hasNonEmptyLabelAttr(opening)) {
          const { hasIconOrEmoji, hasReadableText } = analyzeChildren(node.children);
          if (hasIconOrEmoji && !hasReadableText) {
            context.report({
              node: opening,
              messageId: 'missingAccessibilityLabel',
              data: { tag },
            });
          }
        }
      },
    };
  },
};
