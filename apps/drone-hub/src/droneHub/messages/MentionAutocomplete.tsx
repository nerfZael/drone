import React from 'react';
import { activeMentionQuery } from '../channels/channel-presentation';

/** One choice in the `@` menu, and the text that replaces `@query` when it is picked. */
export type MentionOption = {
  key: string;
  label: string;
  detail?: string | null;
  /** Shown at the end of the row, such as the handle a channel uses. */
  hint?: string;
  avatar?: React.ReactNode;
  /** Replaces `@query`; a space follows it. */
  insert: string;
};

function composerTextarea(target: EventTarget | null): HTMLTextAreaElement | null {
  return target instanceof HTMLElement && target.tagName === 'TEXTAREA' && !target.closest('.monaco-editor')
    ? (target as HTMLTextAreaElement)
    : null;
}

/**
 * `@` autocomplete around a composer (a ChatInput): typing `@` and a few letters offers `options(query)`; arrows move,
 * Enter or Tab picks, Escape dismisses. The same in channels (members by handle) and comments (any chat, as a link).
 * `onEscape` runs on Escape when no menu is open (a channel's reply bar).
 */
export function MentionAutocomplete({ draft, setDraft, options, title, onEscape, children, className = 'relative' }: {
  draft: string;
  setDraft: (next: string) => void;
  options: (query: string) => MentionOption[];
  title: string;
  onEscape?: () => boolean;
  children: React.ReactNode;
  className?: string;
}) {
  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null);
  const [caret, setCaret] = React.useState(0);
  const [focused, setFocused] = React.useState(false);
  const [highlight, setHighlight] = React.useState(0);
  const [dismissed, setDismissed] = React.useState<number | null>(null);
  const query = focused ? activeMentionQuery(draft, caret) : null;
  const candidates = query && dismissed !== query.start ? options(query.query) : [];
  const menuOpen = candidates.length > 0;
  React.useEffect(() => setHighlight(0), [query?.query, query?.start]);

  const track = (event: React.SyntheticEvent) => {
    const textarea = composerTextarea(event.target);
    if (!textarea) return;
    textareaRef.current = textarea;
    setCaret(textarea.selectionStart ?? textarea.value.length);
  };
  const choose = (option: MentionOption) => {
    if (!query) return;
    const inserted = `${option.insert} `;
    const text = `${draft.slice(0, query.start)}${inserted}${draft.slice(caret)}`;
    const next = query.start + inserted.length;
    setDraft(text);
    setCaret(next);
    requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      if (!textarea?.isConnected) return;
      textarea.focus();
      textarea.setSelectionRange(next, next);
    });
  };

  return (
    <div
      className={className}
      // Bubble phase: the composer stores its draft first. A state change while an input event is still being
      // captured re-renders the controlled text box before it sees the new text, and the typing is lost.
      onInput={track}
      onSelect={track}
      onClick={track}
      onKeyUp={track}
      onFocusCapture={(event) => {
        if (composerTextarea(event.target)) {
          setFocused(true);
          track(event);
        }
      }}
      onBlurCapture={(event) => {
        if (composerTextarea(event.target)) setFocused(false);
      }}
      // Autocomplete keys are taken before the composer sees them, so Enter picks instead of sending.
      onKeyDownCapture={(event) => {
        if (event.nativeEvent.isComposing || !composerTextarea(event.target)) return;
        if (!menuOpen) {
          if (event.key === 'Escape' && onEscape?.()) {
            event.preventDefault();
            event.stopPropagation();
          }
          return;
        }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          const step = event.key === 'ArrowDown' ? 1 : -1;
          setHighlight((current) => (current + step + candidates.length) % candidates.length);
        } else if (event.key === 'Enter' || event.key === 'Tab') {
          choose(candidates[highlight] ?? candidates[0]!);
        } else if (event.key === 'Escape') {
          setDismissed(query!.start);
        } else {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      {menuOpen ? (
        <div
          role="listbox"
          aria-label={title}
          data-mention-menu=""
          className="absolute bottom-full left-5 right-5 z-40 -mb-1 max-w-[22rem] overflow-hidden rounded-[var(--radius-large)] border border-[var(--border-subtle)] bg-[var(--panel-overlay)] p-1 shadow-[var(--edge-highlight),var(--shadow-menu)] backdrop-blur-md"
        >
          <div className="px-2 pb-1 pt-0.5 dh-type-eyebrow">{title}</div>
          {candidates.map((option, index) => (
            <button
              key={option.key}
              type="button"
              role="option"
              aria-selected={index === highlight}
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setHighlight(index)}
              onClick={() => choose(option)}
              className={`flex w-full min-w-0 items-center gap-2 rounded-[5px] px-2 py-1.5 text-left text-12 ${
                index === highlight ? 'bg-[var(--hover)] text-[var(--fg)]' : 'text-[var(--fg-secondary)]'
              }`}
            >
              {option.avatar}
              <span className="min-w-0 truncate font-[var(--weight-medium)]">{option.label}</span>
              {option.detail ? <span className="min-w-0 truncate text-11 text-[var(--muted)]">{option.detail}</span> : null}
              {option.hint ? <span className="ml-auto shrink-0 font-mono text-10 text-[var(--muted)]">{option.hint}</span> : null}
            </button>
          ))}
        </div>
      ) : null}
      {children}
    </div>
  );
}
