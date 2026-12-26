'use strict';

const ALLOWED_FILES =
  /(?:^|\/)(?:utils\/theme\.ts|utils\/elevation\.ts|components\/ui\/settingsKitStyles\.ts)$/;
const THEME_OR_PALETTE_FILE =
  /(?:^|\/)[^/]*(?:theme|palette)[^/]*\.[jt]sx?$/i;
const TEST_OR_FIXTURE_PATH =
  /(?:^|\/)(?:__tests__|__mocks__|fixtures?)\/|\.(?:test|spec|eval)\.[jt]sx?$/i;

const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const RGB_COLOR = /^rgba?\(\s*[^)]+\)$/i;
const TRANSLUCENT_BLACK_SCRIM =
  /^rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*(?:0?\.\d+|\.\d+|0(?:\.0+)?)\s*\)$/i;

function isDisallowedColorString(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (HEX_COLOR.test(trimmed)) return true;
  if (RGB_COLOR.test(trimmed)) {
    if (TRANSLUCENT_BLACK_SCRIM.test(trimmed)) return false;
    return true;
  }
  return false;
}

function isColorOrStyleAttrName(name) {
  if (!name) return false;
  return (
    name === 'style' ||
    /Style$/.test(name) ||
    /color/i.test(name) ||
    name === 'fill' ||
    name === 'stroke' ||
    name === 'colors'
  );
}

function isStyleColorPropName(name) {
  if (!name) return false;
  return (
    name === 'fill' ||
    name === 'stroke' ||
    name === 'colors' ||
    /color$/i.test(name)
  );
}

function getPropertyKeyName(prop) {
  if (!prop || prop.type !== 'Property' || prop.computed) return null;
  if (prop.key.type === 'Identifier') return prop.key.name;
  if (prop.key.type === 'Literal' && typeof prop.key.value === 'string') return prop.key.value;
  return null;
}

function isStyleSheetCreateCall(node) {
  return (
    node &&
    node.type === 'CallExpression' &&
    node.callee &&
    node.callee.type === 'MemberExpression' &&
    !node.callee.computed &&
    node.callee.object &&
    node.callee.object.type === 'Identifier' &&
    node.callee.object.name === 'StyleSheet' &&
    node.callee.property &&
    node.callee.property.type === 'Identifier' &&
    node.callee.property.name === 'create'
  );
}

function isInAllowedColorContext(node) {
  let cur = node;
  let enclosingColorProp = false;
  while (cur.parent) {
    const parent = cur.parent;
    if (parent.type === 'Property' && (cur === parent.value || cur.parent?.type === 'ArrayExpression')) {
      const key = getPropertyKeyName(parent);
      if (isStyleColorPropName(key)) {
        enclosingColorProp = true;
      }
    }
    if (parent.type === 'ArrayExpression') {
      const arrParent = parent.parent;
      if (arrParent && arrParent.type === 'Property' && arrParent.value === parent) {
        if (isStyleColorPropName(getPropertyKeyName(arrParent))) {
          enclosingColorProp = true;
        }
      }
    }
    if (parent.type === 'JSXAttribute' && parent.name && parent.name.type === 'JSXIdentifier') {
      return isColorOrStyleAttrName(parent.name.name);
    }
    if (isStyleSheetCreateCall(parent)) {
      return true;
    }
    cur = parent;
  }
  return enclosingColorProp;
}

module.exports = {
  meta: {
    type: 'suggestion',
    docs: {
      description: 'disallow hardcoded hex and rgb/rgba color literals in UI styles, style objects, and color props',
    },
    schema: [],
    messages: {
      noHardcodedColor:
        'Avoid hardcoded color "{{value}}"; use theme tokens from useAurora() / utils/theme.ts instead.',
    },
  },
  create(context) {
    const filename = (context.filename || context.getFilename() || '').replace(/\\/g, '/');
    if (
      ALLOWED_FILES.test(filename) ||
      THEME_OR_PALETTE_FILE.test(filename) ||
      TEST_OR_FIXTURE_PATH.test(filename)
    ) {
      return {};
    }

    function checkStringValue(node, value) {
      if (!isDisallowedColorString(value)) return;
      if (!isInAllowedColorContext(node)) return;
      context.report({
        node,
        messageId: 'noHardcodedColor',
        data: { value: value.trim() },
      });
    }

    return {
      Literal(node) {
        if (typeof node.value === 'string') {
          checkStringValue(node, node.value);
        }
      },
      TemplateLiteral(node) {
        if (node.expressions.length === 0 && node.quasis.length === 1) {
          checkStringValue(node, node.quasis[0].value.cooked || '');
        }
      },
    };
  },
};
