'use strict';

const ALLOWLIST_PATTERNS = [/(?:^|\/)utils\/safeJson\.[jt]sx?$/];
const GLOBAL_HOLDERS = new Set(['globalThis', 'window', 'self', 'global']);

function unwrapExpression(node) {
  let cur = node;
  while (cur) {
    if (cur.type === 'ChainExpression') {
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

function isJsonObject(node) {
  const expr = unwrapExpression(node);
  if (!expr) return false;
  if (expr.type === 'Identifier' && expr.name === 'JSON') return true;
  if (expr.type === 'MemberExpression') {
    const obj = unwrapExpression(expr.object);
    return Boolean(obj && obj.type === 'Identifier' && GLOBAL_HOLDERS.has(obj.name) && getPropertyName(expr) === 'JSON');
  }
  return false;
}

function isJsonParseCall(node) {
  const callee = unwrapExpression(node.callee);
  if (!callee || callee.type !== 'MemberExpression') return false;
  return getPropertyName(callee) === 'parse' && isJsonObject(callee.object);
}

function isInsideTryBlock(node, sourceCode) {
  const ancestors = sourceCode.getAncestors ? sourceCode.getAncestors(node) : [];
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const anc = ancestors[i];
    if (
      anc.type === 'FunctionDeclaration' ||
      anc.type === 'FunctionExpression' ||
      anc.type === 'ArrowFunctionExpression'
    ) {
      return false;
    }
    const child = i + 1 < ancestors.length ? ancestors[i + 1] : node;
    if (anc.type === 'TryStatement' && anc.block === child && anc.handler !== null) {
      return true;
    }
  }
  return false;
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'disallow JSON.parse() outside a try/catch block outside utils/safeJson.ts',
    },
    schema: [],
    messages: {
      noRawJsonParse:
        'Wrap JSON.parse() in a try/catch block or use utils/safeJson.ts.',
    },
  },
  create(context) {
    const rawFilename = context.filename ?? (context.getFilename ? context.getFilename() : '');
    const normalized = rawFilename.replace(/\\/g, '/');
    if (ALLOWLIST_PATTERNS.some((pattern) => pattern.test(normalized))) {
      return {};
    }

    const sourceCode = context.sourceCode ?? context.getSourceCode();

    return {
      CallExpression(node) {
        if (!isJsonParseCall(node)) return;
        if (!isInsideTryBlock(node, sourceCode)) {
          context.report({ node, messageId: 'noRawJsonParse' });
        }
      },
    };
  },
};
