import React, { memo, useEffect, useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import RichText from './RichText';
import BubbleFooter from './BubbleFooter';
import SourceCard from './SourceCard';
import ImageAttachmentView from './ImageAttachmentView';
import { ImageGenerationCard } from './ImageGenerationCard';
import type { Message } from '../../types/chat';
import { useActiveStreamStore } from '../../store/useActiveStreamStore';
import { useChatStore } from '../../store/useChatStore';
import { fetchFullMessageContent } from '../../utils/history';
import type { ThemeName } from '../../utils/theme';
import { FONT_SIZES } from '../../utils/theme';
import { DEFAULT_ELEVATION } from '../../utils/elevation';

export interface MessageItemProps {
  message: Message;
  isUser: boolean;
  colors: any;
  theme?: ThemeName;
  sizes: any;
  aurora: any;
  accentHex: string;
  isLocalMode?: boolean;
  agentName?: string;
  showRaw?: boolean;
  isStreaming?: boolean;
  inViewport?: boolean; // When false, unmounts heavy AST representation to bound heap memory (WF-427-05)
  onLongPress?: () => void;
  onCopyText?: (text: string) => void;
  renderSegment?: (segment: any, idx: number) => React.ReactNode;
  headerSegments?: any[];
  bubbleContent?: any[];
  sources?: any[];
  actionBar?: React.ReactNode;
  compilingIndicator?: React.ReactNode;
  testID?: string;
  showPerfChip?: boolean;
}

/**
 * Recyclable Chat Message Cell component.
 * Implements memory virtualization (WF-427-05): when scrolled outside the active
 * viewport buffer (`inViewport === false`), unmounts expensive RichText AST trees
 * and WebViews, releasing PSS heap allocations.
 */
function MessageItemBase({
  message,
  isUser,
  colors,
  theme,
  sizes,
  aurora,
  accentHex,
  isLocalMode = false,
  agentName = 'Vela',
  showRaw = false,
  isStreaming = false,
  inViewport = true,
  onLongPress,
  onCopyText,
  renderSegment,
  headerSegments = [],
  bubbleContent = [],
  sources = [],
  actionBar,
  compilingIndicator,
  testID,
  showPerfChip,
}: MessageItemProps) {
  const streamingText = useActiveStreamStore((s) =>
    isStreaming && s.streamingMessageId === message.id ? s.streamingText : ''
  );
  const effectiveContent = isStreaming && streamingText ? streamingText : message.content;
  const [loadingFull, setLoadingFull] = useState(false);
  const [loadFullFailed, setLoadFullFailed] = useState(false);

  useEffect(() => {
    setLoadFullFailed(false);
  }, [message.id]);

  const handleLoadFull = async () => {
    const activeThreadId = useChatStore.getState().activeThreadId;
    if (!activeThreadId || loadingFull) return;
    setLoadingFull(true);
    setLoadFullFailed(false);
    try {
      const content = await fetchFullMessageContent(activeThreadId, message.id);
      if (content === null) {
        setLoadFullFailed(true);
      }
    } finally {
      setLoadingFull(false);
    }
  };

  const foldedBytes = message.folded_summary?.omitted_bytes ?? 0;
  const foldedLabel =
    foldedBytes >= 1024
      ? `${(foldedBytes / 1024).toFixed(1)} KB`
      : foldedBytes > 0
        ? `${foldedBytes} B`
        : '';

  return (
    <View
      testID={testID || `message-item-${message.id}`}
      style={[styles.messageRow, isUser ? styles.userRow : styles.assistantRow]}
    >
      <View
        style={{
          flexDirection: 'column',
          alignItems: isUser ? 'flex-end' : 'flex-start',
          width: '100%',
        }}
      >
        {!isUser && inViewport && headerSegments.length > 0 && renderSegment && (
          <View style={styles.thoughtNestingContainer}>
            {headerSegments.map((segment, idx) => renderSegment(segment, idx))}
          </View>
        )}

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={isUser ? 'Your message' : `${isLocalMode ? 'Gemma (Local)' : agentName} message`}
          {...(onLongPress ? { accessibilityHint: 'Long press for options' } : {})}
          onLongPress={onLongPress}
          style={({ pressed }) => [
            styles.bubble,
            isUser ? styles.userBubble : styles.assistantBubble,
            { alignSelf: isUser ? 'flex-end' : 'flex-start' },
            pressed && { opacity: 0.85 },
            !isUser && { backgroundColor: colors.bubbleAssistant, borderColor: colors.bubbleAssistantBorder },
            isUser && { backgroundColor: colors.bubbleUser, borderColor: colors.bubbleUserBorder },
          ]}
        >
          {isUser ? (
            <View style={styles.userSenderHeader}>
              <Text style={[styles.senderLabel, { color: aurora.acc1, fontWeight: '700' }]}>
                You
              </Text>
            </View>
          ) : (
            <View style={styles.senderHeader}>
              <View style={[styles.senderDot, { backgroundColor: aurora.acc1 }]} />
              <Text style={[styles.senderLabel, { color: colors.textMuted }]}>
                {isLocalMode ? 'Gemma (Local)' : agentName === 'Personal Assistant' ? 'Assistant' : agentName}
              </Text>
            </View>
          )}

          {isUser ? (
            <Text
              style={[
                styles.messageText,
                {
                  color: colors.text,
                  fontSize: sizes.text,
                  lineHeight: sizes.lineHeight,
                  letterSpacing: sizes.letterSpacing,
                },
              ]}
            >
              {message.content}
            </Text>
          ) : showRaw ? (
            <Text
              style={[
                styles.rawText,
                // Monospace deliberately skips the scale's tracking — sample
                // code stays uniformly spaced.
                { color: colors.text, fontSize: sizes.text, lineHeight: sizes.lineHeight },
              ]}
            >
              {effectiveContent}
            </Text>
          ) : !inViewport ? (
            // Lightweight virtualization: off-screen cell unmounts rich AST parser
            <Text
              testID="message-ast-unmounted"
              numberOfLines={4}
              style={[
                styles.virtualizedText,
                {
                  color: colors.textMuted,
                  fontSize: sizes.text,
                  lineHeight: sizes.lineHeight,
                  letterSpacing: sizes.letterSpacing,
                },
              ]}
            >
              {effectiveContent}
            </Text>
          ) : bubbleContent.length === 0 ? (
            <RichText
              content={effectiveContent || '…'}
              colors={colors}
              theme={theme}
              sizes={sizes}
              accentHex={accentHex}
              onCopyText={onCopyText}
              isStreaming={isStreaming}
            />
          ) : (
            <View style={{ gap: 8 }}>
              {bubbleContent.map((segment, idx) => {
                if (segment.type === 'text') {
                  return (
                    <RichText
                      key={idx}
                      content={segment.content || ''}
                      colors={colors}
                      theme={theme}
                      sizes={sizes}
                      accentHex={accentHex}
                      onCopyText={onCopyText}
                      isStreaming={isStreaming}
                    />
                  );
                }
                return renderSegment ? renderSegment(segment, idx) : null;
              })}
            </View>
          )}

          {message.attachments && message.attachments.length > 0 && (
            <View style={styles.attachmentsContainer}>
              {message.attachments.map((att, attIdx) => {
                const isGeneratedImage = Boolean(
                  att.id?.startsWith('att-gen-') ||
                  (att.url && att.url.includes('generated-images')) ||
                  (att.storage_path && att.storage_path.includes('generated-images'))
                );

                if (isGeneratedImage) {
                  return (
                    <ImageGenerationCard
                      key={att.id || att.storage_path || attIdx}
                      prompt={att.alt_text || 'Generated image'}
                      imageUri={att.url || att.storage_path}
                      status="completed"
                    />
                  );
                }

                return (
                  <ImageAttachmentView
                    key={att.id || att.storage_path || attIdx}
                    attachment={att}
                    inViewport={inViewport}
                    accentColor={accentHex}
                    isUser={isUser}
                  />
                );
              })}
            </View>
          )}

          {!isUser && !isStreaming && message.folded && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Load full message trace"
              disabled={loadingFull}
              onPress={handleLoadFull}
              style={{
                alignSelf: 'flex-start',
                marginTop: 6,
                paddingHorizontal: 10,
                paddingVertical: 4,
                borderRadius: 999,
                borderWidth: 1,
                borderColor: colors.glassBorder,
                backgroundColor: colors.glass,
                opacity: loadingFull ? 0.6 : 1,
              }}
            >
              <Text style={{ color: colors.textMuted, fontSize: 11, fontWeight: '600' }}>
                {loadingFull
                  ? 'Loading full trace…'
                  : loadFullFailed
                    ? "Couldn't load full trace · Retry"
                    : message.truncated
                      ? 'Load full response'
                      : foldedLabel
                        ? `Work folded · Load full (${foldedLabel})`
                        : 'Work folded · Load full'}
              </Text>
            </Pressable>
          )}

          <BubbleFooter
            messageId={message.id}
            createdAt={message.created_at}
            isUser={isUser}
            isStreaming={isStreaming}
            inViewport={inViewport}
            aurora={aurora}
            colors={colors}
            sizes={sizes}
            showPerfChip={showPerfChip}
          />
        </Pressable>

        {!isUser && inViewport && sources.length > 0 && (
          <View style={{ marginTop: 8, width: '100%' }}>
            <Text style={[styles.sourcesTitleLabel, { color: colors.textMuted }]}>
              Reference Sources
            </Text>
            <View style={styles.sourcesContainer}>
              {sources.map((src, srcIdx) => (
                <SourceCard
                  key={srcIdx}
                  src={src}
                  colors={colors}
                  sizes={sizes}
                  accentHex={accentHex}
                />
              ))}
            </View>
          </View>
        )}

        {compilingIndicator}
        {actionBar}
      </View>
    </View>
  );
}

