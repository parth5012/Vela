'use strict';

const DIRECTIVE_PATTERN =
  /^\s*(eslint-disable|eslint-enable|eslint-env|@ts-ignore|@ts-expect-error|@ts-nocheck|prettier-ignore|istanbul|c8\s|coverage\s|global\s|type:|@flow|jsx\s|@jsx|jest-environment|@generated)/i;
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
    const sourceCode = context.sourceCode;
    const catchOnlyCommentRanges = [];

    return {
      CatchClause(node) {
        if (node.body.body.length === 0) {
          catchOnlyCommentRanges.push(node.body.range);
        }
      },
      'Program:exit'() {
        const comments = sourceCode.getAllComments();
        comments.forEach((comment, index) => {
          if (DIRECTIVE_PATTERN.test(comment.value)) return;
          if (index === 0 && LICENSE_PATTERN.test(comment.value)) return;
          const inCatchOnlyBlock = catchOnlyCommentRanges.some(
            ([start, end]) => comment.range[0] >= start && comment.range[1] <= end,
          );
          if (inCatchOnlyBlock) return;
          context.report({ loc: comment.loc, messageId: 'noComment' });
        });
      },
    };
  },
};
