'use strict';

const DIRECTIVE_PATTERN =
  /^\s*(?:\*\s*)?(eslint-disable|eslint-enable|eslint-env|eslint(?:\s|$)|@ts-ignore|@ts-expect-error|@ts-nocheck|@ts-check|prettier-ignore|istanbul|c8\s|v8\s+ignore|v8\s|coverage\s|global\s|type:|@flow|jsx\s|@jsx|@?jest-environment|@generated|\/\s*<reference\b)/i;
const LICENSE_PATTERN = /copyright|license|@license/i;

module.exports = {
  meta: {
    type: 'suggestion',
    docs: {
      description: 'disallow comments in production client code',
    },
    schema: [],
    messages: {
      noComment:
        'Comments are banned in production client code; encode the constraint in code, naming, types, or a test instead (catch-block reasons and license headers are exempt).',
    },
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode();
    const catchOnlyCommentRanges = [];

    return {
      CatchClause(node) {
        if (node.body && node.body.body && node.body.body.length === 0) {
          catchOnlyCommentRanges.push(node.body.range);
        }
      },
      'Program:exit'() {
        const comments = sourceCode.getAllComments();
        let sawNonDirectiveHeader = false;
        for (const comment of comments) {
          if (comment.type === 'Shebang') continue;
          if (DIRECTIVE_PATTERN.test(comment.value)) continue;
          if (!sawNonDirectiveHeader && LICENSE_PATTERN.test(comment.value)) {
            sawNonDirectiveHeader = true;
            continue;
          }
          sawNonDirectiveHeader = true;
          const inCatchOnlyBlock = catchOnlyCommentRanges.some(
            ([start, end]) => comment.range[0] >= start && comment.range[1] <= end,
          );
          if (inCatchOnlyBlock) continue;
          context.report({ loc: comment.loc, messageId: 'noComment' });
        }
      },
    };
  },
};
