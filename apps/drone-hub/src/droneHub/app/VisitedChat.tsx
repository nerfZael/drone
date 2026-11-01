import React from 'react';

import type { DroneSummary } from '../types';
import { DetachedChatContent, type DetachedChatWindowsProps } from './DetachedChatWindows';
import type { VisitedChat as VisitedChatTarget } from './visited-chat-store';

/** Another drone's chat in the main chat's place, with the way back to the main chat. */
export function VisitedChat({
  visit,
  context,
  onBack,
}: {
  visit: VisitedChatTarget;
  context: DetachedChatWindowsProps;
  onBack: () => void;
}) {
  const drone: DroneSummary | undefined =
    context.droneById?.[visit.droneId] ?? context.drones.find((item) => item.id === visit.droneId);
  const available =
    drone && [...drone.chats, ...(drone.workflowChats ?? [])].includes(visit.chatName);
  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--chat-background)]"
      data-visited-chat-drone-id={visit.droneId}
      data-visited-chat-name={visit.chatName}
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-[var(--info)] bg-[var(--info-subtle)] px-3 py-1.5 text-11 text-[var(--info)]">
        <span className="min-w-0 flex-1 truncate">
          {visit.chatName}
          {drone && !drone.changeRequestAgents ? <span className="opacity-75"> · {drone.name}</span> : null}
        </span>
        <button
          type="button"
          className="shrink-0 rounded-[var(--radius-small)] px-1.5 py-0.5 hover:bg-[var(--hover)] hover:underline"
          onClick={onBack}
        >
          ← Back to {visit.hostChatName ?? 'the main chat'}
        </button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {available ? (
          <DetachedChatContent
            key={`${visit.droneId}\u0000${visit.chatName}`}
            chat={{ droneId: visit.droneId, chatName: visit.chatName, open: true }}
            drone={drone}
            context={context}
          />
        ) : (
          <div role="status" className="p-3 text-[var(--muted)]">
            This chat is no longer available.
          </div>
        )}
      </div>
    </div>
  );
}
