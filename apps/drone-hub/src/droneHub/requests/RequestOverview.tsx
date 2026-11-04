import React from 'react';

import { MarkdownMessage } from '../chat/MarkdownMessage';

export type RequestOverviewFact = {
  label: string;
  value: string;
  mono?: boolean;
  /** Drawn in place of `value`, which stays the hover title. */
  content?: React.ReactNode;
  /** Label and value on one line, for short values such as times. */
  inline?: boolean;
  /** A control beside the value, such as a toggle for it. */
  action?: React.ReactNode;
};

export function RequestOverview({
  id,
  labelledBy,
  description,
  facts,
  resolveImageSrc,
  aside,
  children,
  frameDescription,
}: {
  id: string;
  labelledBy: string;
  description: string;
  facts: RequestOverviewFact[];
  /** Rewrites image and video sources in the description, such as relative paths into a repository. */
  resolveImageSrc?: (src: string) => string | null;
  /** Extra content in the sidebar under the facts. */
  aside?: React.ReactNode;
  /** Extra content under the description, such as a timeline. */
  children?: React.ReactNode;
  /** Wraps the description, such as with tabs for a page beside it. */
  frameDescription?: (description: React.ReactNode) => React.ReactNode;
}) {
  const normalizedDescription = description.trim();
  return (
    <div
      id={id}
      role="tabpanel"
      aria-labelledby={labelledBy}
      className="min-h-0 flex-1 overflow-auto px-4 py-5"
    >
      <div className="grid w-full max-w-5xl gap-8 lg:grid-cols-[minmax(0,1fr)_18.5rem] lg:gap-10">
        <section className="min-w-0">
          {(frameDescription ?? ((node: React.ReactNode) => node))(
            normalizedDescription ? (
              <MarkdownMessage
                text={normalizedDescription}
                className="dh-markdown text-11"
                resolveImageSrc={resolveImageSrc}
              />
            ) : (
              <p className="text-11 italic text-[var(--muted)]">
                No description was provided.
              </p>
            ),
          )}
          {children}
        </section>

        <aside className="min-w-0 border-t border-[var(--border-subtle)] pt-4 lg:border-l lg:border-t-0 lg:pl-6 lg:pt-0">
          <dl>
            {facts.map((fact, index) => {
              // One-line facts in a row sit close together; anything else gets room.
              const gap = index === 0 ? '' : fact.inline && facts[index - 1]?.inline ? 'mt-1.5' : 'mt-3';
              const value = fact.content ?? <span className="min-w-0">{fact.value || '—'}</span>;
              const valueClass = `break-words text-[var(--fg-secondary)] ${fact.mono ? 'font-mono text-10' : 'text-11'}`;
              return fact.inline ? (
                <div key={fact.label} className={`flex min-w-0 items-baseline gap-2 ${gap}`}>
                  <dt className="shrink-0 text-caption text-[var(--muted)]">{fact.label}</dt>
                  <dd className={`ml-auto flex min-w-0 items-baseline gap-2 text-right ${valueClass}`} title={fact.value}>
                    {value}
                    {fact.action}
                  </dd>
                </div>
              ) : (
                <div key={fact.label} className={gap}>
                  <dt className="text-caption font-[var(--weight-medium)] text-[var(--muted)]">{fact.label}</dt>
                  <dd className={`mt-0.5 flex items-baseline justify-between gap-2 ${valueClass}`} title={fact.value}>
                    {value}
                    {fact.action}
                  </dd>
                </div>
              );
            })}
          </dl>
          {aside}
        </aside>
      </div>
    </div>
  );
}
