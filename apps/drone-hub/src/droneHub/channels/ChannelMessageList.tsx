import React from 'react';
import type { MarkdownTextMentionLink } from '../chat/MarkdownMessage';
import { MarkdownMessage } from '../chat/MarkdownMessage';
import { copyText } from '../app/clipboard';
import { IconCopy } from '../chat/icons';
import { UiSpinner } from '../../ui/components';
import { SidebarContextMenu } from '../app/SidebarContextMenu';
import type { ChannelAttachment, ChannelAuthor, ChannelMember, ChannelMessage } from './channels-api';
import { formatBytes } from '../app/selected-drone-workspace-utils';
import { formatClockTime, formatLongDay } from '../app/date-format';
import { authorDisplay, avatarInitial, avatarTone, groupChannelMessages, plainPreview, sharedDroneName, type AvatarTone } from './channel-presentation';
import { IconArrowDown, IconCheckSmall, IconHash, IconReply } from './channel-icons';
import { IconTrash } from '../icons';
import { copyImageToClipboard, downloadFile } from '../media/image-actions';
import { AttachmentViewerDialog, portalContainerOf, type ViewedAttachment } from '../media/AttachmentViewerDialog';

const TONE_COLOR: Record<AvatarTone | 'self', string> = {
  accent: 'var(--accent)',
  green: 'var(--green)',
  info: 'var(--info)',
  yellow: 'var(--yellow)',
  teal: 'color-mix(in srgb, var(--green) 50%, var(--info))',
  pink: 'color-mix(in srgb, var(--accent) 55%, var(--red))',
  self: 'var(--user)',
};

type AvatarAuthor = ChannelAuthor | { kind: 'chat'; chatId: string; droneName: string; chatName: string };

/** The color that stands for an author everywhere in Channels: avatar, name and reply quotes. */
export function authorColor(author: AvatarAuthor): string {
  return author.kind === 'user' ? TONE_COLOR.self : TONE_COLOR[avatarTone(author.chatId)];
}

const AVATAR_SIZE = {
  large: 'h-9 w-9 text-14',
  medium: 'h-7 w-7 text-12',
  small: 'h-6 w-6 text-11',
  tiny: 'h-4 w-4 text-[9px]',
} as const;

export function ChannelAvatar({
  author,
  size = 'large',
  working = false,
  ring,
}: {
  author: AvatarAuthor;
  size?: keyof typeof AVATAR_SIZE;
  /** The chat's agent is answering a prompt right now. */
  working?: boolean;
  /** A ring in this color separates stacked avatars. */
  ring?: string;
}) {
  const display = author.kind === 'user' ? { name: 'You' } : authorDisplay(author as ChannelAuthor);
  const color = authorColor(author);
  return (
    <span aria-hidden="true" className={`relative inline-flex shrink-0 select-none ${AVATAR_SIZE[size]}`}>
      <span
        className="flex h-full w-full items-center justify-center rounded-full font-[var(--weight-semibold)] leading-none"
        style={{
          color,
          background: `color-mix(in srgb, ${color} 24%, var(--panel))`,
          boxShadow: ring ? `0 0 0 2px ${ring}` : undefined,
        }}
      >
        {avatarInitial(display.name)}
      </span>
      {working ? (
        <span
          className={`absolute -bottom-px -right-px rounded-full bg-[var(--green)] ${size === 'large' ? 'h-2.5 w-2.5' : 'h-2 w-2'}`}
          style={{ boxShadow: `0 0 0 2px ${ring ?? 'var(--chat-background)'}` }}
        />
      ) : null}
    </span>
  );
}

function dayLabel(at: string): string {
  const date = new Date(at);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86_400_000);
  if (date.toDateString() === today.toDateString()) return 'Today';
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return formatLongDay(date, today);
}