const MESSAGE_ITEM_DIRECT_KEYS: ReadonlyArray<keyof MessageItemProps> = [
  'isUser',
  'colors',
  'theme',
  'sizes',
  'accentHex',
  'isLocalMode',
  'agentName',
  'showRaw',
  'isStreaming',
  'inViewport',
  'onLongPress',
  'onCopyText',
  'renderSegment',
  'headerSegments',
  'bubbleContent',
  'sources',
  'actionBar',
  'compilingIndicator',
  'testID',
  'showPerfChip',
];

function isAuroraEqual(prev: any, next: any): boolean {
  if (prev === next) return true;
  if (!prev || !next) return false;
  return (
    prev.acc1 === next.acc1 &&
    prev.acc2 === next.acc2 &&
    prev.glow === next.glow &&
    prev.onAccent === next.onAccent
  );
}

function areMessageItemPropsEqual(prev: MessageItemProps, next: MessageItemProps): boolean {
  if (
    prev.message.id !== next.message.id ||
    prev.message.content !== next.message.content ||
    prev.message.created_at !== next.message.created_at ||
    prev.message.attachments !== next.message.attachments ||
    prev.message.folded !== next.message.folded ||
    prev.message.truncated !== next.message.truncated ||
    prev.message.full_bytes !== next.message.full_bytes ||
    prev.message.folded_summary?.omitted_bytes !== next.message.folded_summary?.omitted_bytes ||
    prev.message.folded_summary?.tool_count !== next.message.folded_summary?.tool_count
  ) {
    return false;
  }
  if (!isAuroraEqual(prev.aurora, next.aurora)) {
    return false;
  }
  for (const key of MESSAGE_ITEM_DIRECT_KEYS) {
    if (prev[key] !== next[key]) {
      return false;
    }
  }
  return true;
}

