import React from 'react';
import renderer, { act } from 'react-test-renderer';

// Mock WebView
jest.mock('react-native-webview', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    __esModule: true,
    WebView: (props: any) => React.createElement(View, props),
  };
});

let mockExportMarkdownIt = true;
const mockMarkdownCalls: Array<{
  content: unknown;
  rules: unknown;
  style: unknown;
  markdownit: unknown;
}> = [];
const mockMarkdownItCalls: Array<{ options: unknown; instance: object }> = [];

// Mock Markdown
jest.mock('react-native-markdown-display', () => {
  const React = require('react');
  const { Text } = require('react-native');
  class MockMarkdownIt {
    options: unknown;
    constructor(options: unknown) {
      this.options = options;
      mockMarkdownItCalls.push({ options, instance: this });
    }
  }
  return {
    __esModule: true,
    get MarkdownIt() {
      return mockExportMarkdownIt ? MockMarkdownIt : undefined;
    },
    default: (props: any) => {
      mockMarkdownCalls.push({
        content: props.children,
        rules: props.rules,
        style: props.style,
        markdownit: props.markdownit,
      });
      return React.createElement(Text, { testID: 'markdown-mock' }, props.children);
    },
  };
});

import RichText from '../components/chat/RichText';
import { THEME_COLORS, getTypeScale } from '../utils/theme';

