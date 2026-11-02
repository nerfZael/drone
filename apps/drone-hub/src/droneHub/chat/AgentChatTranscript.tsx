import React from 'react';

import {
  ChatSurfaceTranscript,
  type ChatSurfaceTranscriptProps,
  useAgentChatSurfaceAdapter,
} from './ChatSurface';

export type AgentChatTranscriptItemKind =
  | 'message'
  | 'tool'
  | 'pending'
  | 'approval'
  | 'status'
  | 'sentinel';

export type AgentChatTranscriptItem = {
  key: string;
  kind: AgentChatTranscriptItemKind;
  latestActivityEligible?: boolean;
  content:
    | React.ReactNode
    | ((state: { isLatestActivity: boolean }) => React.ReactNode);
};

export type AgentChatTranscriptProps = Omit<ChatSurfaceTranscriptProps, 'children'> & {
  items: AgentChatTranscriptItem[];
  /**
   * The chat shown. When it changes, only the newest items render at first and the older ones
   * follow right after the first paint, so opening a long chat paints its latest messages without
   * waiting for (and parsing) everything above them.
   */
  windowKey?: string;
};

/** Items rendered at once when a chat opens: the latest few turns, more than a screen's worth. */
export const INITIAL_TRANSCRIPT_ITEMS = 10;

export function AgentChatTranscript({ items, windowKey, ...frame }: AgentChatTranscriptProps) {
  const adapter = useAgentChatSurfaceAdapter();
  const toolActivityVisible = adapter.capabilities.toolActivity === 'visible';
  const visibleItems = toolActivityVisible
    ? items
    : items.filter((item) => item.kind !== 'tool');
  let latestActivityIndex = -1;
  for (let index = visibleItems.length - 1; index >= 0; index -= 1) {
    const item = visibleItems[index];
    if (item?.latestActivityEligible === false) continue;
    const kind = item?.kind;
    if (kind === 'message' || kind === 'tool' || kind === 'pending') {
      latestActivityIndex = index;
      break;
    }
  }

  const [fullyRenderedKey, setFullyRenderedKey] = React.useState<string | null>(null);
  const showAll = !windowKey || fullyRenderedKey === windowKey || visibleItems.length <= INITIAL_TRANSCRIPT_ITEMS;
  React.useEffect(() => {
    if (showAll || !windowKey) return;
    // After the newest items have painted: one frame to paint, then the rest as a low-priority render.
    let timer: ReturnType<typeof setTimeout> | null = null;
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => React.startTransition(() => setFullyRenderedKey(windowKey)), 0);
    });
    return () => {
      cancelAnimationFrame(frame);
      if (timer !== null) clearTimeout(timer);
    };
  }, [showAll, windowKey]);
  const firstRendered = showAll ? 0 : visibleItems.length - INITIAL_TRANSCRIPT_ITEMS;

  return (
    <ChatSurfaceTranscript {...frame}>
      {visibleItems.map((item, index) => {
        if (index < firstRendered) return null;
        const followsTool = item.kind === 'tool' && visibleItems[index - 1]?.kind === 'tool';
        const content = typeof item.content === 'function'
          ? item.content({ isLatestActivity: index === latestActivityIndex })
          : item.content;
        return followsTool ? (
          <div key={item.key} data-transcript-item-kind={item.kind} className="-mt-5">
            {content}
          </div>
        ) : (
          <React.Fragment key={item.key}>{content}</React.Fragment>
        );
      })}
    </ChatSurfaceTranscript>
  );
}