export const MessageItem = memo(MessageItemBase, areMessageItemPropsEqual);

export default MessageItem;

const styles = StyleSheet.create({
  messageRow: {
    marginVertical: 4,
    paddingHorizontal: 12,
    width: '100%',
  },
  userRow: {
    alignItems: 'flex-end',
  },
  assistantRow: {
    alignItems: 'flex-start',
  },
  bubble: {
    borderRadius: 22,
    borderWidth: 1,
    paddingHorizontal: 18,
    paddingVertical: 14,
    maxWidth: '88%',
    shadowColor: DEFAULT_ELEVATION.e1.shadowColor,
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.06,
    shadowRadius: 10,
    elevation: 2,
  },
  userBubble: {
    borderBottomRightRadius: 6,
    alignSelf: 'flex-end',
    maxWidth: '82%',
  },
  assistantBubble: {
    borderBottomLeftRadius: 6,
    alignSelf: 'flex-start',
    maxWidth: '88%',
  },
  attachmentsContainer: {
    gap: 8,
    marginVertical: 4,
  },
  userSenderHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    marginBottom: 6,
  },
  senderHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 6,
  },
  senderDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  senderLabel: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.3,
  },
  messageText: {
    lineHeight: FONT_SIZES.medium.lineHeight,
    letterSpacing: FONT_SIZES.medium.letterSpacing,
  },
  rawText: {
    lineHeight: FONT_SIZES.medium.lineHeight,
    fontFamily: 'monospace',
  },
  virtualizedText: {
    lineHeight: FONT_SIZES.medium.lineHeight,
  },
  thoughtNestingContainer: {
    width: '100%',
    marginBottom: 6,
  },
  sourcesTitleLabel: {
    fontSize: 11,
    fontWeight: '600',
    marginBottom: 4,
    marginLeft: 4,
    letterSpacing: 0.2,
  },
  sourcesContainer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
});
