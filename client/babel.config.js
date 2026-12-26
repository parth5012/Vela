function transformDynamicImportForJest({ types: t }) {
  return {
    visitor: {
      CallExpression(path) {
        if (path.node.callee.type !== 'Import' || path.node.arguments.length !== 1) return;
        const [arg] = path.node.arguments;
        if (t.isSpreadElement(arg)) return;
        path.replaceWith(
          t.callExpression(
            t.memberExpression(
              t.callExpression(
                t.memberExpression(t.identifier('Promise'), t.identifier('resolve')),
                []
              ),
              t.identifier('then')
            ),
            [t.arrowFunctionExpression([], t.callExpression(t.identifier('require'), [arg]))]
          )
        );
      },
    },
  };
}

module.exports = function (api) {
  api.cache(true);
  return {
    presets: ['babel-preset-expo'],
    plugins: [
      ['inline-import', { extensions: ['.sql'] }]
    ],
    env: {
      test: {
        plugins: [transformDynamicImportForJest],
      },
    },
  };
};