describe('RichText component', () => {
  beforeEach(() => {
    mockMarkdownCalls.length = 0;
  });

  it('renders markdown and latex segments correctly', () => {
    let component: any;
    act(() => {
      component = renderer.create(
        <RichText content="Hello $x^2$ world $$\n\\int y dy\n$$" />
      );
    });

    const tree = component.toJSON();
    expect(tree).not.toBeNull();
  });

  it('reuses cached rules and style references across 40 identical RichText instances', () => {
    const trees: renderer.ReactTestRenderer[] = [];
    act(() => {
      for (let i = 0; i < 40; i++) {
        trees.push(renderer.create(<RichText content={`**Message ${i}**`} />));
      }
    });

    expect(mockMarkdownCalls).toHaveLength(40);
    const uniqueRules = new Set(mockMarkdownCalls.map((call) => call.rules));
    const uniqueStyles = new Set(mockMarkdownCalls.map((call) => call.style));
    const uniqueMarkdownIt = new Set(mockMarkdownCalls.map((call) => call.markdownit));
    expect(uniqueRules.size).toBe(1);
    expect(uniqueStyles.size).toBe(1);
    expect(uniqueMarkdownIt.size).toBe(1);
    expect(mockMarkdownItCalls).toHaveLength(1);
    expect(mockMarkdownItCalls[0].options).toEqual({ typographer: true });
    expect(mockMarkdownCalls[0].markdownit).toBe(mockMarkdownItCalls[0].instance);

    act(() => {
      for (const tree of trees) {
        tree.unmount();
      }
    });
  });

  it('keeps MarkdownBlock memoized and reuses the shared MarkdownIt instance across updates', () => {
    let tree: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(<RichText content="**Stable content**" />);
    });
    expect(mockMarkdownCalls).toHaveLength(1);
    const firstCall = mockMarkdownCalls[0];

    act(() => {
      tree.update(<RichText content="**Stable content**" />);
    });
    expect(mockMarkdownCalls).toHaveLength(1);

    act(() => {
      tree.update(<RichText content="**Changed content**" />);
    });
    expect(mockMarkdownCalls).toHaveLength(2);
    expect(mockMarkdownCalls[1].markdownit).toBe(firstCall.markdownit);

    act(() => {
      tree.unmount();
    });
  });

  it('falls back cleanly when react-native-markdown-display does not export MarkdownIt', () => {
    const priorMarkdownItCount = mockMarkdownItCalls.length;
    mockExportMarkdownIt = false;
    try {
      jest.isolateModules(() => {
        const IsolatedReact = require('react');
        const isolatedRenderer = require('react-test-renderer');
        const IsolatedRichText = require('../components/chat/RichText').default;
        let tree: renderer.ReactTestRenderer;
        isolatedRenderer.act(() => {
          tree = isolatedRenderer.create(
            IsolatedReact.createElement(IsolatedRichText, { content: '**No MarkdownIt export**' })
          );
        });
        expect(mockMarkdownCalls).toHaveLength(1);
        expect(mockMarkdownCalls[0].markdownit).toBeUndefined();
        expect(mockMarkdownItCalls).toHaveLength(priorMarkdownItCount);
        isolatedRenderer.act(() => {
          tree.unmount();
        });
      });
    } finally {
      mockExportMarkdownIt = true;
    }
  });

  it('produces identical tokens with a reused MarkdownIt instance across 40 rich bubbles', () => {
    const actualDisplay = jest.requireActual('react-native-markdown-display');
    const RealMarkdownIt = actualDisplay.MarkdownIt;
    const bubbles = Array.from({ length: 40 }, (_, i) => {
      const variant = i % 5;
      if (variant === 0) {
        return `### Section ${i}\n\n"Smart quotes" -- and *italic* with **bold** plus [link](https://example.com/${i}).\n\n\`\`\`ts\nconst value${i} = "${i}";\nconsole.log(value${i});\n\`\`\``;
      }
      if (variant === 1) {
        return `> Quote ${i}: it's (c) 2026 -- wait...\n\n- Item A (${i})\n- Item B with \`code_${i}\``;
      }
      if (variant === 2) {
        return `| Col A | Col B |\n| ----- | ----- |\n| row ${i} | **val ${i}** |\n\n1. First ${i}\n2. Second ${i}`;
      }
      if (variant === 3) {
        return `Ref check [docs][ref-${i}] and *nested **emphasis***.\n\n[ref-${i}]: https://example.com/ref/${i} "Title ${i}"`;
      }
      return `Paragraph ${i} with 'single quotes', (tm), and inline \`fn(${i})\`.\n\n\`\`\`python\ndef compute_${i}(x):\n    return x * ${i + 1}\n\`\`\``;
    });

    const shared = new RealMarkdownIt({ typographer: true });
    const baselineFirst = new RealMarkdownIt({ typographer: true }).parse(bubbles[0], {});

    for (const bubble of bubbles) {
      const freshTokens = new RealMarkdownIt({ typographer: true }).parse(bubble, {});
      const sharedTokens = shared.parse(bubble, {});
      expect(sharedTokens).toEqual(freshTokens);
    }

    expect(shared.parse(bubbles[0], {})).toEqual(baselineFirst);
  });

  it('separates cache entries by isStreaming, theme, fontSize, accentColor, and overrides', () => {
    const customColors = { ...THEME_COLORS.berry, text: '#112233' };
    const customSizes = { ...getTypeScale('berry', 'medium'), text: 19 };
    let tree: renderer.ReactTestRenderer;

    act(() => {
      tree = renderer.create(<RichText content="**Hello**" theme="berry" fontSize="medium" accentColor="indigo" isStreaming={false} />);
    });
    const baseCall = mockMarkdownCalls[mockMarkdownCalls.length - 1];

    act(() => {
      tree.update(<RichText content="**Hello**" theme="berry" fontSize="medium" accentColor="indigo" isStreaming={true} />);
    });
    const streamingCall = mockMarkdownCalls[mockMarkdownCalls.length - 1];
    expect(streamingCall.rules).not.toBe(baseCall.rules);
    expect(streamingCall.style).toBe(baseCall.style);

    act(() => {
      tree.update(<RichText content="**Hello**" colors={customColors} sizes={customSizes} accentHex="#ff00aa" isStreaming={false} />);
    });
    const overrideCall = mockMarkdownCalls[mockMarkdownCalls.length - 1];
    expect(overrideCall.rules).not.toBe(baseCall.rules);
    expect(overrideCall.style).not.toBe(baseCall.style);

    act(() => {
      tree.update(<RichText content="**Updated**" colors={customColors} sizes={customSizes} accentHex="#ff00aa" isStreaming={false} />);
    });
    const overrideRepeatCall = mockMarkdownCalls[mockMarkdownCalls.length - 1];
    expect(overrideRepeatCall.rules).toBe(overrideCall.rules);
    expect(overrideRepeatCall.style).toBe(overrideCall.style);

    act(() => {
      tree.unmount();
    });
  });

  it('bypasses Markdown for strictly plain-text segments and matches body/paragraph style', () => {
    const plainSamples = [
      'Hello world',
      'Hello! How can I help?',
      'Yes, everything looks good.',
      '2.5 seconds elapsed.',
      'Sure; let us check.',
      '50/50 split',
      'Emoji 🚀 rocket',
    ];
    const expectedColors = THEME_COLORS.noir;
    const expectedSizes = getTypeScale('noir', 'large');

    for (const sample of plainSamples) {
      mockMarkdownCalls.length = 0;
      let tree: renderer.ReactTestRenderer;
      act(() => {
        tree = renderer.create(
          <RichText content={sample} theme="noir" fontSize="large" />
        );
      });

      expect(mockMarkdownCalls).toHaveLength(0);
      expect(tree!.root.findAllByProps({ testID: 'markdown-mock' })).toHaveLength(0);
      const textNode = tree!.root.findByType('Text' as any);
      expect(textNode.props.children).toBe(sample);
      expect(textNode.props.style).toMatchObject({
        color: expectedColors.text,
        fontSize: expectedSizes.text,
        lineHeight: expectedSizes.lineHeight,
        letterSpacing: expectedSizes.letterSpacing,
        fontWeight: expectedSizes.fontWeight,
        marginTop: 0,
        marginBottom: 8,
      });

      act(() => {
        tree!.unmount();
      });
    }
  });

  it('routes markdown syntax, typographer punctuation, whitespace, and links through Markdown', () => {
    const markdownSamples = [
      '**bold**',
      '*italic*',
      '_under_',
      '`inline`',
      '```ts\nconst x = 1;\n```',
      '```mermaid\ngraph TD\nA-->B\n```',
      '# Heading',
      '[link](https://example.com)',
      '> quote',
      '~~strike~~',
      'a | b',
      '<b>tag</b>',
      'a\\b',
      'line1\nline2',
      'line1\rline2',
      'a - b',
      'a + b',
      'a = b',
      'note: value',
      'http example',
      'www.example.com',
      '1. First item',
      '1.',
      'AT&T',
      "I'm happy to help",
      'He said "hi"',
      'Wait...',
      'Wait.. no',
      'Hi,, there',
      'Really!!!!',
      'What????',
      'Copyright (c) 2026',
      '  leading space',
      'trailing space ',
      'a\tb',
      '100% done',
      'email@host',
      'x^2',
      '{obj}',
    ];

    for (const sample of markdownSamples) {
      mockMarkdownCalls.length = 0;
      let tree: renderer.ReactTestRenderer;
      act(() => {
        tree = renderer.create(<RichText content={sample} />);
      });

      expect(mockMarkdownCalls.length).toBeGreaterThan(0);

      act(() => {
        tree!.unmount();
      });
    }
  });
});