function AuthorName({ author, onOpenChat, onMessageChat }: {
  author: ChannelAuthor;
  onOpenChat: (droneId: string, chatName: string) => void;
  onMessageChat?: (droneId: string, chatName: string, chatId: string) => void;
}) {
  const display = authorDisplay(author);
  const [menu, setMenu] = React.useState<{ x: number; y: number } | null>(null);
  if (author.kind === 'user') {
    return <span className="shrink-0 font-[var(--weight-semibold)]" style={{ color: authorColor(author) }}>You</span>;
  }
  const label = display.drone ? `${display.drone} / ${display.name}` : display.name;
  return (
    <>
      <button
        type="button"
        className="min-w-0 truncate text-left font-[var(--weight-semibold)] hover:underline"
        style={{ color: authorColor(author) }}
        title={onMessageChat ? `${label}: open its chat or message it` : `Open ${label}`}
        onClick={(event) => {
          // With somewhere to message it, the name offers both: its chat, or your messages with it.
          if (onMessageChat) setMenu({ x: event.clientX, y: event.clientY });
          else onOpenChat(author.droneId, author.chatName);
        }}
      >
        {display.name}
      </button>
      {menu && onMessageChat ? (
        <SidebarContextMenu
          x={menu.x}
          y={menu.y}
          label={display.name}
          onClose={() => setMenu(null)}
          items={[
            { id: 'open', label: 'Open chat', onSelect: () => onOpenChat(author.droneId, author.chatName) },
            { id: 'message', label: 'Message directly', onSelect: () => onMessageChat(author.droneId, author.chatName, author.chatId) },
          ]}
        />
      ) : null}
    </>
  );
}

/** Files sent with a message: images shown, other files as chips. Each opens the stored file. */
function MessageAttachments({ attachments }: { attachments: readonly ChannelAttachment[] }) {
  // Images open in the viewer (full window, zoom and pan); a middle- or modifier-click still opens the file.
  const [viewed, setViewed] = React.useState<{ attachment: ViewedAttachment; container?: HTMLElement } | null>(null);
  if (!attachments.length) return null;
  const images = attachments.filter((attachment) => attachment.kind === 'image');
  const files = attachments.filter((attachment) => attachment.kind !== 'image');
  return (
    <div className="mt-1.5 flex flex-col gap-1.5" data-channel-attachments="">
      {images.length ? (
        <div className="flex flex-wrap items-start gap-1.5">
          {images.map((attachment) => (
            <a
              key={attachment.fileName}
              href={attachment.url}
              target="_blank"
              rel="noreferrer"
              title={`${attachment.name} · ${formatBytes(attachment.size)}`}
              onClick={(event) => {
                if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                setViewed({ attachment: { kind: 'image', name: attachment.name, src: attachment.url }, container: portalContainerOf(event.currentTarget) });
              }}
              className="block cursor-zoom-in overflow-hidden rounded-[var(--radius-medium)] border border-[var(--border-subtle)] bg-[var(--panel-alt)]"
            >
              <img src={attachment.url} alt={attachment.name} loading="lazy" className="block max-h-60 max-w-[min(24rem,100%)] object-contain" />
            </a>
          ))}
        </div>
      ) : null}
      {files.length ? (
        <div className="flex flex-wrap gap-1.5">
          {files.map((attachment) => (
            <a
              key={attachment.fileName}
              href={attachment.url}
              target="_blank"
              rel="noreferrer"
              {...(attachment.kind === 'file' ? { download: attachment.name } : {})}
              title={attachment.kind === 'text' ? `Open ${attachment.name}` : `Save ${attachment.name}`}
              className="inline-flex h-8 max-w-[18rem] items-center gap-2 rounded-[var(--radius-medium)] border border-[var(--border-subtle)] bg-[var(--panel-alt)] px-2.5 text-12 text-[var(--fg-secondary)] hover:border-[var(--border)] hover:text-[var(--fg)]"
            >
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" aria-hidden="true">
                <path d="M4 1.75h5l3 3v9.5H4z" />
                <path d="M9 1.75v3h3" />
                {attachment.kind === 'text' ? <path d="M6 8h4M6 10.5h4" strokeLinecap="round" /> : null}
              </svg>
              <span className="min-w-0 truncate">{attachment.name}</span>
              <span className="shrink-0 text-11 tabular-nums text-[var(--muted-dim)]">{formatBytes(attachment.size)}</span>
            </a>
          ))}
        </div>
      ) : null}
      {viewed ? <AttachmentViewerDialog attachment={viewed.attachment} portalContainer={viewed.container} onClose={() => setViewed(null)} /> : null}
    </div>
  );
}

