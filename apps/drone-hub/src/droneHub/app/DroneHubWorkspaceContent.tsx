import { DetachedChatWindows, type DetachedChatWindowsProps } from './DetachedChatWindows';
import { DesktopToolWindows, type DesktopToolWindowsProps } from './DesktopToolWindows';
import { EntityWindow } from '../entity/EntityWindow';
import React from 'react';
import { ChatContextActionsContext, type ChatContextActions } from './ChatContextActions';
import { NoDroneSelectedState } from './NoDroneSelectedState';
import type { SettingsView as SettingsViewComponent } from './SettingsView';
import { DraftChatWorkspace, type DraftChatWorkspace as DraftChatWorkspaceComponent } from './DraftChatWorkspace';
import type { GroupMultiChatWorkspace as GroupMultiChatWorkspaceComponent } from './GroupMultiChatWorkspace';
import { SelectedDroneWorkspace, type SelectedDroneWorkspace as SelectedDroneWorkspaceComponent } from './SelectedDroneWorkspace';
import type { SetupWelcomeView as SetupWelcomeViewComponent } from './SetupWelcomeView';
import type { AppView } from './app-types';
import { useTopicPageStore } from '../topics/topic-page-store';
import { useTopicsEnabled } from '../topics/topics-api';

const TopicPage = React.lazy(async () => {
  const module = await import('../topics/TopicPage');
  return { default: module.TopicPage };
});

const SetupWelcomeView = React.lazy(async () => {
  const module = await import('./SetupWelcomeView');
  return { default: module.SetupWelcomeView };
});

const GroupMultiChatWorkspace = React.lazy(async () => {
  const module = await import('./GroupMultiChatWorkspace');
  return { default: module.GroupMultiChatWorkspace };
});

const SettingsView = React.lazy(async () => {
  const module = await import('./SettingsView');
  return { default: module.SettingsView };
});

export type DroneHubWorkspaceContentProps = {
  chatContextActions?: ChatContextActions;
  appView: AppView;
  detachedChatWindowsProps: Omit<DetachedChatWindowsProps, 'visible' | 'currentDroneId'>;
  desktopToolWindowsProps: Omit<DesktopToolWindowsProps, 'chatContext'>;
  setupWelcomeProps: React.ComponentProps<typeof SetupWelcomeViewComponent> | null;
  settingsViewProps: React.ComponentProps<typeof SettingsViewComponent>;
  draftChatWorkspaceProps: React.ComponentProps<typeof DraftChatWorkspaceComponent> | null;
  groupMultiChatWorkspaceProps: React.ComponentProps<typeof GroupMultiChatWorkspaceComponent> | null;
  noDroneSelectedStateProps: React.ComponentProps<typeof NoDroneSelectedState>;
  selectedDroneWorkspaceProps: React.ComponentProps<typeof SelectedDroneWorkspaceComponent> | null;
  renderPersistentPreviewContent: (activeDroneId: string | null, previewVisible: boolean) => React.ReactNode;
};

function WorkspaceViewFallback() {
  return (
    <div className="flex-1 min-h-0 bg-[var(--workspace)]">
      <div className="flex h-full w-full items-center justify-center px-4">
        <div
          role="status"
          aria-live="polite"
          className="inline-flex h-9 items-center gap-2 rounded border border-[var(--border-subtle)] bg-[var(--panel-alt)] px-3 text-11 font-[var(--weight-semibold)] uppercase tracking-wide text-[var(--muted)] shadow-[0_16px_40px_var(--shadow-color)]"
          style={{ fontFamily: 'var(--display)' }}
        >
          <span className="h-2 w-2 rounded-full bg-[var(--accent)] opacity-80 animate-pulse" />
          <span>Loading workspace...</span>
        </div>
      </div>
    </div>
  );
}

export function DroneHubWorkspaceContent({
  chatContextActions,
  appView,
  detachedChatWindowsProps,
  desktopToolWindowsProps,
  setupWelcomeProps,
  settingsViewProps,
  draftChatWorkspaceProps,
  groupMultiChatWorkspaceProps,
  noDroneSelectedStateProps,
  selectedDroneWorkspaceProps,
  renderPersistentPreviewContent,
}: DroneHubWorkspaceContentProps) {
  const [previewHostState, setPreviewHostState] = React.useState<{
    style: React.CSSProperties;
    activeDroneId: string | null;
    previewVisible: boolean;
  }>({
    style: { left: 0, top: 0, width: 0, height: 0 },
    activeDroneId: null,
    previewVisible: false,
  });
  const topicPageId = useTopicPageStore((state) => state.topicId);
  const topicsEnabled = useTopicsEnabled();
  const topicPageShown = Boolean(topicPageId && topicsEnabled && appView !== 'settings' && !setupWelcomeProps);
  const workspaceContent =
    setupWelcomeProps && appView !== 'settings' ? (
      <SetupWelcomeView {...setupWelcomeProps} />
    ) : appView === 'settings' ? (
      <SettingsView {...settingsViewProps} />
    ) : topicPageShown ? (
      <TopicPage topicId={topicPageId!} />
    ) : draftChatWorkspaceProps ? (
      <DraftChatWorkspace {...draftChatWorkspaceProps} />
    ) : groupMultiChatWorkspaceProps ? (
      <GroupMultiChatWorkspace {...groupMultiChatWorkspaceProps} />
    ) : selectedDroneWorkspaceProps ? (
      <SelectedDroneWorkspace
        {...selectedDroneWorkspaceProps}
        onPersistentPreviewHostChange={setPreviewHostState}
        visitedChatContext={{
          ...detachedChatWindowsProps,
          currentDroneId: selectedDroneWorkspaceProps.currentDrone.id,
          visible: true,
        }}
      />
    ) : (
      <NoDroneSelectedState {...noDroneSelectedStateProps} />
    );

  return (
    <ChatContextActionsContext.Provider value={chatContextActions ?? null}>
      <div data-drone-workspace-root="1" className="relative flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden bg-[var(--workspace)]">
        <React.Suspense fallback={<WorkspaceViewFallback />}>{workspaceContent}</React.Suspense>
        <DesktopToolWindows {...desktopToolWindowsProps} chatContext={detachedChatWindowsProps} />
        <EntityWindow />
        <DetachedChatWindows {...detachedChatWindowsProps}
          currentDroneId={selectedDroneWorkspaceProps?.currentDrone.id ?? null}
          visible={appView === 'workspace' && !topicPageShown && !setupWelcomeProps && !draftChatWorkspaceProps && !groupMultiChatWorkspaceProps && Boolean(selectedDroneWorkspaceProps)} />
        <div className="absolute inset-0 z-20 pointer-events-none overflow-hidden">
          <div
            className={`absolute overflow-hidden ${previewHostState.previewVisible ? 'pointer-events-auto' : 'pointer-events-none'}`}
            style={previewHostState.style}
          >
            {renderPersistentPreviewContent(previewHostState.activeDroneId, previewHostState.previewVisible)}
          </div>
        </div>
      </div>
    </ChatContextActionsContext.Provider>
  );
}
