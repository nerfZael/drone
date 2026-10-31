import React from 'react';

import { MarkdownMessage } from '../chat/MarkdownMessage';

export type RequestOverviewFact = {
  label: string;
  value: string;
  mono?: boolean;
  /** A control beside the value, such as a toggle for it. */
  action?: React.ReactNode;
};

export function RequestOverview({
  id,
  labelledBy,
  description,
  facts,
  resolveImageSrc,
  children,
}: {
  id: string;
  labelledBy: string;
  description: string;
  facts: RequestOverviewFact[];
  /** Rewrites image and video sources in the description, such as relative paths into a repository. */
  resolveImageSrc?: (src: string) => string | null;
  /** Extra content under the description, such as a timeline. */
  children?: React.ReactNode;
}) {
  const normalizedDescription = description.trim();
  return (
    <div
      id={id}
      role="tabpanel"
      aria-labelledby={labelledBy}
      className="min-h-0 flex-1 overflow-auto px-4 py-5 sm:px-6"
    >
      <div className="mx-auto grid w-full max-w-5xl gap-8 lg:grid-cols-[minmax(0,1fr)_15rem] lg:gap-10">
        <section className="min-w-0">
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
          {children}
        </section>

        <aside className="min-w-0 border-t border-[var(--border-subtle)] pt-4 lg:border-l lg:border-t-0 lg:pl-6 lg:pt-0">
          <dl className="divide-y divide-[var(--border-subtle)]">
            {facts.map((fact) => (
              <div key={fact.label} className="py-2.5 first:pt-0 last:pb-0">
                <dt className="text-9 text-[var(--muted-dim)]">
                  {fact.label}
                </dt>
                <dd
                  className={`mt-0.5 flex items-baseline justify-between gap-2 break-words text-11 text-[var(--fg-secondary)] ${fact.mono ? 'font-mono text-10' : ''}`}
                  title={fact.value}
                >
                  <span className="min-w-0">{fact.value || '—'}</span>
                  {fact.action}
                </dd>
              </div>
            ))}
          </dl>
        </aside>
      </div>
    </div>
  );
}
