'use strict';

const UI_PATH = /(?:^|\/)(?:app|components)\//;
const TEST_OR_FIXTURE_PATH =
  /(?:^|\/)(?:__tests__|__mocks__|fixtures?)\/|\.(?:test|spec|eval)\.[jt]sx?$/i;
const SAFE_AREA_REFS = new Set(['useSafeAreaInsets', 'SafeAreaView', 'SafeAreaProvider']);
const ABSOLUTE_FILL_PROPS = new Set(['absoluteFill', 'absoluteFillObject']);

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

function getKeyName(key, computed) {
  if (!key || computed) return null;
  if (key.type === 'Identifier') return key.name;
  if (key.type === 'Literal' && typeof key.value === 'string') return key.value;
  return null;
}

function isStaticPositionValue(node, expected) {
  const expr = unwrapExpression(node);
  if (!expr) return false;
  if (expr.type === 'Literal') return expr.value === expected;
  if (
    expr.type === 'TemplateLiteral' &&
    expr.expressions.length === 0 &&
    expr.quasis.length === 1
  ) {
    return expr.quasis[0].value.cooked === expected;
  }
  return false;
}

function isStyleSheetAbsoluteFill(node) {
  const expr = unwrapExpression(node);
  if (!expr || expr.type !== 'MemberExpression') return false;
  const obj = unwrapExpression(expr.object);
  const prop = getPropertyName(expr);
  return Boolean(obj && obj.type === 'Identifier' && obj.name === 'StyleSheet' && prop && ABSOLUTE_FILL_PROPS.has(prop));
}

function getJsxTagName(openingElement) {
  if (!openingElement || !openingElement.name) return null;
  if (openingElement.name.type === 'JSXIdentifier') return openingElement.name.name;
  if (openingElement.name.type === 'JSXMemberExpression' && openingElement.name.property) {
    return openingElement.name.property.name;
  }
  return null;
}

function findEnclosingFunctionScope(node, sourceCode) {
  const ancestors = sourceCode.getAncestors ? sourceCode.getAncestors(node) : [];
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const anc = ancestors[i];
    if (
      anc.type === 'FunctionDeclaration' ||
      anc.type === 'FunctionExpression' ||
      anc.type === 'ArrowFunctionExpression'
    ) {
      return anc;
    }
  }
  return null;
}

function extractStyleRefsFromExpr(expr, out) {
  const node = unwrapExpression(expr);
  if (!node) return;
  if (node.type === 'Identifier') {
    out.push(node.name);
  } else if (node.type === 'MemberExpression') {
    const obj = unwrapExpression(node.object);
    const prop = getPropertyName(node);
    if (obj && obj.type === 'Identifier' && prop) {
      out.push(`${obj.name}.${prop}`);
    }
  } else if (node.type === 'ArrayExpression') {
    for (const el of node.elements) {
      if (el) extractStyleRefsFromExpr(el, out);
    }
  } else if (node.type === 'LogicalExpression') {
    extractStyleRefsFromExpr(node.right, out);
  } else if (node.type === 'ConditionalExpression') {
    extractStyleRefsFromExpr(node.consequent, out);
    extractStyleRefsFromExpr(node.alternate, out);
  }
}

function exprHasInlineRelative(expr) {
  const node = unwrapExpression(expr);
  if (!node) return false;
  if (node.type === 'ObjectExpression') {
    return node.properties.some(
      (p) =>
        p.type === 'Property' &&
        getKeyName(p.key, p.computed) === 'position' &&
        isStaticPositionValue(p.value, 'relative')
    );
  }
  if (node.type === 'ArrayExpression') {
    return node.elements.some((el) => el && exprHasInlineRelative(el));
  }
  return false;
}

