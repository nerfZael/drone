import React from 'react';
import { subscribeCanvasTopics, useCanvasTopicsStore } from '../canvas/canvas-topics-store';
import { useTopicsEnabled } from './topics-api';

/** A Topic filter for an existing window: All, or one Topic. Nothing while Topics are off. */
export function TopicFilterSelect({ value, onChange, label = 'Topic' }: { value: string; onChange: (topicId: string) => void; label?: string }) {
  const enabled = useTopicsEnabled();
  React.useEffect(() => (enabled ? subscribeCanvasTopics() : undefined), [enabled]);
  const topics = useCanvasTopicsStore((state) => state.topics);
  const shown = React.useMemo(() => topics.filter((topic) => !topic.trashedAt).sort((a, b) => a.name.localeCompare(b.name)), [topics]);
  React.useEffect(() => {
    // A filter on a Topic that went away shows everything again.
    if (value && !shown.some((topic) => topic.id === value) && topics.length) onChange('');
  }, [onChange, shown, topics.length, value]);
  if (!enabled || shown.length === 0) return null;
  return (
    <select
      value={value}
      onChange={(event) => onChange(event.target.value)}
      aria-label={label}
      title={label}
      className="h-7 max-w-[11rem] rounded-[var(--radius-medium)] border border-[var(--border-subtle)] bg-[var(--panel)] px-1.5 text-12 text-[var(--fg-secondary)] outline-none"
    >
      <option value="">All topics</option>
      {shown.map((topic) => <option key={topic.id} value={topic.id}>{topic.name}</option>)}
    </select>
  );
}
