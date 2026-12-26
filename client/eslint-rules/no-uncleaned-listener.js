'use strict';

const EFFECT_HOOKS = new Set(['useEffect', 'useLayoutEffect']);
const RN_SUB_OBJECTS = new Set([
  'AppState',
  'Keyboard',
  'NetInfo',
  'BackHandler',
  'AccessibilityInfo',
  'DeviceEventEmitter',
]);
const RN_SUB_METHODS = new Set(['addEventListener', 'addListener']);
const DOM_TARGETS = new Set(['document', 'window']);
const GLOBAL_HOLDERS = new Set(['globalThis', 'window', 'self', 'global']);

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
  if (!member.computed && member.property && member.property.type === 'Identifier') {
    return member.property.name;
  }
  if (member.computed && member.property && member.property.type === 'Literal' && typeof member.property.value === 'string') {
    return member.property.value;
  }
  return null;
}

function isEffectHookCall(node) {
  const callee = unwrapExpression(node.callee);
  if (!callee) return false;
  if (callee.type === 'Identifier') {
    return EFFECT_HOOKS.has(callee.name);
  }
  if (callee.type === 'MemberExpression') {
    const obj = unwrapExpression(callee.object);
    const prop = getPropertyName(callee);
    return Boolean(obj && obj.type === 'Identifier' && obj.name === 'React' && prop && EFFECT_HOOKS.has(prop));
  }
  return false;
}

function hasOnceOption(callNode) {
  const opts = callNode.arguments[2];
  const expr = unwrapExpression(opts);
  if (!expr || expr.type !== 'ObjectExpression') return false;
  return expr.properties.some(
    (p) =>
      p.type === 'Property' &&
      !p.computed &&
      p.key &&
      p.key.type === 'Identifier' &&
      p.key.name === 'once' &&
      p.value &&
      p.value.type === 'Literal' &&
      p.value.value === true
  );
}

function hasSignalOption(callNode) {
  const opts = callNode.arguments[2];
  const expr = unwrapExpression(opts);
  if (!expr || expr.type !== 'ObjectExpression') return false;
  return expr.properties.some(
    (p) => p.type === 'Property' && !p.computed && p.key && p.key.type === 'Identifier' && p.key.name === 'signal'
  );
}

function classifySubscription(callNode) {
  const callee = unwrapExpression(callNode.callee);
  if (!callee) return null;

  if (callee.type === 'Identifier' && callee.name === 'setInterval') {
    return { kind: 'interval', label: 'setInterval' };
  }
  if (callee.type === 'MemberExpression') {
    const obj = unwrapExpression(callee.object);
    const prop = getPropertyName(callee);
    if (!obj || !prop) return null;

    if (obj.type === 'Identifier' && GLOBAL_HOLDERS.has(obj.name) && prop === 'setInterval') {
      return { kind: 'interval', label: `${obj.name}.setInterval` };
    }
    if (obj.type === 'Identifier' && RN_SUB_OBJECTS.has(obj.name) && RN_SUB_METHODS.has(prop)) {
      return { kind: 'rn', label: `${obj.name}.${prop}`, isNetInfo: obj.name === 'NetInfo' };
    }
    if (obj.type === 'Identifier' && DOM_TARGETS.has(obj.name) && prop === 'addEventListener') {
      if (hasOnceOption(callNode)) return null;
      return { kind: 'dom', label: `${obj.name}.addEventListener`, hasSignal: hasSignalOption(callNode) };
    }
  }
  return null;
}

function getAssignedVarName(callNode, ancestors) {
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const anc = ancestors[i];
    if (anc.type === 'VariableDeclarator' && anc.id && anc.id.type === 'Identifier') {
      return anc.id.name;
    }
    if (anc.type === 'AssignmentExpression' && anc.left && anc.left.type === 'Identifier') {
      return anc.left.name;
    }
    if (anc.type === 'BlockStatement' || anc.type === 'ReturnStatement') break;
  }
  return null;
}

function walkNode(node, visitorKeys, onNode, stopAtFunctions = false) {
  if (!node || typeof node !== 'object') return;
  onNode(node);
  if (
    stopAtFunctions &&
    (node.type === 'FunctionDeclaration' ||
      node.type === 'FunctionExpression' ||
      node.type === 'ArrowFunctionExpression')
  ) {
    return;
  }
  const keys = visitorKeys[node.type] || [];
  for (const key of keys) {
    if (key === 'typeAnnotation') continue;
    const child = node[key];
    if (Array.isArray(child)) {
      for (const item of child) {
        if (item && typeof item.type === 'string') {
          walkNode(item, visitorKeys, onNode, stopAtFunctions);
        }
      }
    } else if (child && typeof child.type === 'string') {
      walkNode(child, visitorKeys, onNode, stopAtFunctions);
    }
  }
}