/** The message this one replies to, joined to the author's avatar by a curved line. */
function ReplyQuote({ replyTo, onJump }: { replyTo: NonNullable<ChannelMessage['replyTo']>; onJump: (id: string) => void }) {
  const display = authorDisplay(replyTo.author);
  return (
    <div className="flex min-w-0 gap-3">
      <div aria-hidden="true" className="relative w-9 shrink-0">
        <span className="absolute -right-1 left-[17px] top-[9px] h-[calc(100%-5px)] rounded-tl-[7px] border-l-2 border-t-2 border-[var(--border)]" />
      </div>
      <button
        type="button"
        onClick={() => onJump(replyTo.id)}
        className="flex h-[18px] min-w-0 flex-1 items-center gap-1.5 text-left text-12 text-[var(--muted)] hover:text-[var(--fg-secondary)]"
        title="Show the message this replies to"
      >
        <ChannelAvatar author={replyTo.author} size="tiny" />
        <span className="shrink-0 font-[var(--weight-semibold)]" style={{ color: authorColor(replyTo.author) }}>
          {display.name}
        </span>
        <span className="min-w-0 truncate">{plainPreview(replyTo.text)}</span>
      </button>
    </div>
  );
}

function ActionButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex h-7 w-7 items-center justify-center rounded-[5px] text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--fg)]"
      title={label}
      aria-label={label}
    >
      {children}
    </button>
  );
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = React.useState(false);
  React.useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1200);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <ActionButton label={copied ? 'Copied' : 'Copy message'} onClick={() => void copyText(text).then((ok) => ok && setCopied(true))}>
      {copied ? <IconCheckSmall className="h-3.5 w-3.5 text-[var(--green)]" /> : <IconCopy className="h-3.5 w-3.5" />}
    </ActionButton>
  );
}

type Props = {
  channelName: string;
  /** How the conversation is named: `#name`, or a DM's two agents. */
  label: string;
  /** Replaces the room welcome at the start of the history. */
  intro?: React.ReactNode;
  /** Tint messages that mention you. Off where every message is for you. */
  tintMentions?: boolean;
  /** Shown under the newest message, such as whether an agent has your message yet. */
  footer?: React.ReactNode;
  /** Shown beside one message's time (or at the end of its text, when it has no header): your newest one's delivery. */
  messageStatus?: { messageId: string; node: React.ReactNode } | null;
  channelCreatedAt: string | null;
  messages: ChannelMessage[];
  members: ChannelMember[];
  hasMore: boolean;
  loadingOlder: boolean;
  onLoadOlder: () => void;
  /** Messages after this were not read when the channel was opened. */
  firstUnreadSeq: number | null;
  onReply: (message: ChannelMessage) => void;
  /** Deletes a message (asking first); with it, messages offer Delete. */
  onDelete?: (message: ChannelMessage) => void;
  onOpenChat: (droneId: string, chatName: string) => void;
  /** Your direct messages with an author; with it, clicking an author's name offers its chat or messages. */
  onMessageChat?: (droneId: string, chatName: string, chatId: string) => void;
  emptyState: React.ReactNode;
};

/** How far above the end the reader has to be before "Jump to latest" shows. */
const JUMP_THRESHOLD_PX = 600;

/**
 * The channel's messages, newest at the bottom. Follows new messages while scrolled to the
 * end and keeps the reading position when older messages load above.
 */
