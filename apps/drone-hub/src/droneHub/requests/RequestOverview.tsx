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

/** The request's description alone, capped at a comfortable reading width. */
export function RequestOverview({
  id,
  labelledBy,
  description,
  resolveImageSrc,
  descriptionFiles,
  children,
}: {
  id: string;
  labelledBy: string;
  description: string;
  /** Rewrites image and video sources in the description, such as relative paths into a repository. */
  resolveImageSrc?: (src: string) => string | null;
  /** The files the description links, under it. */
  descriptionFiles?: React.ReactNode;
  /** Extra content under the description, such as a timeline. */
  children?: React.ReactNode;
}) {
  const normalizedDescription = description.trim();
  return (
    <div
      id={id}
      role="tabpanel"
      aria-labelledby={labelledBy}
      className="min-h-0 flex-1 overflow-auto px-4 py-5"
    >
      <section className="w-full min-w-0 max-w-[53rem]">
        {normalizedDescription ? (
          <MarkdownMessage
            text={normalizedDescription}
            className="dh-markdown text-11"
            resolveImageSrc={resolveImageSrc}
          />
        ) : (
          <p className="text-11 italic text-[var(--muted)]">
            No description was provided.
          </p>
        )}
        {normalizedDescription ? descriptionFiles : null}
        {children}
      </section>
    </div>
  );
}

/** The facts about a request, with anything else that belongs off the description above them. */
export function RequestDetails({
  id,
  labelledBy,
  facts,
  children,
}: {
  id: string;
  labelledBy: string;
  facts: RequestOverviewFact[];
  /** Sections above the facts, such as a request's agents and files. */
  children?: React.ReactNode;
}) {
  return (
    <div
      id={id}
      role="tabpanel"
      aria-labelledby={labelledBy}
      className="min-h-0 flex-1 overflow-auto px-4 py-5"
    >
      <div className="flex w-full max-w-xl flex-col gap-6">
        {children}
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
      </div>
    </div>
  );
}