function collectLocalHelpers(bodyNode, visitorKeys) {
  const helpers = new Map();
  if (!bodyNode || bodyNode.type !== 'BlockStatement') return helpers;
  for (const stmt of bodyNode.body) {
    if (stmt.type === 'FunctionDeclaration' && stmt.id && stmt.id.type === 'Identifier') {
      helpers.set(stmt.id.name, stmt);
    } else if (stmt.type === 'VariableDeclaration') {
      for (const decl of stmt.declarations) {
        if (decl.id && decl.id.type === 'Identifier' && decl.init) {
          const init = unwrapExpression(decl.init);
          if (init && (init.type === 'ArrowFunctionExpression' || init.type === 'FunctionExpression')) {
            helpers.set(decl.id.name, init);
          }
        }
      }
    }
  }
  void visitorKeys;
  return helpers;
}

function analyzeCleanup(cleanupRoot, localHelpers, visitorKeys) {
  const info = {
    hasClearInterval: false,
    hasRemove: false,
    hasRemoveEventListener: false,
    hasAbort: false,
    calledIdentifiers: new Set(),
    returnedDirectly: null,
  };

  if (!cleanupRoot) return info;

  const unwrapped = unwrapExpression(cleanupRoot);
  if (unwrapped && unwrapped.type === 'Identifier') {
    info.returnedDirectly = unwrapped.name;
    if (localHelpers.has(unwrapped.name)) {
      analyzeCleanup(localHelpers.get(unwrapped.name), localHelpers, visitorKeys);
      const helperInfo = analyzeCleanupBody(localHelpers.get(unwrapped.name), localHelpers, visitorKeys, new Set([unwrapped.name]));
      return { ...info, ...helperInfo, returnedDirectly: unwrapped.name };
    }
    return info;
  }

  if (unwrapped && unwrapped.type === 'MemberExpression') {
    const prop = getPropertyName(unwrapped);
    if (prop === 'remove') info.hasRemove = true;
    return info;
  }

  if (unwrapped && (unwrapped.type === 'ArrowFunctionExpression' || unwrapped.type === 'FunctionExpression' || unwrapped.type === 'FunctionDeclaration')) {
    return analyzeCleanupBody(unwrapped, localHelpers, visitorKeys, new Set());
  }

  return info;
}