export const ChannelMessageList = React.memo(function ChannelMessageList({
  channelName,
  label,
  intro,
  tintMentions = true,
  footer,
  messageStatus = null,
  channelCreatedAt,
  messages,
  members,
  hasMore,
  loadingOlder,
  onLoadOlder,
  firstUnreadSeq,
  onReply,
  onDelete,
  onOpenChat,
  onMessageChat,
  emptyState,
}: Props) {
  // A message's right-click menu, with the text selected in it and the link under the pointer, if any.
  const [messageMenu, setMessageMenu] = React.useState<{
    x: number;
    y: number;
    view: Window | undefined;
    message: ChannelMessage;
    selection: string;
    link: string | null;
    image: { src: string; name: string } | null;
  } | null>(null);
  // What a menu action did, when it says so (an image copied, or why it couldn't be).
  const [menuNotice, setMenuNotice] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!menuNotice) return;
    const timer = window.setTimeout(() => setMenuNotice(null), 2200);
    return () => window.clearTimeout(timer);
  }, [menuNotice]);
  const openMessageMenu = (event: React.MouseEvent<HTMLElement>, message: ChannelMessage) => {
    const row = event.currentTarget;
    // Only right-clicks in the message itself: a dialog opened from it (the image viewer) is elsewhere on screen.
    if (!(event.target instanceof Node) || !row.contains(event.target)) return;
    event.preventDefault();
    const view = row.ownerDocument.defaultView ?? undefined;
    const selected = view?.getSelection();
    const selection = selected && !selected.isCollapsed && selected.anchorNode && row.contains(selected.anchorNode) ? selected.toString() : '';
    const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;
    const imageElement = event.target instanceof Element ? event.target.closest('img') : null;
    const image = imageElement?.currentSrc || imageElement?.src
      ? { src: imageElement.currentSrc || imageElement.src, name: imageElement.alt || 'image' }
      : null;
    // An image's link is the image itself (an attachment): Copy image covers it.
    const link = image && anchor?.querySelector('img') === imageElement ? null : anchor?.getAttribute('href') ?? null;
    setMessageMenu({ x: event.clientX, y: event.clientY, view, message, selection, link, image });
  };
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const atBottomRef = React.useRef(true);
  const previousHeightRef = React.useRef<{ first: string | undefined; last: string | undefined; height: number } | null>(null);
  const [flashId, setFlashId] = React.useState<string | null>(null);
  // Set while scrolled well up: the newest seq then, so the jump button can count what came since.
  const [awaySeq, setAwaySeq] = React.useState<number | null>(null);
  const lastSeq = messages[messages.length - 1]?.seq ?? 0;
  const sharedDrone = React.useMemo(() => sharedDroneName(members, messages), [members, messages]);

  const mentionLinks = React.useMemo<MarkdownTextMentionLink[]>(() => {
    const links: MarkdownTextMentionLink[] = [{ key: 'user', label: '@user', title: 'You' }];
    for (const member of members) {
      links.push({ key: `chat:${member.chatId}`, label: `@${member.handle}`, title: `${member.droneName} / ${member.chatName}` });
    }
    // Mentions of chats that have since left still read as mentions.
    for (const message of messages) {
      for (const mention of message.mentions) {
        if (mention.kind === 'chat' && !links.some((link) => link.label === `@${mention.handle}`)) {
          links.push({ key: `chat:${mention.chatId}`, label: `@${mention.handle}` });
        }
      }
    }
    return links;
  }, [members, messages]);
  const openMention = React.useCallback(
    (mention: MarkdownTextMentionLink) => {
      if (!mention.key.startsWith('chat:')) return;
      const chatId = mention.key.slice(5);
      const member = members.find((item) => item.chatId === chatId);
      if (member) onOpenChat(member.droneId, member.chatName);
    },
    [members, onOpenChat],
  );

  React.useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const previous = previousHeightRef.current;
    const newest = messages[messages.length - 1];
    // Older messages were prepended: keep the same messages under the reader's eyes.
    if (previous && previous.first !== messages[0]?.id && messages.some((message) => message.id === previous.first)) {
      element.scrollTop += element.scrollHeight - previous.height;
    } else if (atBottomRef.current || (previous && newest && newest.id !== previous.last && newest.author.kind === 'user')) {
      // Following the end, or you just posted: show the newest message.
      element.scrollTop = element.scrollHeight;
      atBottomRef.current = true;
      setAwaySeq(null);
    }
    previousHeightRef.current = { first: messages[0]?.id, last: newest?.id, height: element.scrollHeight };
  }, [messages]);

  const jumpTo = React.useCallback((id: string) => {
    const target = scrollRef.current?.querySelector<HTMLElement>(`[data-channel-message-id="${CSS.escape(id)}"]`);
    if (!target) return;
    target.scrollIntoView({ block: 'center', behavior: 'smooth' });
    setFlashId(id);
    window.setTimeout(() => setFlashId((current) => (current === id ? null : current)), 1600);
  }, []);
  const jumpToLatest = () => {
    const element = scrollRef.current;
    if (!element) return;
    element.scrollTo({ top: element.scrollHeight, behavior: 'smooth' });
  };

  const grouped = groupChannelMessages(messages);
  const unseen = awaySeq === null ? 0 : messages.filter((message) => message.seq > awaySeq && message.author.kind !== 'user').length;
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        className="dh-channel-messages min-h-0 flex-1 overflow-y-auto overflow-x-hidden pb-4"
        onScroll={(event) => {
          const element = event.currentTarget;
          const fromBottom = element.scrollHeight - element.scrollTop - element.clientHeight;
          atBottomRef.current = fromBottom < 48;
          if (fromBottom > JUMP_THRESHOLD_PX) setAwaySeq((current) => current ?? lastSeq);
          else if (fromBottom < 48) setAwaySeq(null);
          if (element.scrollTop < 80 && hasMore && !loadingOlder) onLoadOlder();
        }}
        role="log"
        aria-label={`Messages in ${label}`}
      >
        {hasMore ? (
          <div className="flex justify-center py-3">
            {loadingOlder ? (
              <UiSpinner size="small" label="Loading earlier messages" />
            ) : (
              <button type="button" className="text-11 text-[var(--muted)] hover:text-[var(--fg)]" onClick={onLoadOlder}>
                Load earlier messages
              </button>
            )}
          </div>
        ) : messages.length && intro ? (
          intro
        ) : messages.length ? (
          <div className="px-5 pb-2 pt-8">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--accent-subtle)] text-[var(--accent)]">
              <IconHash className="h-6 w-6" />
            </div>
            <div className="mt-3 text-[22px] font-[var(--weight-semibold)] leading-tight text-[var(--fg-strong)]">Welcome to #{channelName}</div>
            <div className="mt-1 text-12 text-[var(--muted)]">
              The start of this channel{channelCreatedAt ? `, ${formatLongDay(new Date(channelCreatedAt))}` : ''}.
            </div>
          </div>
        ) : null}
        {messages.length === 0 && !hasMore ? emptyState : null}
        {grouped.map(({ message, continued }, index) => {
          const previous = messages[index - 1];
          const newDay = !previous || new Date(previous.createdAt).toDateString() !== new Date(message.createdAt).toDateString();
          const unreadStart =
            firstUnreadSeq !== null &&
            message.seq >= firstUnreadSeq &&
            (!previous || previous.seq < firstUnreadSeq) &&
            message.author.kind !== 'user';
          const showHeader = !continued || newDay || unreadStart || Boolean(message.viaChat);
          const display = authorDisplay(message.author);
          const time = formatClockTime(message.createdAt);
          const fullTime = new Date(message.createdAt).toLocaleString();
          return (
            <React.Fragment key={message.id}>
              {newDay ? (
                <div className="mx-5 mb-1 mt-5 flex items-center gap-3" role="separator">
                  <span className="h-px flex-1 bg-[var(--border-subtle)]" />
                  <span className="text-11 font-[var(--weight-medium)] text-[var(--muted)]">{dayLabel(message.createdAt)}</span>
                  <span className="h-px flex-1 bg-[var(--border-subtle)]" />
                </div>
              ) : null}
              {unreadStart ? (
                <div className="mx-5 my-1 flex items-center gap-2" role="separator" aria-label="New messages">
                  <span className="h-px flex-1 bg-[var(--red)] opacity-60" />
                  <span className="text-10 font-[var(--weight-bold)] uppercase tracking-wide text-[var(--red)]">New</span>
                </div>
              ) : null}
              <div
                data-channel-message-id={message.id}
                onContextMenu={(event) => openMessageMenu(event, message)}
                data-mentions-user={message.mentionsUser ? 'true' : undefined}
                // Spacing is padding, not margin, so highlighted messages in a row read as one band.
                className={`dh-channel-message group relative px-5 transition-colors duration-300 ${showHeader ? 'pt-4' : ''} ${
                  flashId === message.id
                    ? 'bg-[var(--accent-subtle)]'
                    : message.mentionsUser && tintMentions
                      ? 'bg-[color-mix(in_srgb,var(--yellow)_6%,transparent)] shadow-[inset_2px_0_0_var(--yellow)]'
                      : 'hover:bg-[color-mix(in_srgb,var(--fg)_2.5%,transparent)]'
                }`}
              >
                {message.replyTo && showHeader ? <ReplyQuote replyTo={message.replyTo} onJump={jumpTo} /> : null}
                <div className="flex min-w-0 gap-3">
                  <div className="w-9 shrink-0">
                    {showHeader ? (
                      <div className="pt-0.5">
                        <ChannelAvatar author={message.author} />
                      </div>
                    ) : (
                      <span
                        className="block pt-[3px] text-right text-[10px] tabular-nums leading-5 text-[var(--muted-dim)] opacity-0 group-hover:opacity-100"
                        title={fullTime}
                      >
                        {time}
                      </span>
                    )}
                  </div>
                  <div className="min-w-0 max-w-[52rem] flex-1 pb-0.5">
                    {showHeader ? (
                      <div className="flex min-w-0 items-baseline gap-2 text-13 leading-5">
                        <AuthorName author={message.author} onOpenChat={onOpenChat} onMessageChat={onMessageChat} />
                        {display.drone && !sharedDrone ? (
                          <span className="min-w-0 truncate text-11 text-[var(--muted)]">{display.drone}</span>
                        ) : null}
                        <span className="shrink-0 text-11 tabular-nums text-[var(--muted-dim)]" title={fullTime}>
                          {time}
                        </span>
                        {messageStatus?.messageId === message.id ? messageStatus.node : null}
                        {message.viaChat ? (
                          <span
                            className="shrink-0 text-11 text-[var(--muted-dim)]"
                            title="It answered in its chat instead of here, so the Hub copied its final message."
                          >
                            · from its chat
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                    {!showHeader && messageStatus?.messageId === message.id ? (
                      <div className="flex min-w-0 items-end gap-2">
                        <div className="dh-channel-message-body min-w-0 text-[length:var(--chat-font-size,14px)] leading-relaxed text-[var(--fg)]">
                          <MarkdownMessage text={message.text} textMentionLinks={mentionLinks} onOpenTextMention={openMention} />
                        </div>
                        <span className="shrink-0 pb-1">{messageStatus.node}</span>
                      </div>
                    ) : message.text.trim() ? (
                      <div className="dh-channel-message-body min-w-0 text-[length:var(--chat-font-size,14px)] leading-relaxed text-[var(--fg)]">
                        <MarkdownMessage text={message.text} textMentionLinks={mentionLinks} onOpenTextMention={openMention} />
                      </div>
                    ) : null}
                    {message.attachments?.length ? <MessageAttachments attachments={message.attachments} /> : null}
                  </div>
                </div>
                <div className={`pointer-events-none absolute right-4 z-10 flex ${showHeader ? '-top-2' : '-top-4'} items-center gap-px rounded-[var(--radius-medium)] border border-[var(--border-subtle)] bg-[var(--panel-raised)] p-0.5 opacity-0 shadow-[var(--shadow-menu)] group-hover:pointer-events-auto group-hover:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100`}>
                  <ActionButton label={`Reply to ${display.name}`} onClick={() => onReply(message)}>
                    <IconReply className="h-3.5 w-3.5" />
                  </ActionButton>
                  <CopyButton text={message.text} />
                  {onDelete ? (
                    <ActionButton label="Delete message" onClick={() => onDelete(message)}>
                      <IconTrash size={14} />
                    </ActionButton>
                  ) : null}
                </div>
              </div>
            </React.Fragment>
          );
        })}
        {footer}
      </div>
      {messageMenu ? (
        <SidebarContextMenu
          x={messageMenu.x}
          y={messageMenu.y}
          view={messageMenu.view}
          label="Message"
          onClose={() => setMessageMenu(null)}
          items={[
            { id: 'reply', label: 'Reply', onSelect: () => onReply(messageMenu.message) },
            ...(messageMenu.selection
              ? [{ id: 'copy-selection', label: 'Copy selection', onSelect: () => void copyText(messageMenu.selection) }]
              : []),
            { id: 'copy', label: 'Copy message', onSelect: () => void copyText(messageMenu.message.text) },
            ...(messageMenu.link
              ? [{ id: 'copy-link', label: 'Copy link', onSelect: () => void copyText(messageMenu.link!) }]
              : []),
            ...(messageMenu.image
              ? [
                  {
                    id: 'copy-image',
                    label: 'Copy image',
                    onSelect: () => {
                      void copyImageToClipboard(messageMenu.image!.src)
                        .then(() => setMenuNotice('Image copied'))
                        .catch((error: unknown) => setMenuNotice(error instanceof Error ? error.message : String(error)));
                    },
                  },
                  { id: 'download-image', label: 'Download image', onSelect: () => downloadFile(messageMenu.image!.src, messageMenu.image!.name) },
                ]
              : []),
            ...(messageMenu.message.author.kind === 'chat'
              ? [{
                  id: 'open-chat',
                  label: 'Open its chat',
                  separatorBefore: true,
                  onSelect: () => {
                    const author = messageMenu.message.author as Extract<ChannelAuthor, { kind: 'chat' }>;
                    onOpenChat(author.droneId, author.chatName);
                  },
                }]
              : []),
            ...(onDelete
              ? [{
                  id: 'delete',
                  label: 'Delete message',
                  tone: 'danger' as const,
                  separatorBefore: true,
                  onSelect: () => onDelete(messageMenu.message),
                }]
              : []),
          ]}
        />
      ) : null}
      {menuNotice ? (
        <div role="status" className="pointer-events-none absolute bottom-12 left-1/2 z-20 -translate-x-1/2 rounded-[var(--radius-medium)] border border-[var(--border-subtle)] bg-[var(--panel-raised)] px-3 py-1.5 text-12 text-[var(--fg-secondary)] shadow-[var(--shadow-menu)]">
          {menuNotice}
        </div>
      ) : null}
      {awaySeq !== null ? (
        <button
          type="button"
          onClick={jumpToLatest}
          className="absolute bottom-3 left-1/2 z-20 inline-flex h-7 -translate-x-1/2 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--panel-raised)] px-3 text-11 font-[var(--weight-medium)] text-[var(--fg-secondary)] shadow-[var(--shadow-menu)] hover:text-[var(--fg)]"
        >
          <IconArrowDown className="h-3.5 w-3.5" />
          {unseen > 0 ? `${unseen} new message${unseen === 1 ? '' : 's'}` : 'Jump to latest'}
        </button>
      ) : null}
    </div>
  );
});