function findEnclosingStyleKey(node, sourceCode) {
  const ancestors = sourceCode.getAncestors ? sourceCode.getAncestors(node) : [];
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const anc = ancestors[i];
    if (anc.type === 'JSXAttribute') return null;
    if (anc.type === 'Property' && anc.value && anc.value.type === 'ObjectExpression') {
      const key = getKeyName(anc.key, anc.computed);
      if (!key) continue;
      const parent = i > 0 ? ancestors[i - 1] : null;
      const grandParent = i > 1 ? ancestors[i - 2] : null;
      if (
        parent &&
        parent.type === 'ObjectExpression' &&
        grandParent &&
        grandParent.type === 'CallExpression' &&
        grandParent.callee?.type === 'MemberExpression' &&
        grandParent.callee.object?.name === 'StyleSheet'
      ) {
        const decl = i > 2 ? ancestors[i - 3] : null;
        if (decl && decl.type === 'VariableDeclarator' && decl.id?.type === 'Identifier') {
          return `${decl.id.name}.${key}`;
        }
      }
      return key;
    }
    if (anc.type === 'VariableDeclarator' && anc.id?.type === 'Identifier') {
      return anc.id.name;
    }
  }
  return null;
}

module.exports = {
  meta: {
    type: 'suggestion',
    docs: {
      description: 'require safe-area awareness in UI files using position: "absolute" or StyleSheet.absoluteFill outside bounded relative containers',
    },
    schema: [],
    messages: {
      floatingNeedsSafeArea:
        'UI overlays using position: "absolute" or StyleSheet.absoluteFill must reference useSafeAreaInsets, SafeAreaView, or SafeAreaProvider in the enclosing component/container to avoid overlapping system bars.',
    },
  },
  create(context) {
    const filename = (context.filename || context.getFilename() || '').replace(/\\/g, '/');
    if (!UI_PATH.test(filename) || TEST_OR_FIXTURE_PATH.test(filename)) {
      return {};
    }

    const sourceCode = context.sourceCode ?? context.getSourceCode();
    const safeAreaFns = new Set();
    const relativeStyleKeys = new Set();
    const styleUsageContexts = new Map();
    const inlineAbsoluteReports = [];
    const styleAbsoluteEntries = [];

    function markFnSafeArea(node) {
      const fn = findEnclosingFunctionScope(node, sourceCode);
      if (fn) safeAreaFns.add(fn);
    }

    function hasSafeOrRelativeAncestor(jsxNode, isModalBackdrop) {
      const ancestors = sourceCode.getAncestors ? sourceCode.getAncestors(jsxNode) : [];
      for (let i = ancestors.length - 1; i >= 0; i--) {
        const anc = ancestors[i];
        if (anc.type !== 'JSXElement') continue;
        const tag = getJsxTagName(anc.openingElement);
        if (tag && SAFE_AREA_REFS.has(tag)) return true;
        if (isModalBackdrop && tag === 'Modal') return true;
        const styleAttr = (anc.openingElement.attributes || []).find(
          (a) => a.type === 'JSXAttribute' && a.name?.name === 'style'
        );
        if (styleAttr && styleAttr.value?.type === 'JSXExpressionContainer') {
          const expr = styleAttr.value.expression;
          if (exprHasInlineRelative(expr)) return true;
          const refs = [];
          extractStyleRefsFromExpr(expr, refs);
          if (refs.some((r) => relativeStyleKeys.has(r))) return true;
        }
      }
      return false;
    }

    function checkJsxStyleAbsolute(node, isAbsoluteFill) {
      const ancestors = sourceCode.getAncestors ? sourceCode.getAncestors(node) : [];
      const jsxOpening = [...ancestors].reverse().find((a) => a.type === 'JSXOpeningElement');
      const jsxEl = [...ancestors].reverse().find((a) => a.type === 'JSXElement');
      const fn = findEnclosingFunctionScope(node, sourceCode);
      inlineAbsoluteReports.push({
        reportNode: node,
        jsxEl,
        fn,
        isModalBackdrop: Boolean(isAbsoluteFill && jsxOpening && (!jsxEl?.children || jsxEl.children.length === 0)),
      });
    }

    return {
      Identifier(node) {
        if (SAFE_AREA_REFS.has(node.name)) {
          markFnSafeArea(node);
        }
      },
      JSXIdentifier(node) {
        if (SAFE_AREA_REFS.has(node.name)) {
          markFnSafeArea(node);
        }
      },
      JSXAttribute(node) {
        if (node.name?.name !== 'style' || node.value?.type !== 'JSXExpressionContainer') return;
        const expr = node.value.expression;
        const refs = [];
        extractStyleRefsFromExpr(expr, refs);
        const fn = findEnclosingFunctionScope(node, sourceCode);
        const ancestors = sourceCode.getAncestors ? sourceCode.getAncestors(node) : [];
        const jsxEl = [...ancestors].reverse().find((a) => a.type === 'JSXElement');
        for (const ref of refs) {
          if (!styleUsageContexts.has(ref)) styleUsageContexts.set(ref, []);
          styleUsageContexts.get(ref).push({ fn, jsxEl });
        }
      },
      Property(node) {
        if (node.computed || !node.key) return;
        const keyName = getKeyName(node.key, node.computed);
        if (keyName !== 'position') return;

        if (isStaticPositionValue(node.value, 'relative')) {
          const styleKey = findEnclosingStyleKey(node, sourceCode);
          if (styleKey) relativeStyleKeys.add(styleKey);
          return;
        }

        if (isStaticPositionValue(node.value, 'absolute')) {
          const styleKey = findEnclosingStyleKey(node, sourceCode);
          if (styleKey) {
            styleAbsoluteEntries.push({
              reportNode: node,
              styleKey,
              fn: findEnclosingFunctionScope(node, sourceCode),
            });
          } else {
            checkJsxStyleAbsolute(node, false);
          }
        }
      },
      SpreadElement(node) {
        if (!isStyleSheetAbsoluteFill(node.argument)) return;
        const styleKey = findEnclosingStyleKey(node, sourceCode);
        if (styleKey) {
          styleAbsoluteEntries.push({
            reportNode: node,
            styleKey,
            fn: findEnclosingFunctionScope(node, sourceCode),
          });
        } else {
          checkJsxStyleAbsolute(node, true);
        }
      },
      MemberExpression(node) {
        if (!isStyleSheetAbsoluteFill(node)) return;
        const ancestors = sourceCode.getAncestors ? sourceCode.getAncestors(node) : [];
        const parent = ancestors[ancestors.length - 1];
        if (parent && parent.type === 'SpreadElement') return;
        const inStyleAttr = ancestors.some(
          (a) => a.type === 'JSXAttribute' && a.name?.name === 'style'
        );
        if (inStyleAttr) {
          checkJsxStyleAbsolute(node, true);
        }
      },
      'Program:exit'() {
        for (const item of inlineAbsoluteReports) {
          if (item.fn && safeAreaFns.has(item.fn)) continue;
          if (item.jsxEl && hasSafeOrRelativeAncestor(item.jsxEl, item.isModalBackdrop)) continue;
          context.report({ node: item.reportNode, messageId: 'floatingNeedsSafeArea' });
        }

        for (const entry of styleAbsoluteEntries) {
          if (entry.fn && safeAreaFns.has(entry.fn)) continue;
          const usages = styleUsageContexts.get(entry.styleKey) || [];
          if (usages.length > 0) {
            const allUsagesSafe = usages.every(
              (u) =>
                (u.fn && safeAreaFns.has(u.fn)) ||
                (u.jsxEl && hasSafeOrRelativeAncestor(u.jsxEl, false))
            );
            if (allUsagesSafe) continue;
          }
          context.report({ node: entry.reportNode, messageId: 'floatingNeedsSafeArea' });
        }
      },
    };
  },
};
