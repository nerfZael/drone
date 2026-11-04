import React from 'react';
import { DesktopRecordings } from './droneHub/recordings/DesktopRecordings';
import { CompanionHomeFiles } from './droneHub/companion/companion-home-files';
import { QuickActionDialog } from './droneHub/app/QuickActionDialog';
import { RecorderCompanionProvider } from './droneHub/dictation/RecorderCompanionContext';
import { FrontendUpdatePrompt } from './FrontendUpdatePrompt';
import { GuidedOnboarding } from './onboarding/GuidedOnboarding';
import { DroneSidebar } from './droneHub/app/DroneSidebar';
import { DroneHubOverlays } from './droneHub/app/DroneHubOverlays';
import { DroneHubWorkspaceContent } from './droneHub/app/DroneHubWorkspaceContent';
import { DroneHubDndProvider } from './droneHub/app/drone-hub-dnd';
import { useMobileViewport } from './droneHub/app/use-mobile-viewport';
import { useDroneHubUiStore } from './droneHub/app/use-drone-hub-ui-store';
import { useDroneHubAppModel } from './use-drone-hub-app-model';
import { TopicsContext } from './droneHub/topics/TopicsContext';
import { TopicDialogs } from './droneHub/topics/TopicDialogs';
import { applyDesktopTheme } from './theme';
import { applyReadingDensity } from './reading-density';
import { AppConfirmDialogProvider } from './ui/AppConfirmDialog';
import { SaveAsDialogHost } from './droneHub/files/SaveAsDialog';
import { DesktopDeviceProvider, useDesktopDevice } from './droneHub/app/DesktopDeviceProvider';
import { RemoteHubLauncher } from './droneHub/app/RemoteHubLauncher';
import { LiveDictationProvider } from './droneHub/chat/LiveDictationContext';
import { ActiveComposerProvider } from './droneHub/chat/ActiveComposerContext';
import { EditorZoomController } from './droneHub/files/editor-zoom';
import { FileDictationProvider } from './droneHub/files/FileDictationContext';
import { CompanionWorkspaceProvider } from './droneHub/companion/CompanionWorkspaceContext';
import { CompanionProvider } from './droneHub/companion/CompanionContext';
import { CompanionMirrorProvider } from './droneHub/companion/CompanionMirrorContext';
import { NavigationSizeController } from './droneHub/app/NavigationSizeController';
import { GlobalDictationOverlay } from './droneHub/dictation/GlobalDictationOverlay';

function LocalDroneHubAppContent() {
  const { topicsContext, sidebarProps, overlaysProps, workspaceContentProps, globalDictationProps, quickActionDialogProps } =
    useDroneHubAppModel();
  const sidebarDockSide = useDroneHubUiStore((s) => s.sidebarDockSide);
  const sidebarCollapsed = useDroneHubUiStore((s) => s.sidebarCollapsed);
  const setSidebarCollapsed = useDroneHubUiStore((s) => s.setSidebarCollapsed);
  const isMobileViewport = useMobileViewport();
  const mobileAutoCollapsedRef = React.useRef(false);
  React.useEffect(() => {
    if (!isMobileViewport) {
      if (mobileAutoCollapsedRef.current) {
        mobileAutoCollapsedRef.current = false;
        setSidebarCollapsed(false);
      }
      return;
    }
    if (mobileAutoCollapsedRef.current || sidebarCollapsed) return;
    mobileAutoCollapsedRef.current = true;
    setSidebarCollapsed(true);
  }, [isMobileViewport, setSidebarCollapsed, sidebarCollapsed]);
  const sidebar = <DroneSidebar {...sidebarProps} headerAccessory={<><DesktopRecordings />{sidebarProps.headerAccessory}</>} />;
  const workspace = <DroneHubWorkspaceContent {...workspaceContentProps} />;
  return (
    <TopicsContext.Provider value={topicsContext}>
    <DroneHubDndProvider>
      <div data-drone-app-shell="true" className="flex h-screen overflow-hidden fixed inset-0">
        {sidebarDockSide === 'right' ? (
          <>
            {workspace}
            {sidebar}
          </>
        ) : (
          <>
            {sidebar}
            {workspace}
          </>
        )}
        <DroneHubOverlays {...overlaysProps} />
        <QuickActionDialog {...quickActionDialogProps} />
        <GlobalDictationOverlay {...globalDictationProps} />
        <GuidedOnboarding />
        <FrontendUpdatePrompt />
        <TopicDialogs />
      </div>
    </DroneHubDndProvider>
    </TopicsContext.Provider>
  );
}

function DroneHubAppContent() {
  const { selectedDeviceId, selfDeviceId } = useDesktopDevice();
  const themeId = useDroneHubUiStore((state) => state.themeId);
  const readingDensityMode = useDroneHubUiStore((state) => state.readingDensityMode);
  React.useEffect(() => {
    applyDesktopTheme(themeId);
  }, [themeId]);
  React.useEffect(() => {
    applyReadingDensity(readingDensityMode);
  }, [readingDensityMode]);

  return selectedDeviceId && selfDeviceId && selectedDeviceId !== selfDeviceId ? (
    <>
      <RemoteHubLauncher />
      <div className="fixed right-3 top-12 z-[110] rounded border border-[var(--border)] bg-[var(--panel)]">
        <DesktopRecordings />
      </div>
      <CompanionHomeFiles />
    </>
  ) : (
    <LocalDroneHubAppContent />
  );
}

export default function DroneHubApp() {
  return (
    <DesktopDeviceProvider>
      <EditorZoomController />
      <NavigationSizeController />
      <AppConfirmDialogProvider>
        <ActiveComposerProvider>
          <CompanionWorkspaceProvider>
            <LiveDictationProvider>
              <RecorderCompanionProvider>
              <CompanionMirrorProvider><CompanionProvider>
                <FileDictationProvider>
                  <DroneHubAppContent />
                  <SaveAsDialogHost />
                </FileDictationProvider>
              </CompanionProvider></CompanionMirrorProvider>
              </RecorderCompanionProvider>
            </LiveDictationProvider>
          </CompanionWorkspaceProvider>
        </ActiveComposerProvider>
      </AppConfirmDialogProvider>
    </DesktopDeviceProvider>
  );
}
