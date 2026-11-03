import React from 'react';
import type { RightPanelTab } from './app-config';

function ActivityIcon({
  tab,
  className,
  children,
}: {
  tab: RightPanelTab;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <svg
      data-workspace-tool-icon={tab}
      className={className}
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export function WorkspaceToolIcon({
  tab,
  className,
}: {
  tab: RightPanelTab;
  className?: string;
}) {
  switch (tab) {
    case 'chats':
      return (
        <ActivityIcon tab={tab} className={className}>
          <path d="M14 16H7l-4 4V5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v6M7 7h8M7 11h5" />
          <path d="M16 14h5v7l-3-2h-4v-5Z" />
        </ActivityIcon>
      );
    case 'terminal':
      return (
        <ActivityIcon tab={tab} className={className}>
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="m7 9 3 3-3 3M13 15h4" />
        </ActivityIcon>
      );
    case 'env':
      return (
        <ActivityIcon tab={tab} className={className}>
          <path d="M4 7h4M12 7h8M4 17h8M16 17h4" />
          <circle cx="10" cy="7" r="2" />
          <circle cx="14" cy="17" r="2" />
        </ActivityIcon>
      );
    case 'editor':
      return (
        <ActivityIcon tab={tab} className={className}>
          <path d="M7 3h7l4 4v12a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z" />
          <path d="M14 3v4h4M5 7H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h7" />
        </ActivityIcon>
      );
    case 'preview':
      return (
        <ActivityIcon tab={tab} className={className}>
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="M3 9h18" />
          <path d="M7 6.5h.01M10 6.5h.01" strokeWidth="2.25" />
        </ActivityIcon>
      );
    case 'links':
      return (
        <ActivityIcon tab={tab} className={className}>
          <path d="m10 13.5 4-4" />
          <path d="M7.5 16H6a4 4 0 0 1 0-8h3M16.5 8H18a4 4 0 0 1 0 8h-3" />
        </ActivityIcon>
      );
    case 'changes':
      return (
        <ActivityIcon tab={tab} className={className}>
          <circle cx="6" cy="5" r="2" />
          <circle cx="6" cy="19" r="2" />
          <circle cx="18" cy="19" r="2" />
          <path d="M6 7v10M8 7h3a7 7 0 0 1 7 7v3" />
        </ActivityIcon>
      );
    case 'prs':
      return (
        <ActivityIcon tab={tab} className={className}>
          <circle cx="6" cy="5" r="2" />
          <circle cx="6" cy="19" r="2" />
          <circle cx="18" cy="19" r="2" />
          <path d="M6 7v10M13 5h2a3 3 0 0 1 3 3v9M13 2l-3 3 3 3" />
        </ActivityIcon>
      );
    case 'requests':
      return (
        <ActivityIcon tab={tab} className={className}>
          <path d="M6 3h9l3 3v15H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z" />
          <path d="M15 3v4h4M8 11h6M8 15h8" />
        </ActivityIcon>
      );
    case 'canvas':
      return (
        <ActivityIcon tab={tab} className={className}>
          <circle cx="12" cy="5" r="2.25" />
          <circle cx="5" cy="18" r="2.25" />
          <circle cx="19" cy="18" r="2.25" />
          <path d="m10.9 7-4.8 9M13.1 7l4.8 9M7.25 18h9.5" />
        </ActivityIcon>
      );
    case 'channels':
      return (
        <ActivityIcon tab={tab} className={className}>
          <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 4v-4A1.5 1.5 0 0 1 4 14.5Z" />
          <path d="M9.5 6.5 8.5 13M14.5 6.5l-1 6.5M7.5 8.5h9M7 11h9" />
        </ActivityIcon>
      );
    case 'issues':
      return (
        <ActivityIcon tab={tab} className={className}>
          <circle cx="12" cy="12" r="8.5" />
          <circle cx="12" cy="12" r="2.5" />
        </ActivityIcon>
      );
    case 'whiteboard':
      return (
        <ActivityIcon tab={tab} className={className}>
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="m7 16 3.1-6 3.2 4 3.7-5M16 17h2" />
        </ActivityIcon>
      );
    case 'workflows':
      return (
        <ActivityIcon tab={tab} className={className}>
          <rect x="3" y="3" width="6" height="6" rx="1.25" />
          <rect x="15" y="3" width="6" height="6" rx="1.25" />
          <rect x="15" y="15" width="6" height="6" rx="1.25" />
          <path d="M9 6h6M12 6v12h3" />
        </ActivityIcon>
      );
  }
}