function analyzeCleanupBody(fnNode, localHelpers, visitorKeys, visited) {
  const info = {
    hasClearInterval: false,
    hasRemove: false,
    hasRemoveEventListener: false,
    hasAbort: false,
    calledIdentifiers: new Set(),
    returnedDirectly: null,
  };

  walkNode(fnNode.body, visitorKeys, (node) => {
    if (node.type === 'CallExpression') {
      const callee = unwrapExpression(node.callee);
      if (!callee) return;
      if (callee.type === 'Identifier') {
        info.calledIdentifiers.add(callee.name);
        if (callee.name === 'clearInterval') {
          info.hasClearInterval = true;
        }
        if (localHelpers.has(callee.name) && !visited.has(callee.name)) {
          visited.add(callee.name);
          const sub = analyzeCleanupBody(localHelpers.get(callee.name), localHelpers, visitorKeys, visited);
          info.hasClearInterval = info.hasClearInterval || sub.hasClearInterval;
          info.hasRemove = info.hasRemove || sub.hasRemove;
          info.hasRemoveEventListener = info.hasRemoveEventListener || sub.hasRemoveEventListener;
          info.hasAbort = info.hasAbort || sub.hasAbort;
          for (const id of sub.calledIdentifiers) info.calledIdentifiers.add(id);
        }
      } else if (callee.type === 'MemberExpression') {
        const prop = getPropertyName(callee);
        const target = unwrapExpression(callee.object);
        if (target && target.type === 'Identifier') info.calledIdentifiers.add(target.name);
        if (prop === 'clearInterval') info.hasClearInterval = true;
        if (prop === 'remove' || prop === 'unsubscribe') info.hasRemove = true;
        if (prop === 'removeEventListener') info.hasRemoveEventListener = true;
        if (prop === 'abort') info.hasAbort = true;
      }
    }
  });

  return info;
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'require cleanup return for listeners and setInterval inside useEffect',
    },
    schema: [],
    messages: {
      uncleanedListener:
        '{{label}} registered inside useEffect must be cleaned up (.remove(), removeEventListener(), clearInterval(), or unsubscribe) in the effect return function.',
    },
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode();
    const visitorKeys = sourceCode.visitorKeys || {};

    return {
      CallExpression(node) {
        if (!isEffectHookCall(node)) return;
        const effectCb = unwrapExpression(node.arguments[0]);
        if (
          !effectCb ||
          (effectCb.type !== 'ArrowFunctionExpression' && effectCb.type !== 'FunctionExpression')
        ) {
          return;
        }
        if (!effectCb.body) return;

        const localHelpers = collectLocalHelpers(effectCb.body, visitorKeys);
        const cleanupReturns = [];
        const subscriptions = [];

        if (effectCb.body.type === 'BlockStatement') {
          for (const stmt of effectCb.body.body) {
            if (stmt.type === 'ReturnStatement' && stmt.argument) {
              cleanupReturns.push(stmt.argument);
            }
          }
        } else {
          // Expression-body arrow returning subscription directly, e.g. `useEffect(() => NetInfo.addEventListener(fn), [])`
          const expr = unwrapExpression(effectCb.body);
          if (expr && expr.type === 'CallExpression') {
            const sub = classifySubscription(expr);
            if (sub && sub.isNetInfo) return;
          }
        }

        const cleanupInfos = cleanupReturns.map((arg) => analyzeCleanup(arg, localHelpers, visitorKeys));
        const cleanupRanges = cleanupReturns.map((arg) => arg.range);

        function isInsideCleanup(n) {
          if (!n.range) return false;
          return cleanupRanges.some(([s, e]) => n.range[0] >= s && n.range[1] <= e);
        }

        function collectSubscriptions(cur, ancestors) {
          if (!cur || typeof cur !== 'object') return;
          if (isInsideCleanup(cur)) return;

          if (cur.type === 'CallExpression') {
            const sub = classifySubscription(cur);
            if (sub) {
              const assignedVar = getAssignedVarName(cur, ancestors);
              subscriptions.push({ node: cur, sub, assignedVar });
            }
          }

          if (
            cur !== effectCb.body &&
            (cur.type === 'FunctionDeclaration' ||
              cur.type === 'FunctionExpression' ||
              cur.type === 'ArrowFunctionExpression')
          ) {
            // Only inspect local helper bodies defined directly in the effect (not arbitrary callbacks like setTimeout)
            const parent = ancestors[ancestors.length - 1];
            const isTopHelper =
              (cur.type === 'FunctionDeclaration' && parent === effectCb.body) ||
              (parent &&
                parent.type === 'VariableDeclarator' &&
                ancestors[ancestors.length - 2] &&
                ancestors[ancestors.length - 3] === effectCb.body);
            if (!isTopHelper) return;
          }

          const keys = visitorKeys[cur.type] || [];
          const nextAncestors = ancestors.concat(cur);
          for (const key of keys) {
            if (key === 'typeAnnotation') continue;
            const child = cur[key];
            if (Array.isArray(child)) {
              for (const item of child) {
                if (item && typeof item.type === 'string') {
                  collectSubscriptions(item, nextAncestors);
                }
              }
            } else if (child && typeof child.type === 'string') {
              collectSubscriptions(child, nextAncestors);
            }
          }
        }

        collectSubscriptions(effectCb.body, [effectCb]);

        for (const item of subscriptions) {
          const { node: callNode, sub, assignedVar } = item;
          const isCleaned = cleanupInfos.some((c) => {
            if (sub.kind === 'interval') return c.hasClearInterval;
            if (sub.kind === 'dom') return c.hasRemoveEventListener || (sub.hasSignal && c.hasAbort);
            if (sub.kind === 'rn') {
              if (c.hasRemove) return true;
              if (assignedVar && (c.calledIdentifiers.has(assignedVar) || c.returnedDirectly === assignedVar)) {
                return true;
              }
              return false;
            }
            return false;
          });

          if (!isCleaned) {
            context.report({
              node: callNode,
              messageId: 'uncleanedListener',
              data: { label: sub.label },
            });
          }
        }
      },
    };
  },
};
